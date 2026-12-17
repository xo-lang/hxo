# Gotchas

Surprises that cost more than one attempt. Each file: the symptom, the
cause, the fix, and `Observed: YYYY-MM-DD` (it happened) or `Anticipated`
(it will, if nobody acts).

- [lsp-test-stale-diagnostics-flake.md](lsp-test-stale-diagnostics-flake.md): post-edit diagnostics showed the previous edit's error (an older check still in flight); fixed by waiting for a hover answer after the change.
- [mcp-connected-terminals-run-their-own-servers.md](mcp-connected-terminals-run-their-own-servers.md): `connection: connected` publishes a terminal's sessions to the daemon but the terminal still runs them, with its own MCP servers.
