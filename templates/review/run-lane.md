# Review: run lane

Does the pull request work when it runs? This session runs it (`run-lane: session <this file>` in `gate_ready`, the swarm's run lane). Read the code only to choose what to run.

Scope: the PR's diff against its stage branch (the evidence folder's `files.txt`), at the candidate.

Inputs: the evidence folder, the PR's plan section (`stage.plans`), and the project's verification skill (`verify-<app>` in `.claude/skills/`, `docs.testing`).

1. **Rules:** `lc-rules check --base <base>` at the candidate exits 0. A new violation is P2.
2. **Flow scripts:** every flow script of the verification skill that covers a changed file passes. A failing one is P1; a changed behavior no script covers is P2, naming the script to add.
3. **Stack lane:** `lc-lane request`, run in this session, granted a lane before anything ran on a stack, and `lc-lane release` freed it after. Running on a lane you did not hold is P2.
4. **Live proof:** the load-bearing behavior of the plan section, driven live on that lane, with its output in the evidence folder. Not reproduced, or different from the plan, is P1; a small gap is P3.

A finding names the command run, its output in the evidence folder and the `path:line` it points at. **PASS:** no P1 or P2. **ISSUES:** any P1 or P2.
