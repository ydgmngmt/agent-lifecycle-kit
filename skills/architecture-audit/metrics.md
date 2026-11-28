# Metrics and conventions

Every run uses these definitions. A project may add a metric; it changes none of these without bumping `schema_version` in the baseline and saying why in the report.

## The matrix

- **Elements:** the n units of one level (files for the primary DSM; modules, packages or domains for the others). A module-level edge exists when any file of one module depends on any file of the other.
- **Direct DSM** `D`: `D[i][j] = 1` when element i depends on element j (row depends on column), else 0. Self-dependencies are not counted in `D`.
- **Edge kinds:** the base DSM uses `compile`, `runtime` and `type-only` edges with `confidence: resolved`. Variants, each reported beside it: `+data+behavioral` (resource and event edges, a file → resource → file path collapsed to file → file), `+inferred`, and `code-only` without `type-only` edges.
- **Visibility DSM** `V`: the transitive closure of `D` with every element visible to itself (`V[i][i] = 1`), as in MacCormack et al. 2006. `V[i][j] = 1` when j is reachable from i by a path of length zero or more.

## Global

| Metric | Formula |
| --- | --- |
| Propagation cost | `PC = Σ V[i][j] / n²`: the share of elements a change to a random element may reach, on average |
| Density | `edges(D) / (n · (n − 1))` |
| SCCs | Tarjan's algorithm on `D`; a cycle cluster is an SCC of size ≥ 2 |
| Core size | `|largest SCC| / n`, as a percentage |
| Cycle clusters | their count, and the size of each |
| Depth | the longest path, in edges, in the condensation (each SCC as one node) |
| Cross-module density | `cross edges / Σ over module pairs a ≠ b of |a| · |b|`, at file level |

## Per element

| Metric | Formula |
| --- | --- |
| Direct fan-in, fan-out | column sum and row sum of `D` |
| Visibility fan-in `VFI` | column sum of `V` (counts itself) |
| Visibility fan-out `VFO` | row sum of `V` (counts itself) |
| Blast radius | `VFI − 1` elements, as a count, a share of n, and in lines of code: what a change to it may reach |
| Context size | `VFO − 1` elements and their lines of code: what an agent may need to read to change it |

**Significant component:** an element whose blast radius or context size is in the top decile of its level, or that belongs to a cycle cluster, or that the code map names. Every module is significant.

## Core-periphery classes

Following Baldwin, MacCormack and Rusnak (2014). Let `VFI_c` and `VFO_c` be the visibility fan-in and fan-out of the largest SCC's members (equal across its members).

- **Core:** in the largest SCC.
- **Shared:** `VFI ≥ VFI_c` and `VFO < VFO_c`.
- **Control:** `VFI < VFI_c` and `VFO ≥ VFO_c`.
- **Peripheral:** `VFI < VFI_c` and `VFO < VFO_c`.
- **Isolate:** `VFI = VFO = 1`, listed apart.

When the largest SCC has size 1, there is no core: classify by the medians of VFI and VFO instead (the 2006 method) and say so.

## Per module

| Metric | Formula |
| --- | --- |
| Cohesion | `internal edges / (internal edges + edges leaving + edges entering)`, at file level |
| Public interface size | exported symbols referenced from outside the module, and the files outside references land on |
| Encapsulation | `outside references to the module's entry / all outside references to the module` |
| Internal access | references from outside to a file that is not the module's entry, each listed |
| Boundary violation | an edge against a stated layer order or allowed direction, or an internal access the decisions forbid; each with its source of truth |

The module's entry is its package entry point, its `index` or `__init__`, or what its manifest exports; the report names the rule used per language.

## Change coupling

- **Window:** stated as dates and commits.
- **Size cut:** commits touching more files than the 95th percentile of this repository's commit sizes in the window are excluded from pairs (they still count for churn); the cut value is recorded. Moving the percentile is a scope change.
- **Support** `s(a,b)`: changes touching both a and b. **Confidence** `c(a → b) = s(a,b) / changes(a)`.
- A pair is reported when `s ≥ 3` and `c ≥ 0.3` in either direction; both values are scope and recorded.
- **Hidden coupling:** a reported pair with `V[a][b] = V[b][a] = 0` in the `+data+behavioral +inferred` variant.
- **Churn:** lines added plus deleted per file in the window, excluded commits removed.
- **Change size of a requirement:** files and modules touched per pull request (or per commit where the host has none).

## dependency-graph.json

```json
{
  "schema_version": 1,
  "commit": "<sha>",
  "nodes": [{"id": "src/a.ts", "kind": "file|resource", "module": "orders", "loc": 120}],
  "edges": [{"from": "src/a.ts", "to": "src/b.ts", "binding": "compile|runtime|type-only|data|behavioral", "confidence": "resolved|inferred", "method": "import", "evidence": "src/a.ts:3"}],
  "unresolved": [{"from": "src/c.ts", "expression": "import(name)", "evidence": "src/c.ts:40", "reason": "dynamic"}]
}
```

## architecture-baseline.json

```json
{
  "schema_version": 1,
  "toolchain": {"command": "<cmd>", "version": "<toolchain commit or version>", "tools": {"<tool>": "<pinned version>"}},
  "commit": "<sha>",
  "date": "<ISO date>",
  "scope": {"include": [], "exclude": [], "languages": [], "unit": "file", "edge_kinds": [], "history": {"from": "<sha>", "to": "<sha>", "size_cut": 0}},
  "modules": {"<module>": {"files": [], "entry": [], "layer": "<layer or null>", "allowed": []}},
  "global": {"<variant>": {"n": 0, "propagation_cost": 0, "density": 0, "core_share": 0, "cycle_clusters": [], "depth": 0, "cross_module_density": 0}},
  "per_module": {"<module>": {"vfi": 0, "vfo": 0, "cohesion": 0, "encapsulation": 0, "interface_size": 0, "blast_radius": 0, "context_loc": 0, "class": "core|shared|control|peripheral|isolate"}},
  "per_file": {"<path>": {"dfi": 0, "dfo": 0, "vfi": 0, "vfo": 0, "class": "core"}},
  "violations": [{"from": "", "to": "", "kind": "layer|internal", "evidence": ""}],
  "approved": {"cycles": [], "violations": [], "edges": []},
  "budgets": {"<module>": {"cross_module_edges": 0, "vfo": 0}},
  "invariants": [{"id": "", "statement": "", "check": ""}]
}
```

Numbers are exact (no rounding in the JSON); the report rounds for reading.
