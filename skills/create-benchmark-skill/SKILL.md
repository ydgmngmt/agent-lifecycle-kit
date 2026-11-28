---
name: create-benchmark-skill
description: Generate a repository's own agent development cost benchmark skill (`benchmark`) from its product docs, code map, architecture baseline, git history and ADLC workflow. Use only when the owner or the lead asks for it by name (/create-benchmark-skill), or to regenerate the benchmark skill after the product's surfaces, modules or workflow changed.
disable-model-invocation: true
---

# Create the benchmark skill

Writes `.claude/skills/benchmark/SKILL.md` in the repository (`docs.benchmark` names it), from [the template](../../templates/benchmark-skill.md), filled with what this product and this codebase are. The benchmark then measures what autonomous engineering costs here per correctly completed requirement. This skill writes the benchmark; it runs nothing expensive.

## Rules

- **Facts from the repository.** Every area, task type, surface and stage in the generated skill points to the doc, the module or the commit it came from. What the repository cannot tell goes to the owner (`grilling`), one round at a time, with a recommended answer.
- **Never invent a capability.** An area with no implementation or no usable history is listed under pending coverage, not given made-up tasks.
- **An existing skill is not overwritten.** With a `benchmark` skill present, show the differences the template and the repository suggest, section by section, and apply only what the owner agrees. Hand-tuned text wins over the template.
- **Leave it public-safe.** The kit holds only the template; the product's skill lives in the product's repository.

## Scope limits

The generated skill keeps the template's Scope limits section as written: 8–12 tasks, two trials each, one parallel experiment (sequential against four agents), historical telemetry before new runs, the extension surface only where implemented. Only the owner raises a limit, for a named run.

## Inputs

`.agents/project.yaml` (`lifecycle` says how): `docs.product`, `docs.stories`, `docs.journeys`, `docs.code_map`, `docs.agents`, `docs.lifecycle`, `docs.acceptance`, `docs.verification`, `architecture.dir`, `sessions`, `handoff_dir`, `stage.plans`. The git history and the host's merged pull requests. pstack's **how** and **why** (`lc-pstack path`) for what a module does.

## Steps

1. **Surfaces → tracks.** From the product docs and the code: track A is building the product itself. Add a track for each surface where someone other than the product team builds on it (an app builder, an SDK, a plugin or extension API, a public API with customer code), with the interfaces meant to suffice and only the capabilities it implements today. No such surface: track A only, and sections 9 and the track B lines are deleted.
2. **Areas.** From the code map and the architecture baseline (run `architecture-audit` first when there is none, or mark section 8 pending): each area with its owning modules. For each, the task types the history actually shows (feature, rule change, bug fix, migration, contract change, performance), each with candidate commits or pull requests whose requirement and expected behaviour can be rebuilt, and a complexity guess (low, medium, high) labelled as an estimate. Prefer tasks that have acceptance criteria or flow scripts: they decide success without a model. Then choose 8–12 for the suite, spread over complexity and weighted to frequent changes and the baseline's hotspots; the rest stay listed as candidates.
3. **Invariants.** The product's security, tenancy, permission, sandbox and data rules from `docs.agents` and the decisions, named in sections 4, 11 and 15 as compliance checks.
4. **Stages.** The ADLC stages this repository actually runs, from `docs.lifecycle` and the kit's `lifecycle` skill, each with the session role or subagent that spends its tokens and how a transcript is matched to it (the session's tmux window name from `lc-spawn`, the gate step from `lc-gate`, the subagent's description in its `.meta.json`).
5. **Historical telemetry.** For each chosen task, find the transcripts of the sessions that built it (`handoff_dir` trails and logs, the harness's session store) and mark it comparable (every session and subagent present, model and effort known, the same workflow version) or not, with the reason. A comparable run is the task's first trial.
6. **Instrumentation.** The harness the repository's sessions run on (`sessions.agent_cmd`) and where its usage, tool calls and cost can be read; check the transcript format on the installed version before writing it down. A measure no source gives is written as missing instrumentation, never estimated silently.
7. **Run shape.** One batch of independent requirements for the parallel experiment, checked against the machine (`machine`, `sessions.memory_floor_mb`) for four concurrent agents, and the benchmark keys for the project file: `benchmark.dir` (task definitions and runner, default `benchmarks/agent-development/`), `benchmark.results` (default `benchmarks/results/`), `benchmark.command`, `benchmark.budget` (asked of the owner: a token or money cap per periodic run).
8. **Write.** Fill the template: replace every `<…>` or delete the line with its reason; keep the section numbers so results compare across products. Show the draft; write it once the owner agrees. The project file changes (`docs.benchmark` and the `benchmark:` block) go in the owner's own pull request when the project file is protected.
9. **Report.** The tracks, the chosen tasks and which already have comparable telemetry, pending coverage, missing instrumentation, and the questions left for the owner.
