# Nonogram Solver — make.fun entry

[![make.fun bounty](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/haihaiyuchi-code/nonogram-solver/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/haihaiyuchi-code/nonogram-solver/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)

An original nonogram (paint-by-numbers) solver, written from scratch for
the `nonogram-solver-01-run-20261202` competition (prize pool $150,
deadline 2026-12-04 20:00 CST). One program answers all 10 instances of a
set in a single run.

## How it works

- **Exact line solving.** For each row and column, a forward/backward
  dynamic program over the clue's blocks finds every cell forced filled
  or forced empty across all placements consistent with the cells known
  so far. Propagation runs to a fixed point over dirty rows and columns.
- **Probing.** Each unknown cell is tried both ways with propagation
  (starting only from the one changed row and column, since the rest of
  the grid is already at a fixed point, which keeps probing cheap). A
  value that contradicts is ruled out; cells both trials agree on are
  kept. This is what cracks the mid-size puzzles: on the practice set it
  settles all but ~25 cells of the 44×43 and 49×40 instances.
- **Deterministic backtracking.** The search branches on whole-line
  placements when a line has few of them (counted first by a capped DP,
  then enumerated), and otherwise on the line's most confident unknown
  cell — the one whose fill probability (from placement counts) is
  furthest from 0.5 — trying the likelier value first, after probing it.
- **Work budgets, not the clock.** All budgets are counted in line
  solves, never wall-clock reads, and there is no randomness, so two runs
  write identical bytes.

## Run

```sh
node main.ts   # reads /input/<id>/puzzle.txt, writes /output/<id>/solution.txt
```

Node 22, built-in modules only, no network, no randomness, no clock reads.

## Results (practice set, kit `grade-local --driver process`)

- Score **600,000 / 1,000,000** (house baseline line-guess 1.0.0: 200,000)
- Solved 6/10: i001, i002, i003, i004, i005, i006 (1,000 points each);
  i007–i010 (60–70 a side) unsolved — line solving settles almost no
  cells there and single-cell probing finds no cascade, so the search
  runs out of its work budget.
- Runtime ~19–20 s for the set (limit 60 s); two runs byte-identical
  (`L1 regrade reproduced byte for byte`)
- A fresh set drawn with the kit generator (same tiers, another seed)
  also scores 600,000, so the result is not fitted to the practice set.

## Files

- `main.ts` — the whole solver (single file)
- `LICENSE` — MIT (starter licence)
- `.makefun/owner.json` — the entry's wallet claim
