# Gotchas

Surprises that cost more than one attempt. Each file: the symptom, the
cause, the fix, and `Observed: YYYY-MM-DD` (it happened) or `Anticipated`
(it will, if nobody acts).

- [bus-wake-skips-canceled-sessions.md](bus-wake-skips-canceled-sessions.md): mail never woke a session whose last turn was canceled or failed (only `idle` was woken); `session_wakeable` now covers both.
- [chatgpt-authorize-rejects-curl.md](chatgpt-authorize-rejects-curl.md): auth.openai.com answers 400 `invalid_authorize_request` to any authorize request from curl, Codex's own too; test sign-in parameters in a browser.
- [compaction-keeps-newest-oversized-tool-result.md](compaction-keeps-newest-oversized-tool-result.md): one 4.9 MB MCP result sat in the messages compaction never trims, so every request went over 1M tokens; tool results are now capped and saved to a file.
- [lsp-test-stale-diagnostics-flake.md](lsp-test-stale-diagnostics-flake.md): post-edit diagnostics showed the previous edit's error (an older check still in flight); fixed by waiting for a hover answer after the change.
- [mcp-catalog-command-not-on-daemon-path.md](mcp-catalog-command-not-on-daemon-path.md): a catalog server's command is found on the daemon's `PATH`, which a daemon not started from a login shell may lack; failed servers are retried every 60 s.
- [mcp-connected-terminals-run-their-own-servers.md](mcp-connected-terminals-run-their-own-servers.md): `connection: connected` publishes a terminal's sessions to the daemon but the terminal still runs them, with its own MCP servers.
