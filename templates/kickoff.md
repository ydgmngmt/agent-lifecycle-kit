Read {{kit}}/skills/adlc-mode/worker.md before anything else.

Use the `adlc-mode` skill ({{kit}}/skills/adlc-mode/SKILL.md). You are the PR owner of one pull request, from build to merge.

# {{title}}

- Plan section: `{{plan}}#{{section}}`. Read it first: its goal is yours and its boxes are your scope
- Session name: `{{name}}`. Worktree and branch: `{{worktree}}`, `{{branch}}` off `{{stage_branch}}`
- Design receipt, before any code: `{{design}}`, with the sections Architect output, Owner module, Rejected alternatives, Principle leaves read, Statechart, Screen properties. The last two may read "n/a: <reason>"
- Lane: {{lane}}
- Bar: the plan section's boxes checked and the ready gate's verdict PASS at your head. Nothing above it
- Code-ready: report it with `lc-ready`, nothing else
- Merge, on a PASS verdict: `{{merge}}`
- Report: `{{handoff}}/reports/{{name}}.md` (the kit's `skills/lifecycle/report.md`); trail: `{{handoff}}/trails/{{name}}.tsv`
- A correction's rule goes in the rule table of `{{agents}}`
- Questions for the owner go through the lead (`{{lead}}`): `lc-tell lead`
{{rigor}}