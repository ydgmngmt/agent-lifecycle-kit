---
name: architecture-audit
description: A reproducible measurement of how hard a codebase is to understand, change and build in parallel, by the Design Structure Matrix method of MacCormack, Baldwin, Rusnak and Sturtevant. It extracts the real dependency graph, builds direct and transitive matrices, computes propagation cost, cycles and the core, adds git change coupling and agent ownership boundaries, and leaves a versioned baseline, a ranked backlog and proposed CI budgets. Measurement only. Run it only when the owner or the lead asks for it by name (/architecture-audit), never on your own initiative.
disable-model-invocation: true
---

# Architecture audit

Measure how hard this codebase is to understand, change, maintain and build in parallel by autonomous agents, and where coupling, hidden dependencies and change propagation cost more than they need to. The result is a baseline that a later entropy-reduction effort is planned against and checked against.

Sources: MacCormack, Rusnak, Baldwin, *Exploring the Structure of Complex Software Designs* (2006); Sturtevant, *System Design and the Cost of Architectural Complexity* (MIT, 2013); MacCormack, Lagerström, Baldwin, *A Methodology for Operationalizing Enterprise Architecture and Evaluating Enterprise IT Flexibility* (2015). [metrics.md](metrics.md) fixes every formula and convention; use those definitions as written, so two runs compare.

## Rules

- **Measurement, not refactoring.** No production behaviour changes. You add only the analysis toolchain and its outputs.
- **Evidence only.** Every claim cites a measured number, a `path:line`, a commit, or a command and its output. No judgement of code style or taste.
- **Directories are not boundaries.** A module boundary is what the dependency graph, the code map (`docs.code_map`) or a decision (`docs.decisions`) shows. Where a folder and the graph disagree, report it as a finding.
- **Say what is uncertain.** Unresolved and inferred dependencies are kept apart, with their method and confidence, and every metric is reported with and without them.
- **Measured is not estimated.** Label each number `measured` (computed by the toolchain from this commit or its history) or `estimate` (your reasoning), everywhere it appears.
- **Leave intended dependencies alone.** A dependency on stable infrastructure, a shared contract or a genuinely deep module is not a cost without evidence that it causes one (co-change, churn, a defect or a conflict). Propose no abstraction whose only gain is a better metric.
- **No arbitrary thresholds.** Budgets come from this baseline and the intended architecture, never from a universal number.

## Inputs

`.agents/project.yaml` (the `lifecycle` skill says how): `architecture.dir` (default `docs/architecture/`), `architecture.command`, `docs.code_map`, `docs.decisions`, `docs.agents` (invariants and the rule table), `paths`, `.agents/rules.yaml`. A repository without the project file is audited the same way, with the defaults. pstack's **how** and **why** (`lc-pstack path`) answer what a piece of code does and why it is shaped so; **blast-radius** is the method for one change, this skill for the whole system.

An earlier `architecture-baseline.json` means this run is a comparison: reuse its scope, granularity and edge kinds unchanged (Comparing runs, below).

## Steps

### 1. Scope

Write down, before any extraction: the commit, the languages, the include and exclude globs (generated, vendored, build output, fixtures and test code each stated: in or out, and why), the unit of the primary DSM (the source file), the module map (declared modules from manifests, workspaces, the code map; the intended layers and allowed directions where a doc states them), and the history window for step 5. These go into the baseline's `scope` block.

### 2. Toolchain

Build a reproducible toolchain in the repository, under `tools/architecture/` or the repository's equivalent, run by one command (a package script or make target), recorded as `architecture.command`. Prefer language-aware tools the repository already has, then established ones (TypeScript: the compiler API, ts-morph or dependency-cruiser; Python: grimp or the `ast` module; Go: `go list -deps -json`; Java: jdeps; Rust: cargo metadata and rust-analyzer). Pin their versions. The code follows the repository's own rules (`.agents/rules.yaml`, the linter, no comments where the project has that rule). The toolchain is deterministic: same commit, same scope, byte-identical JSON.

### 3. Dependency extraction

Extract an edge list, one edge per (source, target, kind), each with its evidence (`path:line`), `binding` (`compile`, `runtime`, `type-only`, `data`, `behavioral`) and `confidence` (`resolved` or `inferred`, with the method). Cover:

- imports, exports and re-exports, resolved through path aliases, barrels and package entry points to the defining file;
- function and service calls across files, and type and interface references;
- shared mutable state: module-level singletons, globals, caches written from more than one file;
- data: database tables and columns, schemas, migrations, ORM models;
- API contracts: HTTP routes, RPC and GraphQL definitions and their clients;
- events and messages: each publisher and consumer of a topic, queue or event name;
- configuration and environment keys, and feature flags;
- dependency injection and runtime wiring: containers, registries, plugin loaders, reflection;
- access to another module's internals: a reference to a file that is not that module's public entry.

Shared resources (a table, a topic, a route, a config key) become resource nodes; each access is a file → resource edge. Dynamic imports, string-built names and reflection that cannot be resolved go to `unresolved` with the expression's `path:line`. Write `dependency-graph.json` (shape in [metrics.md](metrics.md#dependency-graphjson)).

Check the extractor before trusting it: pick ten files at random, read them, and list their dependencies by hand; record the recall and precision against the extractor's edges in the report.

### 4. Matrices and structure

At each level (system, packages or subsystems, business domains where the code map names them, modules, files), compute by [metrics.md](metrics.md): the direct DSM and the visibility (transitive) DSM; strongly connected components; the condensation and its depth; core-periphery classes; clusters; fan-in and fan-out, direct and visibility; propagation cost; density; cross-module density; boundary violations; public interface complexity; cohesion; the change blast radius and the context size of every component above the significance cut the metrics file defines.

Order each DSM so structure shows: by condensed topological order, cycles kept together, then by visibility fan-in. Render `dsm-direct.svg` and `dsm-transitive.svg` at the module level with module bands marked, and the file level where it stays readable; above a few hundred files, add an HTML page with drill-down from module to file. Readable means a module's name can be read beside its band.

### 5. Change coupling

From `git log` over the window in scope: per-commit file sets, after removing merges, commits touching only generated, vendored or lock files, formatting and rename-only commits (by `git diff -w -M` producing no content change), and commits above the size cut metrics.md derives from this repository's distribution. Record every exclusion and its count. Group commits into changes by pull request where the host shows them.

Compute co-change support and confidence per file pair and module pair, churn per file, and from them: hidden coupling (co-change with no path either way in the visibility DSM), static coupling that never co-changes, scattered logic (one kind of change spread over many modules), repeated cross-module changes, high-churn high-coupling files, and changes where a small requirement (the PR or issue title) produced a large changeset. Co-change is observed correlation, not a proven dependency: say so in each finding, and confirm a semantic link only by reading the code at both ends.

### 6. Agent development suitability

Per module: its minimum context (the files and lines an agent must read to change it safely: its own files plus its visibility fan-out, with lines summed), the transitive dependencies behind that, whether it can be developed alone (no cycle with another module, few co-changes outside it), the modules it must change with, its conflict hotspots (files many changes touch, across many authors or pull requests), and the verification scope of a typical change (the tests that reach its visibility fan-in). Judge whether each public interface hides its internals: the share of outside references that land on its entry, against those that reach past it.

Replay at least five real changes from the history, features and bug fixes both, each with the commit range and its title: the files the change touched (measured) against what the DSM predicts from its first file (blast radius and context). Then propose agent ownership boundaries: groups of modules with few cross-group edges and few cross-group co-changes, each with the edges and co-changes that would still cross it.

### 7. Optimization opportunities

Each opportunity has: the root cause, the components it touches, the evidence (numbers, `path:line`, commits), two possible solutions with their trade-off, and the measured outcome expected (which metric moves, from what to about what, as an estimate, and which change pattern it shortens). Rank by expected cut in unneeded coupling and propagation, change locality gained, agent context saved, parallel independence gained, against implementation effort and regression risk. Ranking is ordinal with the reason for each place; no invented score.

### 8. Governance

- **Regenerate:** `architecture.command` rebuilds every deliverable from a clean checkout; prove it by running it twice and diffing the JSON.
- **Check:** a check mode of the same command compares a candidate against the committed baseline and fails on: a new cycle or a grown one not in the baseline's approved list, a new boundary violation, a new reach into a module's internals, a rise in cross-module edges or in a module's visibility fan-out beyond its budget without an approved entry, and any broken invariant the baseline records. Budgets per module come from the baseline and the intended architecture.
- **Rules:** each boundary the project has decided (who may import what, which internals are closed) is proposed as an `lc-rules` rule in `.agents/rules.yaml`, with its red and green examples, naming the decision.
- **Proposed, not switched on:** the rule file, the CI workflow and the project file are owner-approval files. Write the proposals into the report and `optimization-backlog.md`; a question goes on the board (`board` skill) for the owner to decide.

## Comparing runs

A comparison holds only at the same scope, granularity and edge kinds; a run that changes any of them says so first and recomputes the old commit under the new scope before comparing. Metrics must not improve by artifice. Report alongside every global number: the node count, the propagation cost with re-export-only and forwarding files folded into their target, events and DI resolved to the publisher → consumer edge they stand for, and the per-file visibility fan-in and fan-out of files present in both runs. A drop that comes from more files, a new forwarding layer, a dependency moved behind an event, or a change of granularity is reported as such, not as an improvement.

## Deliverables

In `architecture.dir` (default `docs/architecture/`), unless the repository keeps such files elsewhere:

| File | Holds |
| --- | --- |
| `complexity-report.md` | scope, method and limits; the extractor check; global and per-module metrics; structure (cycles, core, hubs, layering); agent suitability and the replayed changes; uncertainty |
| `architecture-baseline.json` | the versioned, machine-readable baseline (shape in [metrics.md](metrics.md#architecture-baselinejson)) |
| `dependency-graph.json` | nodes, edges, unresolved references |
| `dsm-direct.svg`, `dsm-transitive.svg` | the ordered matrices; an HTML drill-down beside them where the system is large |
| `change-coupling-report.md` | filters and their counts, coupled pairs, hidden coupling, hotspots, static against observed |
| `optimization-backlog.md` | the ranked opportunities and the governance proposals |

Land the toolchain and the deliverables as one pull request on their own branch; the lead decides whether it joins a stage or goes straight to the default branch. Then report: the headline numbers (propagation cost, core share, largest cycle, cross-module density, each `measured`), the top three opportunities, what could not be analysed and why, the regenerate command, and the decisions waiting for the owner.
