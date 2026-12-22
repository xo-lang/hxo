# Permission rules: what they match, and who they bind

Status: Built

**Problem** (2026-12-21). Rules were matched against the raw text of a call:
`Bash(git status*)` under `allow` also allowed anything chained after it, and
a `deny` missed the same command written another way. Subagents ran without
the parent's rules, and a plugin that failed turned a denial into an allow.

**Built.**

- `shell_rules.xo` splits a line into its simple commands. `allow` needs all
  of them covered (`permission_allowed_by`); `deny` and `ask` need one
  (`matches_permission_rule`). A line that does not parse is never allowed by
  a rule.
- Path rules compare worked-out paths, and one for a writing tool covers
  Edit, Write and ApplyPatch. Both the name given and the file it leads to
  through symbolic links count (`real_paths` in the `before_tool` call, from
  the kernel): `deny` and `ask` need one to match, `allow` needs both.
- `hxo run --json` has no one to ask, so it denies approvals at once and
  counts them in `approvals_denied`.
- `check_tool_call` (kernel.xo) is the one way to ask whether a call may run.
  An error is a denial, and so are arguments that were not whole JSON.
- A child agent mounts `parent_guard_plugin`, which passes its calls through
  the parent's `before_tool` and `after_tool`. Approvals go to the parent.
- In the terminal, letters do not answer an approval while the composer has
  text or within 700 ms of the last key. `a` and `p` only select; Enter
  confirms.

**Not covered.** This is not a sandbox: scripts, interpreters and
hard links get around rules.
