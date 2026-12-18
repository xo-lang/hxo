# Connected terminals run their own MCP servers, not the daemon's

Observed: 2026-12-17

**Symptom.** A design assumed that with `connection: connected` the daemon
runs every session's MCP servers, so one daemon-side change (an upgrade, a
restart) would reach all terminals. It would not.

**Cause.** "Connected" means a terminal *publishes* its sessions to the
daemon (tunnel.xo, `run_tunnel_client`); the terminal still *runs* them, with
its own runtime and its own MCP children (main.xo: "this terminal runs its
sessions itself and publishes them to a hub"). Only `hxo --attach` makes
another process run a terminal's sessions.

**Fix.** Before designing anything that changes a session's tools, check
which process runs the session:
[../infrastructure/session-runtimes-solo-connected-attach.md](../infrastructure/session-runtimes-solo-connected-attach.md).
To act on every copy, either reach each process (the daemon has a tunnel to
each connected terminal) or move the servers into one process
([../designs/mcp-daemon-broker.md](../designs/mcp-daemon-broker.md)). Since
2026-12-17 a connected terminal uses the daemon's copies by default
(`"mcp_servers": "daemon"`, mcp_broker.xo); with `"mcp_servers": "own"`, a
solo terminal, or a server the daemon runs another way, this still holds.
