# MCP servers: where they are configured and how they run

Last verified: 2026-12-17 (plugins_mcp.xo, mcp_broker.xo, profile_loader.xo, main.xo)

## Where they are configured

Read when a process starts, from (the list `/mcp` prints when none is set, main.xo):

- `~/.hxo/config.json`: the `mcps` list, or a Claude-style `mcpServers`
  object (profile_loader.xo).
- `~/.hxo/mcp.json` and the workspace's `.mcp.json`: the standard
  `{"mcpServers": {...}}` file (`discover_mcp_json_specs`).
- `.hxo.json` in the workspace.
- `--mcp NAME=CMD` on the command line (`parse_cli_mcp_spec`).

A server is either a command (stdio) or a `url` (Streamable HTTP). `${VAR}`
and `${VAR:-default}` expand from the environment.

## Which process runs them

Every process that runs sessions has its own MCP manager (main.xo, the
runtime builder calls `new_mcp_manager()`), so each starts its own copies:
each terminal (solo or connected), the daemon, and a hub. See
[session-runtimes-solo-connected-attach.md](session-runtimes-solo-connected-attach.md).

A computer with a daemon and three connected terminals runs at least four
copies of each stdio server, unless the terminals use the daemon's copies:
with `"mcp_servers": "daemon"` (the default since 2026-12-17; `"own"` in
`~/.hxo/config.json` or `/config`, Tools, turns it off), a connected terminal uses the daemon's copy of every stdio server
the daemon runs the same way (`GET /mcp`, `POST /mcp/{name}` on the
daemon, mcp_broker.xo). Its log says `[mcp] using the daemon's NAME` and
`/mcp` shows that server as `http` to the daemon's `/mcp/NAME`. Solo
terminals, `--solo`, and servers the daemon does not run the same way keep
their own copies. If the daemon stops answering for more than 15 s, the
terminal starts its own copy of that server (log: `[mcp] the daemon's
'NAME' is gone: this terminal runs its own`) and goes back to the daemon's
within 30 s of the daemon answering again (`... is back: using it again`).
An https daemon works too (its certificate pin is checked).

Another harness (Claude Code, Codex, an IDE) can use the daemon's copy too:
`hxo mcp shared` prints, for each server the daemon shares, the entry for
that harness's MCP config, `"NAME": {"command": "hxo", "args": ["mcp",
"serve", "NAME"]}`.

## How a stdio server runs

- A child process of the Hxo process, one per distinct session environment
  (`mcp_env_key`, a digest of the variables minus volatile ones such as
  `TERM_SESSION_ID`), at most `MCP_MAX_ENV_CHILDREN` = 4 per server.
- Sessions in one process share those children. Each tool call carries the
  caller's environment (`McpReq.CallTool`).
- Calls overlap: each request runs in its own task over its process's
  connection (`McpConn`); one reader task per process hands each answer to
  its call by JSON-RPC id, and expires a call past its time (60 s for
  `tools/call`, 20 s otherwise). A slow call holds up no other, from any
  session or, through the daemon's broker, any terminal. Before 2026-12-17
  `run_mcp_stdio_actor` ran one call at a time.
- A child that dies (pipe EOF or crash) is started again once, by the
  call that found it so, which is then sent again (`McpReq.RetryCall`).
- Many tools from one server (more than `MCP_AUTO_DEFER_THRESHOLD` = 12, or
  `defer_tools: true`) are hidden behind `ToolSearch`.

An HTTP server is a connection with its own `Mcp-Session-Id`, no child.

## Managing them

`/mcp` lists servers and enables, disables, restarts, adds or removes one in
a running process (`McpManager`). The change applies to that process only;
for a server terminals use through the daemon, a restart in the daemon
reaches them all at their next call.

## The hub's catalog

Since 2026-12-17 the hub can say which servers every computer's daemon runs,
and their versions (`mcp_catalog.xo`, design
[../designs/mcp-catalog.md](../designs/mcp-catalog.md)):

```sh
hxo mcp catalog add xo --version 0.64.1 -- xo mcp     # every computer runs it
hxo mcp catalog add pg --computers build-box -- pg-mcp
hxo mcp catalog                                        # list
hxo mcp catalog status                                 # what this computer runs from it
hxo mcp rollback xo                                    # the version before, here only
```

- The daemon applies it (servers with `scope: catalog`); a server in the
  computer's own config wins over a catalog one of the same name.
- A changed server is swapped in after 15 s with no call to it.
- `mcp_update` (Settings, Tools): `auto` (default), `notify` (log only,
  `hxo mcp catalog apply` applies), `off`.
- Downloads go to `~/.hxo/mcp/NAME/VERSION/`, checked against the
  catalog's SHA-256; the computer keeps the current and previous versions.
- Terminals with `mcp_servers: daemon` mount the catalog's servers too.

The hub's Web UI edits it too (Settings, MCP servers), and shows what each
connected computer runs.

## Not implemented

- The MCP features that tie a connection to one client: roots, sampling,
  elicitation, and `notifications/tools/list_changed`. Only
  `notifications/initialized` is sent. (A terminal using the daemon's copy
  learns of changed tools from a digest on each answer instead.)

Proposal to change this: [../designs/mcp-daemon-broker.md](../designs/mcp-daemon-broker.md).
