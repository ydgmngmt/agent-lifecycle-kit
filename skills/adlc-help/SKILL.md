---
name: adlc-help
description: The ADLC's help desk. Answers "how do I…", "which skill or command now", "what phase am I in", "where does this skill come from" and "how is the process structured" with the skill or command to invoke, when, and from which plugin. Use when the user says "adlc help", "/adlc-help", or asks how the ADLC or one of its skills works.
---

# ADLC help

The ADLC runs in Claude Code: the kit and pstack are Claude Code plugins.

Answer the question with the row that fits: the name to type, when it fits, what it needs first, and where it comes from. For a step's detail, read the skill named and answer from it; never from memory. The diagram is [docs/adlc.svg](../../docs/adlc.svg); the map with roles and gates is the `lifecycle` skill. In a repository, `.agents/project.yaml` holds the values a skill reads; its `docs.lifecycle` page wins where it says more.

With no question, print the phases table and the "I want to…" table, nothing else.

## How a name is typed

| Origin | How |
| --- | --- |
| Kit (this plugin) | `/agent-lifecycle-kit:<skill>` |
| pstack (Lauren Tan, Cursor; `pstack@cursor-plugins`, pinned by `pstack.lock`) | `/pstack:<skill>`; inside the ADLC most are read from `<pstack>/skills/<name>/SKILL.md` (`lc-pstack path`) as `adlc-mode` says |
| pstack playbooks (Autopilot-full, Feature, Bug fix, Refactoring, Perf issue, Hillclimb, Multi-phase plan, Investigation, Babysit, Opening a PR, …) | not typed: `adlc-mode` opens `playbooks/<title>.md` (its own copy for Feature, Autopilot-full, Opening a PR) |
| Matt Pocock (`mattpocock-skills`): only `grilling` and `domain-modeling` | `/mattpocock-skills:<skill>` |
| Vendored in the kit (`vendor/`): Thermos audits, deslop | not typed: gate sessions and `adlc-mode` read them |
| The project's own (`.claude/skills/`): `verify-<app>`, the formal verification skill, `benchmark` | `/<skill>` |
| `lc-*` commands (kit `bin/`) | in a shell, anywhere in the repository (`./install.sh` puts them on the PATH) |

A skill marked **on request** runs only when typed by name; the others also load when their description fits.

## The phases

| # | Phase | Who | Kit skill | From pstack and others | Commands |
| --- | --- | --- | --- | --- | --- |
| 0 | New repository ready | anyone | `bootstrap` | pstack **setup-pstack**, **create-verification-skill**, **create-formal-verification-skill** | `lc-tools`, `lc-gate enforcement`, `lc-gate protect`, `lc-rules selftest` |
| 1 | Product scope, stages, acceptance criteria | owner with a session | `shape-product` | Pocock `grilling`, `domain-modeling`; pstack Investigation, **how**, **why** | `lc-criteria` |
| 2 | Split a stage into pull requests | lead | `lead` | pstack Multi-phase plan, Prototype, **architect** | `lc-board ask` for the owner's go |
| 3 | Build, one session per pull request | PR owner | `adlc-mode` | pstack Feature, Bug fix, Refactoring, Perf issue, Opening a PR; **architect**, **statechart**, **tdd**, **no-comments**, the principles; deslop (vendored) | `lc-kickoff`, `lc-spawn`, `lc-ready`, `lc-lane`, `lc-tell lead`, `lc-park` |
| 4 | PR exit: required checks, then the swarm's verdict | host, the ready gate's lanes | `lead`, `adlc-mode` | pstack Autopilot-full, **swarm**, Babysit | `lc-ready`, `lc-gate status ready <branch>` |
| 5 | Nightly on the default branch | CI | none | none | the project's `verify:nightly` |
| 6 | Stage exit into the default branch | lead, gate sessions | `stage-exit`, `review` | Thermos audits (vendored), the kit's stack hunt | `lc-gate run pr <branch> --wait`, `status`, `check`, `merge` |
| 7 | Docs sweep | lead | `update-docs` | Pocock `domain-modeling`; pstack **technical-writing**, **unslop** | |
| any | The owner's board | every session, the keeper | `board` | none | `lc-board` |
| any | A correction that must not recur | any | `adlc-mode` | pstack **correct**, **no-comments** | `lc-rules` |
| any | A brief marked `rigor: critical` | owner confirms | `adlc-mode` | pstack **arena**, **interrogate** | |

On request, outside the phase order: `architecture-audit` → `create-benchmark-skill` → the project's `benchmark` → `refactor-architecture` (each needs the one before).

## I want to…

| Goal | Invoke | Needs first |
| --- | --- | --- |
| Make a repository ready for the ADLC | `/agent-lifecycle-kit:bootstrap` | pstack and Pocock installed |
| Know where I am and what fires next | `/agent-lifecycle-kit:lifecycle`, then `lc-gate status pr <stage branch>` | |
| Decide a product rule or a stage's criteria | `/agent-lifecycle-kit:shape-product` | |
| Plan and lead a stage | `/agent-lifecycle-kit:lead` | agreed criteria |
| Build or fix one pull request myself | `/agent-lifecycle-kit:adlc-mode` | a kickoff, or the goal in one line |
| Start a PR owner session | `lc-kickoff <name> <plan>#<pr id>`, then `lc-spawn <name> <worktree> <kickoff file>` | the plan section |
| Report code-ready, start the swarm | `lc-ready` | a ready PR into the stage branch, the design receipt |
| Take or free a stack lane | `lc-lane request`, `lc-lane release`, `lc-lane status` (for the session they run in) | `lanes.list`, `lanes.ports` |
| Read what was told to the lead | `lc-tell inbox [--wait]` | |
| Talk to a session | `lc-tell <session\|lead> "<line>"`; watch them with `lc-view`; stop with `lc-close` | |
| Park and resume a waiting session | `lc-park <name> --resume "<point>"`, `lc-park resume <name>` | |
| Ask the owner, show a status | `/agent-lifecycle-kit:board`, `lc-board ask …`, `lc-board start` | |
| Run the stage exit and merge | `/agent-lifecycle-kit:stage-exit`; `lc-gate run pr <branch> --wait`; `lc-gate merge pr <branch>` | every PR of the plan merged |
| Check what actually enforces the gate | `lc-gate enforcement` (`--strict` in a script) | |
| Turn branch protection on | `lc-gate protect [--branch <stage branch>] --yes` | `ci.required_checks` |
| Add or check a mechanical rule | `lc-rules check`, `lc-rules selftest`, `lc-rules baseline --prune` | `.agents/rules.yaml` |
| Check every criterion has a flow script | `lc-criteria <acceptance file> <flow folder>` | |
| Update the docs | `/agent-lifecycle-kit:update-docs` | |
| Measure the architecture (on request) | `/agent-lifecycle-kit:architecture-audit` | |
| Benchmark agent cost (on request) | `/agent-lifecycle-kit:create-benchmark-skill`, then `/benchmark` | the architecture baseline |
| Run the refactoring program (on request) | `/agent-lifecycle-kit:refactor-architecture` | both baselines, the owner's budget on the board |
| Check pstack is the pinned version | `lc-pstack check` (`diff` for what moved) | |
| See which baseline tools are missing | `lc-tools` | |
| Set pstack's models | `/pstack:setup-pstack` | |
| A second opinion on a design | `/pstack:architect`; a bake-off (**arena**) only for a critical brief | |
| What a change could break | `/pstack:blast-radius` | |
| Understand code or why it is so | `/pstack:how`, `/pstack:why` | |
| Catch up on a long run | `/pstack:ketchup` | |

## Kit skills

| Skill | When | Invoked by |
| --- | --- | --- |
| `lifecycle` | start of any session in an ADLC repository; unsure which step | itself, or you |
| `bootstrap` | a repository without `.agents/project.yaml`, or "is it ready?" | you |
| `shape-product` | requirements, stories, journeys, stages, criteria | you or the lead |
| `lead` | the stage's root session | `lc-spawn` or you |
| `adlc-mode` | any build, fix or investigation; the fork of pstack's poteto-mode ([its divergences](../adlc-mode/DIVERGENCES.md)) | every session |
| `board` | a question or a status for the owner; the keeper's `tick` | every session |
| `stage-exit` | the stage's PRs merged; walk the gate | the lead |
| `review` | one gate session, one question file | `lc-gate run` |
| `update-docs` | "update the docs", after a stage exit | you or the lead |
| `architecture-audit` | **on request**: the DSM baseline | you |
| `create-benchmark-skill` | **on request**: write the project's `benchmark` skill | you |
| `refactor-architecture` | **on request**: the entropy-reduction program | you |
| `adlc-help` | this page | you |

## Commands

| Command | What |
| --- | --- |
| `lc-kickoff <name> <plan>#<pr id>` | write a PR owner's kickoff and make its worktree |
| `lc-spawn <name> <workdir> <brief>` | start a full session in its own tmux window and tab |
| `lc-ready` | report code-ready: checks the PR and the design receipt, walks the ready gate |
| `lc-lane` | stack lanes: `request`, `release`, `status` |
| `lc-close <name>…` | close sessions |
| `lc-view` | the sessions and their state |
| `lc-tell <session\|lead> "<line>"` | one line into a session, logged; `inbox` reads the lead's |
| `lc-log "<line>"` | one line in the running log |
| `lc-park` | park a waiting session; `resume` restarts it |
| `lc-board` | the owner's page and its setters (`start`, `ask`, `answers`, `outcome`, `criterion`, …) |
| `lc-gate` | the stage exit (`pr`) and the PR exit (`ready`): `run`, `status`, `check`, `record`, `merge`, `tally`, `enforcement`, `protect`, `questions`, `hook` |
| `lc-rules` | mechanical rules: `check`, `selftest`, `baseline` |
| `lc-criteria` | criteria without a flow script |
| `lc-pstack` | pstack's folder, pin check, drift |
| `lc-tools` | baseline tools present or missing |

Full usage: [docs/enforcement.md](../../docs/enforcement.md#the-commands) and the top of `gate/gate.mjs`.

## Keeping this page true

A skill added to `skills/` or a command added to `bin/` gets its row here in the same pull request; `tests/help.test.mjs` fails while one is missing.
