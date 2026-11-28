#!/usr/bin/env bash
# Put the kit's commands on the PATH. The kit is built for Claude Code, which loads its skills as a plugin (README).
#  - bin/lc-* are linked into ~/.local/bin;
#  - skill links an earlier version made in ~/.agents/skills are removed.
# It never overwrites an existing entry that isn't its own link. Run again after `git pull`;
# `install.sh --uninstall` removes the links.
set -euo pipefail
kit=$(cd "$(dirname "$(readlink -f "$0")")" && pwd)
skills_dir=${AGENTS_SKILLS_DIR:-$HOME/.agents/skills}
bin_dir=${LC_BIN_DIR:-$HOME/.local/bin}
mkdir -p "$bin_dir"

link() { # link <target> <link-path>
  if [[ -L $2 && $(readlink -f "$2") == "$(readlink -f "$1")" ]]; then return; fi
  if [[ -e $2 || -L $2 ]]; then echo "skip $2: exists and is not this kit's link" >&2; return; fi
  ln -s "$1" "$2"; echo "linked $2"
}
unlink_own() { # unlink_own <target> <link-path>
  if [[ -L $2 && $(readlink -f "$2") == "$(readlink -f "$1")" ]]; then rm "$2"; echo "removed $2"; fi
}

for l in "$skills_dir"/*; do
  if [[ -L $l && $(readlink "$l") == "$kit"/skills/* ]]; then rm "$l"; echo "removed $l"; fi
done

action=link
[[ ${1:-} == --uninstall ]] && action=unlink_own
for b in "$kit"/bin/lc-spawn "$kit"/bin/lc-close "$kit"/bin/lc-view "$kit"/bin/lc-board "$kit"/bin/lc-gate "$kit"/bin/lc-rules "$kit"/bin/lc-tell "$kit"/bin/lc-log "$kit"/bin/lc-park "$kit"/bin/lc-pstack "$kit"/bin/lc-criteria "$kit"/bin/lc-tools; do $action "$b" "$bin_dir/$(basename "$b")"; done
