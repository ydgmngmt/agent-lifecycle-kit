# Review: audit lane

Does the pull request do what its plan and its design said, and nothing they did not? This session reads, it does not run (`audit-lane: session <this file>` in `gate_ready`, the swarm's audit lane).

Scope: the PR's diff against its stage branch (the evidence folder's `files.txt`), at the candidate.

Inputs: the PR's plan section (`stage.plans`), the design receipt `<handoff_dir>/designs/<owner>.md` (`<owner>` is the `owner` in the gate's `gate.json`), the PR body, and the merge-ready report at the path the kickoff names.

1. **Plan:** each item of the plan section is built in the diff, and the diff holds nothing the section does not ask for. A missing item is P2; extra scope is P2 when later work builds on it, else P3.
2. **Receipt claims:** every claim of the design receipt (data shape, owner module, rejected alternatives, statechart, screen properties) holds in the code at `path:line`. A claim the code contradicts is P2.
3. **Principle leaves:** each principle leaf the receipt lists exists as a file. A missing leaf is P3.
4. **Merge-ready report:** every receipt in the merge-ready report (the kit's skills/lifecycle/report.md, at the path the kickoff names) is checked: each claim's command or file shows it; an unchecked or false receipt is P2.

A finding names the plan item or receipt claim and the `path:line` that breaks it. **PASS:** no P1 or P2. **ISSUES:** any P1 or P2.
