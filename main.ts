// Nonogram solver for make.fun nonogram-solver-01-run-20261202.
//
// Written from scratch for this competition. Approach:
//   1. Exact line solving: for each row/column, a forward/backward DP over
//      the clue's blocks finds every cell forced filled or forced empty
//      across all placements consistent with the cells known so far.
//   2. Propagation to a fixed point over dirty rows and columns.
//   3. Root probing: each unknown cell is tried both ways with propagation;
//      a value that contradicts is ruled out, cells both trials agree on
//      are kept. Bounded by a work budget (counted in line solves).
//   4. Deterministic depth-first search branching on whole-line placements:
//      pick the line with the fewest unknown cells (and fewest placements),
//      enumerate its consistent placements (capped), and try each in turn
//      with propagation. Falls back to single-cell branching when a line
//      has too many placements. No randomness, no wall-clock reads: all
//      budgets are counted in line solves, so two runs write identical bytes.
//
// Input:  /input/<id>/puzzle.txt (or $MAKEFUN_INPUT_DIR)
// Output: /output/<id>/solution.txt (or $MAKEFUN_OUTPUT_DIR), one line per
//         row of '#' / '.', a newline after each line.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// Total line solves allowed across the whole set (work budget, not time).
const TOTAL_WORK = 1500000;
// Most line solves the search (after probing) may spend on one puzzle.
// The big puzzles' search does not solve them; capping it keeps the run
// well inside the 60 s wall.
const SEARCH_WORK_CAP = 30000;
// How many placements a branch line may have before we fall back to
// single-cell branching.
const PLACEMENT_CAP = 128;

class BudgetOut extends Error {}

// ---------------------------------------------------------------------------
// Puzzle parsing
// ---------------------------------------------------------------------------
function parsePuzzle(text) {
  const lines = text.split('\n');
  const [width, height] = lines[0].trim().split(/\s+/).map(Number);
  const clue = (l) => (l.trim() === '0' || l.trim() === '' ? [] : l.trim().split(/\s+/).map(Number));
  const rows = [];
  const cols = [];
  for (let y = 0; y < height; y++) rows.push(clue(lines[1 + y] ?? '0'));
  for (let x = 0; x < width; x++) cols.push(clue(lines[1 + height + x] ?? '0'));
  return { width, height, rows, cols };
}

// ---------------------------------------------------------------------------
// Exact line solver (forward/backward DP over the clue's blocks).
//
// solve(line, clue, out): line is an Int8Array of UNKNOWN/FILLED/EMPTY,
// clue an array of block lengths. Writes into out the cells forced by
// every consistent placement (cells already known stay as they are).
// Returns false when no placement fits the line (contradiction).
// ---------------------------------------------------------------------------
class LineSolver {
  constructor(maxLen, maxBlocks) {
    this.W = maxLen + 1;
    this.fwd = new Uint8Array((maxBlocks + 1) * this.W);
    this.bwd = new Uint8Array((maxBlocks + 1) * this.W);
    this.preE = new Int32Array(this.W);
    this.preF = new Int32Array(this.W);
    this.canE = new Uint8Array(maxLen);
    this.mark = new Int32Array(this.W);
  }

  solve(line, clue, out) {
    const L = line.length;
    const k = clue.length;
    const W = this.W;
    const { fwd, bwd, preE, preF, canE, mark } = this;
    // The DP tables are reused scratch: clear them, since the recurrences
    // only write fwd[j][i] for i >= 1 and bwd[j][i] for i < L, and read the
    // edge cells fwd[j][0] and bwd[j][L].
    fwd.fill(0);
    bwd.fill(0);
    preE[0] = 0;
    preF[0] = 0;
    for (let i = 0; i < L; i++) {
      preE[i + 1] = preE[i] + (line[i] === EMPTY ? 1 : 0);
      preF[i + 1] = preF[i] + (line[i] === FILLED ? 1 : 0);
    }
    // Prefix sums are inlined below (no closures in the hot loops).
    // fwd[j*W+i]: first j blocks fit in [0, i), covering every FILLED there.
    for (let i = 0; i <= L; i++) fwd[i] = preF[i] === 0 ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      const len = clue[j - 1];
      const base = j * W;
      const prev = (j - 1) * W;
      for (let i = 1; i <= L; i++) {
        let ok = 0;
        if (fwd[base + i - 1] === 1 && line[i - 1] !== FILLED) ok = 1;
        if (!ok) {
          const s = i - len;
          if (s >= 0 && preE[i] - preE[s] === 0) {
            if (j === 1) ok = fwd[s] === 1 ? 1 : 0;
            else ok = s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1] === 1 ? 1 : 0;
          }
        }
        fwd[base + i] = ok;
      }
    }
    if (fwd[k * W + L] !== 1) return false;

    // bwd[j*W+i]: blocks j..k-1 fit in [i, L), covering every FILLED there.
    for (let i = 0; i <= L; i++) bwd[k * W + i] = preF[L] - preF[i] === 0 ? 1 : 0;
    for (let j = k - 1; j >= 0; j--) {
      const len = clue[j];
      const base = j * W;
      const next = (j + 1) * W;
      for (let i = L - 1; i >= 0; i--) {
        let ok = 0;
        if (line[i] !== FILLED && bwd[base + i + 1] === 1) ok = 1;
        if (!ok) {
          const e = i + len;
          if (e <= L && preE[e] - preE[i] === 0) {
            if (j === k - 1) ok = bwd[k * W + e] === 1 ? 1 : 0;
            else ok = e < L && line[e] !== FILLED && bwd[next + e + 1] === 1 ? 1 : 0;
          }
        }
        bwd[base + i] = ok;
      }
    }

    // canEmpty[c]: some consistent placement leaves c empty.
    for (let c = 0; c < L; c++) {
      if (line[c] === FILLED) {
        canE[c] = 0;
        continue;
      }
      let e = 0;
      for (let j = 0; j <= k; j++) {
        if (fwd[j * W + c] === 1 && bwd[j * W + c + 1] === 1) {
          e = 1;
          break;
        }
      }
      canE[c] = e;
    }
    // Difference array over block placements: mark cells some placement covers.
    for (let i = 0; i <= L; i++) mark[i] = 0;
    for (let j = 0; j < k; j++) {
      const len = clue[j];
      for (let s = 0; s + len <= L; s++) {
        if (preE[s + len] - preE[s] !== 0) continue;
        let left;
        if (j === 0) left = fwd[s] === 1;
        else left = s >= 1 && line[s - 1] !== FILLED && fwd[j * W + s - 1] === 1;
        if (!left) continue;
        const e = s + len;
        let right;
        if (j === k - 1) right = bwd[k * W + e] === 1;
        else right = e < L && line[e] !== FILLED && bwd[(j + 1) * W + e + 1] === 1;
        if (!right) continue;
        mark[s]++;
        mark[e]--;
      }
    }
    let run = 0;
    for (let c = 0; c < L; c++) {
      run += mark[c];
      const canF = run > 0;
      const canEm = canE[c] === 1;
      if (!canF && !canEm) return false;
      out[c] = canF && canEm ? UNKNOWN : canF ? FILLED : EMPTY;
    }
    return true;
  }
}

// ---------------------------------------------------------------------------
// One puzzle's solver: propagation, probing, search.
// ---------------------------------------------------------------------------
class PuzzleSolver {
  constructor(puzzle, state) {
    this.p = puzzle;
    this.W = puzzle.width;
    this.H = puzzle.height;
    this.state = state; // { work, budget }
    const maxLen = Math.max(this.W, this.H);
    let maxBlocks = 0;
    for (const c of [...puzzle.rows, ...puzzle.cols]) if (c.length > maxBlocks) maxBlocks = c.length;
    this.ls = new LineSolver(maxLen, maxBlocks);
    this.rowBuf = new Int8Array(this.W);
    this.rowOut = new Int8Array(this.W);
    this.colBuf = new Int8Array(this.H);
    this.colOut = new Int8Array(this.H);
    this.rowDirty = new Uint8Array(this.H);
    this.colDirty = new Uint8Array(this.W);
    // Scratch for placement enumeration and counting.
    this.enumPreE = new Int32Array(maxLen + 1);
    this.enumPreF = new Int32Array(maxLen + 1);
    this.enumLine = new Int8Array(maxLen);
    this.cnt = new Int32Array((maxBlocks + 1) * (maxLen + 1));
    // Scratch for fill-probability counting DP (Float64: placement counts
    // stay below 2^53, so these are exact).
    this.pFwd = new Float64Array((maxBlocks + 1) * (maxLen + 1));
    this.pBwd = new Float64Array((maxBlocks + 1) * (maxLen + 1));
    this.probs = new Float64Array(maxLen);
    // Empty masks for "nothing changed" propagation calls.
    this.zeroR = new Uint8Array(this.H);
    this.zeroC = new Uint8Array(this.W);
  }

  // A fresh mask with only line `i` dirty (rows when `isRow`, columns
  // otherwise). Freshly allocated: the masks are passed into recursive
  // calls, so shared scratch would be overwritten by deeper levels.
  singleMask(isRow, i) {
    const m = new Uint8Array(isRow ? this.H : this.W);
    m[i] = 1;
    return m;
  }

  // A fresh mask with every line dirty.
  allMask(isRow) {
    const m = new Uint8Array(isRow ? this.H : this.W);
    m.fill(1);
    return m;
  }

  tick() {
    if (++this.state.work > this.state.budget) throw new BudgetOut();
  }

  // Does a fully known line match its clue?
  lineFits(line, clue) {
    const got = [];
    let run = 0;
    for (let i = 0; i < line.length; i++) {
      if (line[i] === FILLED) run++;
      else if (run > 0) {
        got.push(run);
        run = 0;
      }
    }
    if (run > 0) got.push(run);
    if (got.length !== clue.length) return false;
    for (let i = 0; i < got.length; i++) if (got[i] !== clue[i]) return false;
    return true;
  }

  // Propagate to a fixed point. dirtyRows/dirtyCols (Uint8Array, or null
  // for "all lines") say which lines may have changed since the grid was
  // last at a fixed point; only those lines and the lines they touch are
  // re-solved, which makes single-cell trials cheap. Returns 'solved' |
  // 'stuck' | 'contradiction'.
  propagate(grid, dirtyRows = null, dirtyCols = null) {
    const { W, H, p } = this;
    const { rowDirty, colDirty } = this;
    if (dirtyRows) rowDirty.set(dirtyRows);
    else rowDirty.fill(1);
    if (dirtyCols) colDirty.set(dirtyCols);
    else colDirty.fill(1);
    for (;;) {
      let changed = false;
      for (let y = 0; y < H; y++) {
        if (!rowDirty[y]) continue;
        rowDirty[y] = 0;
        let unknown = 0;
        for (let x = 0; x < W; x++) {
          const v = grid[y * W + x];
          this.rowBuf[x] = v;
          if (v === UNKNOWN) unknown++;
        }
        if (unknown === 0) {
          if (!this.lineFits(this.rowBuf, p.rows[y])) return 'contradiction';
          continue;
        }
        this.tick();
        if (!this.ls.solve(this.rowBuf, p.rows[y], this.rowOut)) return 'contradiction';
        for (let x = 0; x < W; x++) {
          if (this.rowOut[x] !== this.rowBuf[x]) {
            grid[y * W + x] = this.rowOut[x];
            colDirty[x] = 1;
            changed = true;
          }
        }
      }
      for (let x = 0; x < W; x++) {
        if (!colDirty[x]) continue;
        colDirty[x] = 0;
        let unknown = 0;
        for (let y = 0; y < H; y++) {
          const v = grid[y * W + x];
          this.colBuf[y] = v;
          if (v === UNKNOWN) unknown++;
        }
        if (unknown === 0) {
          if (!this.lineFits(this.colBuf, p.cols[x])) return 'contradiction';
          continue;
        }
        this.tick();
        if (!this.ls.solve(this.colBuf, p.cols[x], this.colOut)) return 'contradiction';
        for (let y = 0; y < H; y++) {
          if (this.colOut[y] !== this.colBuf[y]) {
            grid[y * W + x] = this.colOut[y];
            rowDirty[y] = 1;
            changed = true;
          }
        }
      }
      if (!changed) break;
    }
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
    return this.verify(grid) ? 'solved' : 'contradiction';
  }

  verify(grid) {
    const { W, H, p } = this;
    for (let y = 0; y < H; y++) {
      if (!this.lineFits(grid.subarray(y * W, (y + 1) * W), p.rows[y])) return false;
    }
    for (let x = 0; x < W; x++) {
      for (let y = 0; y < H; y++) this.colBuf[y] = grid[y * W + x];
      if (!this.lineFits(this.colBuf, p.cols[x])) return false;
    }
    return true;
  }

  // How many consistent placements one line has (capped at cap + 1, so a
  // return above cap just means "too many"). Counting DP over the clue's
  // blocks, same recurrence as the line solver's forward pass but summing.
  countPlacements(isRow, idx, cap) {
    const { W, H, p } = this;
    const L = isRow ? W : H;
    const clue = isRow ? p.rows[idx] : p.cols[idx];
    const line = this.enumLine;
    for (let i = 0; i < L; i++) line[i] = isRow ? this.gridRef[i + idx * W] : this.gridRef[idx + i * W];
    const { enumPreE: preE, enumPreF: preF, cnt } = this;
    preE[0] = 0;
    preF[0] = 0;
    for (let i = 0; i < L; i++) {
      preE[i + 1] = preE[i] + (line[i] === EMPTY ? 1 : 0);
      preF[i + 1] = preF[i] + (line[i] === FILLED ? 1 : 0);
    }
    const k = clue.length;
    const W2 = L + 1;
    const lim = cap + 1;
    for (let i = 0; i <= L; i++) cnt[i] = preF[i] === 0 ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      const len = clue[j - 1];
      const base = j * W2;
      const prev = (j - 1) * W2;
      cnt[base] = 0; // j blocks cannot fit in 0 cells.
      for (let i = 1; i <= L; i++) {
        let n = 0;
        if (line[i - 1] !== FILLED) n += cnt[base + i - 1];
        const s = i - len;
        if (s >= 0 && preE[i] - preE[s] === 0) {
          if (j === 1) n += cnt[s];
          else if (s >= 1 && line[s - 1] !== FILLED) n += cnt[prev + s - 1];
        }
        cnt[base + i] = n > lim ? lim : n;
      }
    }
    return cnt[k * W2 + L];
  }

  // For one line, each unknown cell's probability of being FILLED, from
  // the counts of the line's consistent placements (row-only marginals).
  // Returns this.probs (length L). Known cells get 1 (filled) or 0.
  lineFillProbs(isRow, idx) {
    const { W, H, p } = this;
    const L = isRow ? W : H;
    const clue = isRow ? p.rows[idx] : p.cols[idx];
    const line = this.enumLine;
    for (let i = 0; i < L; i++) line[i] = isRow ? this.gridRef[i + idx * W] : this.gridRef[idx + i * W];
    const { enumPreE: preE, enumPreF: preF, pFwd: fwd, pBwd: bwd, probs } = this;
    preE[0] = 0;
    preF[0] = 0;
    for (let i = 0; i < L; i++) {
      preE[i + 1] = preE[i] + (line[i] === EMPTY ? 1 : 0);
      preF[i + 1] = preF[i] + (line[i] === FILLED ? 1 : 0);
    }
    const k = clue.length;
    const S = L + 1;
    for (let i = 0; i <= L; i++) fwd[i] = preF[i] === 0 ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      const len = clue[j - 1];
      const base = j * S;
      const prev = (j - 1) * S;
      fwd[base] = 0;
      for (let i = 1; i <= L; i++) {
        let n = 0;
        if (line[i - 1] !== FILLED) n += fwd[base + i - 1];
        const s = i - len;
        if (s >= 0 && preE[i] - preE[s] === 0) {
          if (j === 1) n += fwd[s];
          else if (s >= 1 && line[s - 1] !== FILLED) n += fwd[prev + s - 1];
        }
        fwd[base + i] = n;
      }
    }
    const total = fwd[k * S + L];
    for (let i = 0; i <= L; i++) bwd[k * S + i] = preF[L] - preF[i] === 0 ? 1 : 0;
    for (let j = k - 1; j >= 0; j--) {
      const len = clue[j];
      const base = j * S;
      const next = (j + 1) * S;
      bwd[base + L] = 0; // blocks j.. cannot fit in an empty suffix.
      for (let i = L - 1; i >= 0; i--) {
        let n = 0;
        if (line[i] !== FILLED) n += bwd[base + i + 1];
        const e = i + len;
        if (e <= L && preE[e] - preE[i] === 0) {
          if (j === k - 1) n += bwd[k * S + e];
          else if (e < L && line[e] !== FILLED) n += bwd[next + e + 1];
        }
        bwd[base + i] = n;
      }
    }
    for (let c = 0; c < L; c++) {
      if (line[c] === FILLED) {
        probs[c] = 1;
        continue;
      }
      if (line[c] === EMPTY) {
        probs[c] = 0;
        continue;
      }
      let filled = 0;
      for (let j = 0; j < k; j++) {
        const len = clue[j];
        const lo = Math.max(0, c - len + 1);
        const hi = Math.min(c, L - len);
        for (let s = lo; s <= hi; s++) {
          if (preE[s + len] - preE[s] !== 0) continue;
          let left;
          if (j === 0) left = fwd[s];
          else left = s >= 1 && line[s - 1] !== FILLED ? fwd[j * S + s - 1] : 0;
          if (!left) continue;
          const e = s + len;
          let right;
          if (j === k - 1) right = bwd[k * S + e];
          else right = e < L && line[e] !== FILLED ? bwd[(j + 1) * S + e + 1] : 0;
          if (!right) continue;
          filled += left * right;
        }
      }
      probs[c] = total > 0 ? filled / total : 0.5;
    }
    return probs;
  }

  // Enumerate the consistent placements of one line (row or column) as
  // full line values. Returns null when there are more than `cap`.
  enumerateLine(isRow, idx, cap) {
    const { W, H, p } = this;
    const L = isRow ? W : H;
    const clue = isRow ? p.rows[idx] : p.cols[idx];
    const line = this.enumLine;
    for (let i = 0; i < L; i++) line[i] = isRow ? this.gridRef[i + idx * W] : this.gridRef[idx + i * W];
    const { enumPreE: preE, enumPreF: preF } = this;
    preE[0] = 0;
    preF[0] = 0;
    for (let i = 0; i < L; i++) {
      preE[i + 1] = preE[i] + (line[i] === EMPTY ? 1 : 0);
      preF[i + 1] = preF[i] + (line[i] === FILLED ? 1 : 0);
    }
    const noE = (a, b) => preE[b] - preE[a] === 0;
    const noF = (a, b) => preF[b] - preF[a] === 0;
    const k = clue.length;
    const suffixMin = new Int32Array(k + 1);
    for (let j = k - 1; j >= 0; j--) suffixMin[j] = suffixMin[j + 1] + clue[j] + 1;
    const results = [];
    const starts = new Int32Array(k);
    const emit = () => {
      const out = new Int8Array(L);
      out.fill(EMPTY);
      for (let t = 0; t < k; t++) {
        for (let c = starts[t]; c < starts[t] + clue[t]; c++) out[c] = FILLED;
      }
      results.push(out);
    };
    // Place blocks j..k-1 starting at >= pos. Cells in [0, pos) are
    // settled; pos - 1 (when pos > 0) is the separator after the previous
    // block, already checked not FILLED.
    const rec = (j, pos) => {
      if (results.length > cap) return;
      if (j === k) {
        // Empty clue: the whole line must be empty.
        if (pos > L || noF(pos, L)) emit();
        return;
      }
      const len = clue[j];
      // s ranges so the remaining blocks still fit: s + len + rest <= L,
      // rest = suffixMin[j+1] - 1 (the trailing separator is not needed
      // after the last block, suffixMin counts one separator per block).
      const rest = suffixMin[j + 1] > 0 ? suffixMin[j + 1] - 1 : 0;
      for (let s = pos; s + len + rest <= L; s++) {
        if (results.length > cap) return;
        if (s > pos && !noF(pos, s)) {
          // A FILLED cell in [pos, s) can never be covered: any later
          // start only moves the gap further right.
          break;
        }
        if (s === pos && pos > 0 && line[pos - 1] === FILLED) return;
        if (!noE(s, s + len)) continue;
        const e = s + len;
        starts[j] = s;
        if (j === k - 1) {
          // Last block: every cell after it must be empty-able, including
          // the cell at e itself (no later block can cover it).
          if (noF(e, L)) emit();
        } else {
          // A separator cell must follow the block and not be FILLED.
          if (e < L && line[e] === FILLED) continue;
          rec(j + 1, e + 1);
        }
      }
    };
    rec(0, 0);
    return results.length > cap ? null : results;
  }

  // The line with the fewest unknown cells (> 0). Rows first on ties.
  pickBranchLine(grid) {
    const { W, H } = this;
    let best = null;
    let bestN = Infinity;
    for (let y = 0; y < H; y++) {
      let n = 0;
      for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) n++;
      if (n > 0 && n < bestN) {
        bestN = n;
        best = { isRow: true, idx: y, n };
      }
    }
    for (let x = 0; x < W; x++) {
      let n = 0;
      for (let y = 0; y < H; y++) if (grid[y * W + x] === UNKNOWN) n++;
      if (n > 0 && n < bestN) {
        bestN = n;
        best = { isRow: false, idx: x, n };
      }
    }
    return best;
  }

  applyPlacement(grid, line, placement) {
    const { W } = this;
    if (line.isRow) {
      for (let x = 0; x < W; x++) grid[line.idx * W + x] = placement[x];
    } else {
      for (let y = 0; y < this.H; y++) grid[y * W + line.idx] = placement[y];
    }
  }

  // Depth-first search. The grid is already propagated to a fixed point;
  // dirtyRows/dirtyCols say which lines the caller just changed (empty
  // masks when nothing changed). Returns a solved grid or null.
  search(grid, dirtyRows, dirtyCols) {
    const st = this.propagate(grid, dirtyRows, dirtyCols);
    if (st === 'solved') return grid;
    if (st === 'contradiction') return null;
    const line = this.pickBranchLine(grid);
    // Count the branch line's placements first: only enumerate and branch
    // over them when there are few; otherwise the enumeration is wasted.
    this.gridRef = grid;
    const nPlace = this.countPlacements(line.isRow, line.idx, PLACEMENT_CAP);
    const placements = nPlace <= PLACEMENT_CAP ? this.enumerateLine(line.isRow, line.idx, PLACEMENT_CAP) : null;
    if (placements !== null) {
      const rMask = line.isRow ? this.singleMask(true, line.idx) : this.allMask(true);
      const cMask = line.isRow ? this.allMask(false) : this.singleMask(false, line.idx);
      for (const pl of placements) {
        const g2 = grid.slice();
        this.applyPlacement(g2, line, pl);
        const r = this.search(g2, rMask, cMask);
        if (r) return r;
      }
      return null;
    }
    // Too many placements: branch on the line's most confident unknown
    // cell (highest |P(filled) - 0.5| from its placement counts), trying
    // the likelier value first. Probe it first: a contradicting value is
    // ruled out, so a branch that would only die deep in the tree dies here.
    const { W } = this;
    const probs = this.lineFillProbs(line.isRow, line.idx);
    const L = line.isRow ? W : this.H;
    let cell = -1;
    let bestConf = -1;
    let bestP = 0.5;
    for (let i = 0; i < L; i++) {
      const gcell = line.isRow ? line.idx * W + i : i * W + line.idx;
      if (grid[gcell] !== UNKNOWN) continue;
      const conf = Math.abs(probs[i] - 0.5);
      if (conf > bestConf) {
        bestConf = conf;
        cell = gcell;
        bestP = probs[i];
      }
    }
    const y = (cell / W) | 0;
    const x = cell % W;
    const order = bestP >= 0.5 ? [FILLED, EMPTY] : [EMPTY, FILLED];
    const trials = [];
    for (const v of order) {
      const g = grid.slice();
      g[cell] = v;
      const s2 = this.propagate(g, this.singleMask(true, y), this.singleMask(false, x));
      if (s2 === 'solved') return g;
      trials.push(s2 === 'contradiction' ? null : g);
    }
    // trials[0] is the likelier value's grid, trials[1] the other.
    const [likelyG, otherG] = trials;
    if (!likelyG && !otherG) return null;
    if (!likelyG) return this.search(otherG, this.zeroR, this.zeroC);
    if (!otherG) return this.search(likelyG, this.zeroR, this.zeroC);
    const r = this.search(likelyG, this.zeroR, this.zeroC);
    if (r) return r;
    return this.search(otherG, this.zeroR, this.zeroC);
  }

  // The grid's status given it is already at a fixed point.
  fixedPointStatus(grid) {
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
    return this.verify(grid) ? 'solved' : 'contradiction';
  }

  // Probing at the root: try each unknown cell both ways; a contradicting
  // value is ruled out, cells both trials agree on are kept. Trials start
  // propagation from the one changed row and column only (the rest of the
  // grid is already at a fixed point), which keeps probing cheap. Stops
  // early when the probe budget (in line solves) is spent.
  probe(grid, probeBudget) {
    const startWork = this.state.work;
    const { W, H } = this;
    for (let moved = true; moved; ) {
      moved = false;
      for (let cell = 0; cell < grid.length; cell++) {
        if (grid[cell] === UNKNOWN) {
          if (this.state.work - startWork > probeBudget) return this.fixedPointStatus(grid);
          const y = (cell / W) | 0;
          const x = cell % W;
          const results = [];
          let solvedGrid = null;
          let contradiction = 0;
          for (const v of [FILLED, EMPTY]) {
            const g = grid.slice();
            g[cell] = v;
            const st = this.propagate(g, this.singleMask(true, y), this.singleMask(false, x));
            if (st === 'solved') {
              solvedGrid = g;
              break;
            }
            if (st === 'contradiction') {
              contradiction++;
              continue;
            }
            results.push(g);
          }
          if (solvedGrid) {
            grid.set(solvedGrid);
            return 'solved';
          }
          if (contradiction === 2) return 'contradiction';
          if (contradiction === 1) {
            // The contradicting value is ruled out: the surviving trial
            // is already propagated to a fixed point, so keep it as-is.
            grid.set(results[0]);
            moved = true;
            continue;
          }
          // Both trials stuck: keep the cells they agree on.
          const [a, b] = results;
          const mR = new Uint8Array(H);
          const mC = new Uint8Array(W);
          mR.fill(0);
          mC.fill(0);
          let changed = false;
          for (let i = 0; i < grid.length; i++) {
            if (grid[i] === UNKNOWN && a[i] !== UNKNOWN && a[i] === b[i]) {
              grid[i] = a[i];
              mR[(i / W) | 0] = 1;
              mC[i % W] = 1;
              changed = true;
            }
          }
          if (changed) {
            moved = true;
            const st = this.propagate(grid, mR, mC);
            if (st !== 'stuck') return st;
          }
        }
      }
    }
    return this.fixedPointStatus(grid);
  }

  solve() {
    const grid = new Int8Array(this.W * this.H);
    try {
      let st = this.propagate(grid);
      if (st === 'solved') return { grid, solved: true };
      if (st === 'contradiction') return { grid, solved: false };
      // Probe with a bounded share of this puzzle's budget. Probing is
      // what cracks the mid-size puzzles, so it gets most of the budget.
      const probeBudget = Math.floor(this.state.budget * 0.8);
      st = this.probe(grid, probeBudget);
      if (st === 'solved') return { grid, solved: true };
      if (st === 'contradiction') return { grid, solved: false };
      // Cap the search's share so an unsolved big puzzle cannot eat the
      // whole wall budget.
      this.state.budget = Math.min(this.state.budget, this.state.work + SEARCH_WORK_CAP);
      const r = this.search(grid, this.zeroR, this.zeroC);
      if (r) return { grid: r, solved: true };
      return { grid, solved: false };
    } catch (e) {
      if (!(e instanceof BudgetOut)) throw e;
      // Budget spent mid-search: keep the propagated partial grid.
      return { grid, solved: false };
    }
  }
}

// ---------------------------------------------------------------------------
// Driver: one run over the whole set.
// ---------------------------------------------------------------------------
function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const ids = readdirSync(I).sort();
  const puzzles = [];
  let totalCells = 0;
  for (const id of ids) {
    const puzzle = parsePuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
    puzzles.push({ id, puzzle });
    totalCells += puzzle.width * puzzle.height;
  }
  for (const { id, puzzle } of puzzles) {
    const cells = puzzle.width * puzzle.height;
    const budget = Math.max(50000, Math.floor((TOTAL_WORK * cells) / totalCells));
    const state = { work: 0, budget };
    let grid;
    let solved = false;
    try {
      const solver = new PuzzleSolver(puzzle, state);
      const r = solver.solve();
      grid = r.grid;
      solved = r.solved;
    } catch (e) {
      if (!(e instanceof BudgetOut)) throw e;
      // Budget spent: fall through with the partial grid (unknowns empty).
      grid = grid ?? new Int8Array(cells);
    }
    const lines = [];
    for (let y = 0; y < puzzle.height; y++) {
      let row = '';
      for (let x = 0; x < puzzle.width; x++) row += grid[y * puzzle.width + x] === FILLED ? '#' : '.';
      lines.push(row);
    }
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), lines.join('\n') + '\n');
  }
}

main();

// Exported for local differential testing against the kit's line solver.
export { LineSolver, parsePuzzle, PuzzleSolver };
