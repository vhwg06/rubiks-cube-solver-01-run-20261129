# Rubik's Cube Solver — make.fun bounty entry

[![competition](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/vhwg06/rubiks-cube-solver-01-run-20261129/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/vhwg06/rubiks-cube-solver-01-run-20261129/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)

Deterministic two-phase Rubik's Cube solver, written from scratch for make.fun's
"Build the best Rubik's Cube solver, 29 November 2026" bounty.

## How it works

`main.ts` (Node 22, no dependencies) reads `/input/<id>/cube.txt` for `i001`..`i010`
and writes short solutions to `/output/<id>/solution.txt`.

- **Cubie model** (`cp/co/ep/eo`) with the 18 half-turn-metric moves.
- **Kociemba two-phase search**: phase 1 drives the cube into subgroup H (oriented
  edges and corners, UD-slice edges in place); phase 2 solves inside H.
- **Tables computed at runtime at startup** — coordinate move tables plus exact
  BFS pruning tables (twist×flip, slice×twist, slice×flip, corner×slice,
  edge×slice). Nothing is shipped as data.
- **Short solutions**: total lengths are tried in increasing order with an
  exhaustive IDA* at each length, so the first solution found at a length is
  minimal for that length; a quick first solution (≤22 moves) is found first
  as a fallback, then shorter totals are attempted.
- **Determinism**: the search is budgeted by **node count** (a fixed number of
  search nodes per cube, plus a global cap), never by the wall clock. No clock,
  no randomness, no network, no environment reads. Two runs produce
  byte-identical outputs. Every solution is verified by replaying it on the
  scrambled cube before it is written.

## Local run

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Practice set: mean solution length 19.5 moves over the 10 cubes.
