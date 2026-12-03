#!/usr/bin/env bash
# SessionStart hook (compact|resume): in a repository with .agents/project.yaml, put the adlc-mode reload
# line and this kit's skills/adlc-mode/SKILL.md into the session's context. Elsewhere it prints nothing.
# It always exits 0. Input: the hook's JSON on stdin (its cwd).
kit=$(dirname "$(dirname "$(readlink -f "$0")")")
input=$(cat)
cwd=$(node -e 'try { process.stdout.write(String(JSON.parse(process.argv[1]).cwd || "")) } catch {}' "$input" 2>/dev/null)
[[ -n $cwd && -d $cwd ]] || cwd=$PWD
root=$(git -C "$cwd" rev-parse --show-toplevel 2>/dev/null) || exit 0
[[ -f $root/.agents/project.yaml ]] || exit 0
node -e '
const { readFileSync } = require("node:fs");
const kit = process.argv[1];
const line = "This session works under adlc-mode, reloaded after compaction or resume. Owner sessions and subagents: reread " + kit + "/skills/adlc-mode/worker.md before your next action. The lead: reload the lead skill, run lc-pstack path, reread the playbook you are in.";
const skill = readFileSync(kit + "/skills/adlc-mode/SKILL.md", "utf8");
process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: line + "\n\n" + skill } }) + "\n");
' "$kit" 2>/dev/null
exit 0
