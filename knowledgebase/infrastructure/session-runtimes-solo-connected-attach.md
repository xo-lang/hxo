# Which process runs a session: solo, connected, attach, daemon, hub

Last verified: 2026-12-17 (main.xo, `cmd_chat` and `cmd_daemon`; tunnel.xo)

Every Hxo process that runs sessions builds its own runtime: its own plugins,
tools, MCP servers and session store. "Connected" shares where sessions are
*seen*, not where they *run*.

| How Hxo is started | Who runs the sessions | Who sees them |
| --- | --- | --- |
| `hxo` with `connection: solo`, or `--solo` | The terminal | The terminal's own Web UI |
| `hxo` with `connection: connected` (default) | The terminal | The terminal publishes them to this computer's daemon over a tunnel it opens (tunnel.xo, `run_tunnel_client`); the daemon's Web UI and its hub show them |
| `hxo --attach URL` | The daemon or hub at URL | The terminal is only a screen for it (`run_attached_tui`) |
| `hxo daemon` | The daemon, for sessions started in its Web UI | The daemon's Web UI, and its hub if it has one |
| `hxo hub` | The hub, for sessions started on it | Every computer connected to it |

Consequences:

- Settings that change a session's tools (MCP servers, plugins, hooks) are
  read by each process when it starts. A connected terminal does not use the
  daemon's copies.
- A hub forwards a request for `/sessions/{id}/...` to the computer that owns
  the session (daemon.xo, `TunnelHub.owner_of` then `tunnel_forward`).
- `--worktree` forces a terminal to run solo.

Related: [mcp-servers-how-they-run.md](mcp-servers-how-they-run.md),
[../gotchas/mcp-connected-terminals-run-their-own-servers.md](../gotchas/mcp-connected-terminals-run-their-own-servers.md).
