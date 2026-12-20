# Which process runs a session: solo, connected, attach, daemon, hub

Last verified: 2026-12-19 (main.xo, `cmd_chat`, `cmd_daemon` and `run_daemon_inbox_waker`; session.xo; tunnel.xo)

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
- **Mail wakes a session in its host.** Each process that runs sessions has
  an inbox waker (every 250 ms) that starts a turn for a session with unread
  mail (xw, a peer) and status idle, canceled or error (`session_wakeable`).
  The host file `<bus>/active/<sid>.host` names the process that last
  created, ran or opened the session (pid, `"kind"`: daemon or terminal, and
  a heartbeat every 10 s). Another process skips it while that host
  heartbeats (30 s TTL), and for `wake_grace_seconds` more (default 60,
  global config or `/config`) when the host was a terminal, so its user can
  `hxo --resume` it before a daemon runs it out of sight
  (`session_wake_waits`).
- **`hxo --resume` of a session busy elsewhere** opens it attached to the
  daemon or hub running the turn (`run_attached_tui`), and the session stays
  there; with no terminal (not a TTY) it says where the turn runs and exits.
- **One daemon per folder:** `hxo daemon` holds `<bus>/daemon.lock` while it
  runs (waiting up to 20 s for one that is exiting) and a second exits; a
  daemon's waker also stops when `daemon.json` names another pid.

Related: [mcp-servers-how-they-run.md](mcp-servers-how-they-run.md),
[../gotchas/mcp-connected-terminals-run-their-own-servers.md](../gotchas/mcp-connected-terminals-run-their-own-servers.md).
