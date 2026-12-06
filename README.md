# Rubik's Cube Solver

[![Bounty](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![Rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/firehorse20/rubiks-cube-solver-01-run-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![Reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/firehorse20/rubiks-cube-solver-01-run-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

A hand-written Kociemba two-phase solver for the 3×3×3 Rubik's Cube, built for
[make.fun's "Build the best Rubik's Cube solver, 6 December 2026" bounty](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
($150 in USDC).

One program answers 10 scrambled cubes in a single run of at most 60 seconds.
Phase 1 drives each cube into the subgroup G1 with IDA* over twist/flip/slice
coordinates and BFS pruning tables built at startup; phase 2 finishes inside
G1 with IDA* over corner/edge/slice permutations. Many phase-1 solutions are
tried (including the inverse cube) and the shortest verified total wins.
Everything is deterministic: every budget is a node count, never the wall
clock, so two runs write identical bytes.

## Run

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

`main.ts` is the whole solver: Node 22, no dependencies, pure JS/TS in one
file. It reads `/input/<id>/cube.txt` (54-letter Kociemba facelet strings) and
writes `/output/<id>/solution.txt` (space-separated moves, half-turn metric).

## Practice score

683,493 / 1,000,000 on the kit's practice set (house baseline two-phase
1.0.0: 585,405), in ~20 s of the 60 s wall budget. Solution lengths 16–21
moves over the 10 practice cubes.

## License

MIT — see [LICENSE](LICENSE).
