# MCP catalog: the hub decides which MCP servers run, and their versions

Status: Proposed (2026-12-17). Part 2 of
[mcp-daemon-broker.md](mcp-daemon-broker.md); part 1 (the broker) is built.

## Context

With the broker, each computer runs one copy of each stdio MCP server, in
its daemon, and terminals and other harnesses use it
([../infrastructure/mcp-servers-how-they-run.md](../infrastructure/mcp-servers-how-they-run.md)).
Which servers run is still each computer's own config, and the command is
whatever is on `PATH`. Hxo's own updates already flow from the hub: a
signed manifest per release, the hub updating first and telling computers
when to follow (`update_go` on the tunnel), the old binary kept for
rollback (update.xo, tunnel.xo).

## Decision (proposed)

### 1. The catalog

The hub keeps one file, `~/.hxo/mcp-catalog.json` on its volume:

```json
{
  "revision": 12,
  "servers": [
    {"name": "xo", "version": "0.64.1",
     "command": "xo", "args": ["mcp"],
     "download": {
       "darwin-arm64": {"url": "https://.../xo-0.64.1-darwin-arm64.tar.gz", "sha256": "...", "path": "bin/xo"},
       "linux-amd64": {"url": "...", "sha256": "...", "path": "bin/xo"}
     }},
    {"name": "github", "url": "https://api.githubcopilot.com/mcp/",
     "headers": {"Authorization": "Bearer ${GITHUB_TOKEN}"}},
    {"name": "postgres", "command": "pg-mcp", "computers": ["build-box"]}
  ]
}
```

- An entry runs a command (found on `PATH`, or the file `download` gives
  for the computer's platform), or is an HTTP server.
- Secrets never go in the catalog: `${VAR}` expands on each computer from
  its own environment, as in `.mcp.json` today.
- `computers` limits an entry to named computers (device.xo names); none
  means every computer.
- `revision` goes up with every change.

### 2. Delivery

- The hub sends the catalog in its tunnel hello and again, as an
  `mcp_catalog` event, when it changes (as `update_go` is sent).
- The daemon keeps the last one it got in `~/.hxo/mcp-catalog.json`, so a
  computer away from its hub keeps running the same servers.
- Trust: the catalog comes over the computer's authenticated connection to
  its hub; downloads are checked against the catalog's SHA-256. The hub can
  already run tools on every connected computer (it forwards sessions), so
  this adds no new trust. (Alternative in question 1 below.)

### 3. Applying it

- The daemon turns catalog entries into `McpSpec`s (`scope: "catalog"`) and
  adds, changes or removes them in its `McpManager` (`add_live`,
  `remove_live`, `restart`).
- A catalog server is shared like any other (`GET /mcp` marks it
  `"source": "catalog"`), and a terminal with `mcp_servers: daemon` mounts
  every catalog server the daemon shares, even one it has no config for.
  (Today a terminal uses the daemon's copy only of a server it configures
  itself.)

### 4. Versions and installs

- A `download` entry installs into `~/.hxo/mcp/<name>/<version>/`, checked
  against its SHA-256, keeping the previous version for
  `hxo mcp rollback NAME`.
- A new version is swapped in once no call to that server has run for
  15 s (as `UPDATE_IDLE_SECS`). Terminals see it through the broker: the
  tools digest makes them reload when the tools change.
- A setting `mcp_update: auto | notify | off` per computer, like `update`.
- The hub runs a new catalog first (when it runs the server itself), as
  it updates Hxo first.

## Build order

1. Catalog file and delivery, with command and URL entries (no downloads);
   the daemon applies them; `hxo mcp catalog` on the hub to list, add and
   remove entries.
2. Terminals mount catalog servers they do not configure.
3. Downloads, versions, the idle swap, rollback, `mcp_update`.
4. The hub's Web UI page for the catalog.

## Open questions (for the maintainers)

1. **Trust**: the hub connection plus SHA-256 (proposed), or a separate
   catalog signing key the owner holds, so a compromised hub cannot change
   which servers run?
2. **Name clash**: a computer's own config and the catalog both name a
   server. Proposed: the computer's own config wins and the daemon logs it.
3. **Editing**: the CLI on the hub (`hxo mcp catalog add`) first, the Web UI
   later (proposed), or the Web UI from the start?
4. **Default `mcp_update`**: `auto` (as `update`) or `notify`?

## Consequences

- One place decides the servers every agent on every computer gets.
- An upgrade is one catalog change, rolled out the way Hxo itself is.
- Computers need the commands a non-download entry names; until downloads
  exist, the catalog only says what runs, not how to install it.

## Alternatives

| Alternative | Why not |
| --- | --- |
| Each computer's config only (today) | No one place; every computer drifts |
| Push config files to computers over SSH | Outside Hxo's connection and trust; no rollback |
| A package manager per platform (Homebrew, apt) | Per-platform work, and no way to know which version runs where |
