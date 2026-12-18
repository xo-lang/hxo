# MCP broker in the daemon, and managed MCP servers

Status: Part 1 (the broker) built 2026-12-17, the default since then; part 2 (the catalog) built 2026-12-17, see [mcp-catalog.md](mcp-catalog.md)

## Context

Each Hxo process that runs sessions starts its own copies of every stdio MCP
server ([../infrastructure/mcp-servers-how-they-run.md](../infrastructure/mcp-servers-how-they-run.md)).
Nothing installs, versions or upgrades a server, and a change made with
`/mcp` reaches one process only. Hxo's own updates, by contrast, roll out
from the hub with signed manifests and rollback (update.xo).

A stdio MCP server has exactly one client, the process that started it; its
connection state (the `initialize` handshake, capabilities, subscriptions)
belongs to that client. Nothing stops that client carrying calls for many
sessions, and Hxo already does so inside one process. Streamable HTTP lets
one server have many clients, each with its own `Mcp-Session-Id`.

## Decision (proposed)

### 1. The daemon brokers MCP for the computer

1. The daemon holds one upstream connection per server per environment
   (the existing `mcp_env_key`).
2. It serves a local MCP endpoint (Streamable HTTP, this machine only).
   Each connected terminal opens its own MCP session there instead of
   starting children.
3. The daemon maps between them: it renumbers JSON-RPC ids, forwards
   cancellation and progress to the caller, and copies list-changed
   notifications to every client.
4. Requests from a server to its client (sampling, elicitation, roots) go to
   the client whose call is in flight. Hxo implements none of them today, so
   the daemon refuses them.
5. Solo terminals keep their own children.

Other harnesses use the same endpoint: their MCP config points at the daemon
(over HTTP, or through an `hxo mcp` stdio shim), so every agent on a computer
shares the daemon's servers.

### 2. The hub manages which servers run, and their versions

1. The hub keeps a catalog: per server, a name, a version, how to run it
   (command or URL), and for a downloadable server one binary per platform
   with its SHA-256, in a signed manifest like Hxo's releases.
2. Each daemon installs into `~/.hxo/mcp/<name>/<version>/`, keeps the
   previous version for rollback, and swaps once no call to that server has
   run for 15 s (as `UPDATE_IDLE_SECS`), restarting its one upstream copy
   (`McpManager.restart`).
3. A per-computer setting `mcp_update: auto | notify | off`, like `update`.
4. The daemon writes each harness's MCP config entries, as it would manage
   their hooks.

Order: the catalog of which servers run (2.1 without binaries) first, then
the broker, then binary installs.

## What was built (part 1)

`mcp_broker.xo`. Simpler than 1.2 and 1.3 above: the daemon serves each of
its stdio servers as a plain Streamable HTTP MCP server, one URL per server,
so a terminal's existing HTTP client (`run_mcp_http_actor`) is the broker's
client and no id mapping is needed.

- `GET /mcp` lists the daemon's connected stdio servers with a fingerprint
  of how each runs (command, args, folder, env: `mcp_spec_fingerprint`).
  `POST /mcp/{name}` takes one JSON-RPC message: initialize, ping,
  tools/list (the tools the daemon read at start), tools/call,
  resources/list and read, prompts/list. Loopback addresses only, and the
  daemon's token (Bearer). Never on a hub.
- A connected terminal with `"mcp_servers": "daemon"` (the default since
  2026-12-17; it was `own` while the broker was new) asks
  `GET /mcp` at start and uses the daemon's URL for every server whose
  fingerprint matches its own spec (`broker_mcp_specs`); any other server
  it starts itself, so a workspace `.mcp.json` server or one set up another
  way never runs as the wrong thing.
- A call carries the session's environment in `_meta["hxo/env"]` (only to
  the daemon: `McpSpec.via_daemon`), so the daemon picks the process for it
  by `mcp_env_key` as for its own sessions. One copy per computer is one
  copy per distinct session environment, at most `MCP_MAX_ENV_CHILDREN`.
- `/mcp restart NAME` in the daemon reaches every terminal at its next call
  (`McpManager.routes` gives the live channel; a call that meets the old,
  closed one is sent again once). Terminals restart nothing.
- A tool result is the text the daemon's own sessions would get
  (`format_mcp_result`), sent as one text item.
- The daemon going away: a call it cannot take (unreachable, an HTTP error,
  the server not running there) is tried again for `MCP_DAEMON_GRACE`
  (15 s), which covers a restart onto a new build on the same address. Past
  that the terminal starts its own copy of that server from the command it
  kept (`local_mcp_spec`) and uses it (`run_mcp_daemon_actor`) until the
  daemon answers again: every 30 s the terminal asks the daemon for the
  server's tools, and once it answers, the next call goes to the daemon's
  copy, and the terminal's own copy ends once the calls running in it
  finish. The daemon keeps its address across restarts (its
  `--addr`, default 127.0.0.1:7781); a daemon moved to another address is
  not followed, and the terminal keeps its own copy.
- An https daemon (`--tls-cert`, or its self-signed certificate): the
  brokered spec carries the certificate's pin (`McpSpec.daemon_pin`) and
  every request checks it, as `hxo --attach` does.
- Tools that change: every broker answer carries a digest of the server's
  current tools in `_meta["hxo/tools"]`, and the terminal also asks for it
  every 30 s. One other than at its start makes the terminal reload that
  server (`McpManager.restart` on its side: an HTTP reconnect, nothing
  restarts), so a restart onto another version reaches each terminal within
  30 s, or at its next call.
- Other harnesses: `hxo mcp serve NAME` is the daemon's server NAME over
  stdio (`run_mcp_shim`), for any MCP config (`"command": "hxo", "args":
  ["mcp", "serve", "NAME"]`); `hxo mcp shared` lists the names with that
  line. A `tools/call` carries the harness's environment, so the daemon
  runs the server as that harness would. A request the daemon cannot take
  for 15 s gets a JSON-RPC error (no own copy: the shim has no config).

Calls run at once over one connection (`McpConn` in plugins_mcp.xo), the
first fix the Consequences below name, so terminals sharing a server do not
queue behind each other's slow calls.

Tried on a Mac on 2026-12-17 with a second daemon (its own HOME and port)
running `xo mcp` (xo 0.64.1): a connected terminal with `mcp_servers:
daemon` logged `[mcp] using the daemon's xo` and listed it as `http` to the
daemon's `/mcp/xo`; two `hxo mcp serve xo` clients ran `explain` and
`check` at once; the computer ran two `xo mcp` processes, both the
daemon's (its own, and one for the clients' environment), none under the
terminal.

The default became `daemon` on 2026-12-17 (the owner's decision), after
the catalog was built: terminals get catalog servers only in this mode.
Test: mcp_broker_test.xo.

## Consequences

- One copy of each server per computer, and an upgrade is one swap in the
  daemon; terminals do not restart.
- Calls from all terminals queue on one connection. Fix by sending several
  requests at once over it (JSON-RPC allows it) instead of
  `run_mcp_stdio_actor`'s one at a time, or by a small pool of copies.
- A daemon restart briefly cuts every terminal's MCP; terminals reconnect,
  as stdio children are restarted today.
- A server that depends on its working folder still needs one copy per
  workspace; the environment key gives that.
- The coordination tools served by a hub need none of this: they upgrade
  with the hub, and an `hxo mcp` shim upgrades with Hxo.

## Alternatives

| Alternative | Why not |
| --- | --- |
| Keep a copy per process and broadcast restarts over each terminal's tunnel | Works for restarts, but keeps N copies per computer and leaves solo terminals and other harnesses out |
| Every terminal attaches to the daemon (`--attach`) | Moves the whole session, not just MCP, into the daemon; a bigger change than needed |
| Harnesses connect straight to remote HTTP servers | Fine for HTTP servers, which the catalog still lists; does nothing for stdio servers |

## First experiment

Add the local MCP endpoint to `hxo daemon` (daemon.xo, local requests only),
exposing the daemon's existing servers, and an option for a connected
terminal to use it instead of starting children. Test: two terminals plus the
daemon leave exactly one child process for a server (by the daemon's PID),
and restarting it through the daemon is seen by both terminals with neither
restarting.
