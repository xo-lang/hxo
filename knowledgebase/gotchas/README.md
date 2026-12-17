# Gotchas

Surprises that cost more than one attempt. Each file: the symptom, the
cause, the fix, and `Observed: YYYY-MM-DD` (it happened) or `Anticipated`
(it will, if nobody acts).

- [mcp-connected-terminals-run-their-own-servers.md](mcp-connected-terminals-run-their-own-servers.md): `connection: connected` publishes a terminal's sessions to the daemon but the terminal still runs them, with its own MCP servers.
- [lsp-test-stale-diagnostics-flake.md](lsp-test-stale-diagnostics-flake.md): the real `xo lsp` test sometimes shows the previous edit's error after a corrected edit; flaky on main too.
