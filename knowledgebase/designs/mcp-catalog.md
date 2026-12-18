# MCP catalog: the hub decides which MCP servers run, and their versions

Status: Built (2026-12-17). Part 2 of
[mcp-daemon-broker.md](mcp-daemon-broker.md). Code: `mcp_catalog.xo`;
tests: `mcp_catalog_test.xo`.

## Context

With the broker, each computer runs one copy of each stdio MCP server, in
its daemon, and terminals and other harnesses use it
([../infrastructure/mcp-servers-how-they-run.md](../infrastructure/mcp-servers-how-they-run.md)).
Which servers run was still each computer's own config, and the command
was whatever is on `PATH`. Hxo's own updates already flow from the hub: a
signed manifest per release, the hub updating first and telling computers
when to follow (`update_go` on the tunnel), the old binary kept for
rollback (update.xo, tunnel.xo).

## Decision

### 1. The catalog

The hub keeps one file, `~/.hxo/mcp-catalog.json` on its volume. A server
entry is a `.mcp.json` entry with three more keys:

```json
{
  "revision": 12,
  "mcpServers": {
    "xo": {"version": "0.64.1",
           "download": {
             "darwin-arm64": {"url": "https://.../xo-0.64.1-darwin-arm64.tar.gz", "sha256": "...", "path": "xo-0.64.1-darwin-arm64/bin/xo"},
             "linux-amd64": {"url": "...", "sha256": "...", "path": "..."}
           },
           "args": ["mcp"]},
    "github": {"url": "https://api.githubcopilot.com/mcp/",
               "headers": {"Authorization": "Bearer ${GITHUB_TOKEN}"}},
    "postgres": {"command": "pg-mcp", "computers": ["build-box"]}
  }
}
```

- An entry runs a command (found on the daemon's `PATH`), the program its `download`
  names for the computer's platform (`update_platform()`, as Hxo's own
  releases name them), or is an HTTP server.
- A server that fails to start (its command not installed yet, or not on
  the daemon's `PATH`) leaves no entry behind and is tried again every
  60 s (`MCP_RETRY_MS`), so installing the program is enough.
- Secrets never go in the catalog: `${VAR}` is filled in on each computer
  from its own environment, as in `.mcp.json`.
- `computers` limits an entry to the named computers (the name
  `hxo daemon` uses, `computer_name`); none means every computer.
- `revision` goes up by one with every change. An edit names the revision
  it read, and the hub refuses it (409) when the catalog changed since.

### 2. Delivery

- The hub sends the catalog in its tunnel hello (`mcp_catalog`) and again,
  as an `mcp_catalog` event, to every connected computer when it changes.
  A hub with no saved catalog sends an empty one, so computers stop what an
  earlier catalog started. An older hub sends nothing, and computers keep
  what they have.
- The daemon keeps the last one it got in
  `~/.hxo/mcp-catalog-received.json` and applies it when it starts, so a
  computer away from its hub runs the same servers.
- Trust (decision 1, the owner's choice on 2026-12-17): the catalog comes
  over the computer's authenticated connection to its hub, and downloads
  are checked against the catalog's SHA-256. Any credential the hub lets
  in may edit it: the hub can already run tools on every connected
  computer, so this adds no new trust. No separate signing key.

### 3. Applying it

- The daemon's catalog loop (`run_mcp_catalog_loop`) turns entries into
  `McpSpec`s with `scope: "catalog"` and adds, swaps or removes them in its
  `McpManager` (`add_live`, `remove_live`).
- A name clash (decision 2): the computer's own config wins, and the
  daemon logs `[mcp] the catalog's 'NAME' is not used: this computer's own
  config has a server by that name`.
- A catalog server is shared like any other. `GET /mcp` marks it
  `"source": "catalog"` with its command, args and env (as written, `${VAR}`
  not filled in), and a terminal with `mcp_servers: daemon` mounts every
  catalog server its daemon runs, even one it has no config for
  (`broker_catalog_specs`). If the daemon goes away, the terminal starts its
  own copy from that, filling in `${VAR}` from its own environment.

### 4. Versions, swaps and rollback

- A `download` installs into `~/.hxo/mcp/NAME/VERSION/`, checked against
  its SHA-256 (a download that does not match installs nothing). A
  `.tar.gz`, `.tgz` or `.zip` is unpacked in memory (std/archive) and the
  file at `path` kept; any other download is the program itself.
  `~/.hxo/mcp/NAME/state.json` records the current and previous versions;
  older ones are deleted.
- A changed entry (a new version, other args, another command) is
  installed at once and swapped in once no call to that server has started
  or run for 15 s (`MCP_SWAP_IDLE_MS`, as `UPDATE_IDLE_SECS`). The manager
  counts calls per server (`McpManager.act`), from the daemon's own
  sessions and from the broker. Terminals see the new tools through the
  broker's tools digest.
- `hxo mcp rollback NAME` writes `~/.hxo/mcp/NAME/pin` (the previous
  version, and the catalog version it stands in for) and asks the daemon to
  apply: the computer runs the previous version until the catalog names
  another one, or `hxo mcp rollback NAME --clear`.
- `mcp_update: auto | notify | off` per computer (decision 4: `auto`, as
  `update`). `notify` logs what the catalog would add, change or remove
  and changes nothing until `hxo mcp catalog apply`; `off` ignores the
  catalog. The loop reads the saved setting each time, so a change from a
  terminal's `/config` applies at once.

### 5. Editing (decision 3: the CLI first, then the Web UI)

- `hxo mcp catalog [list]`, `add NAME [--version V] [--computers A,B]
  [--env K=V] [--header K=V] [--download PLATFORM=URL#SHA256[#PATH]] (--
  COMMAND ARGS... | --url URL)`, `remove NAME`. They edit the catalog of
  the hub this computer connects to, `--hub URL`, or, with no hub set, the
  server running on this computer (on the hub's own machine, the hub).
- Editing needs the hub's own access token: `--token`, else
  `HXO_HUB_TOKEN`, else a saved remote for that hub holding a token that
  is not a computer credential, else `~/.hxo/fly-hub-token` (what
  `scripts/deploy_fly.sh` keeps). A computer's own credential (`hxk_`,
  from `hxo daemon --hub`) only publishes its sessions, and the hub
  answers 401 to it, so it is never used.
- `hxo mcp catalog status` and `apply` ask this computer's daemon
  (`GET /mcp-catalog`, `POST /mcp-catalog/apply`).
- The hub serves `GET /mcp-catalog` and `PUT /mcp-catalog`, and
  `GET /mcp-catalog/computers`, which asks each connected computer's daemon
  (`GET /mcp-catalog` through its tunnel) what it runs.
- The Web UI's Settings page "MCP servers": on a hub, the catalog with Add,
  Edit, Remove and Edit JSON (for downloads and headers), and each
  connected computer's servers, versions and `mcp_update`; on a computer's
  daemon, the `mcp_update` setting, what it runs from the catalog, its
  recent notices and Apply.

## Tried on a real machine (2026-12-17)

A scratch hub and a daemon connected to it (each with its own home folder
and port), with the real `xo mcp` (xo 0.64.1): `hxo mcp catalog add` from
the computer reached the hub (revisions 1 to 4); the daemon started `xo`
and skipped an entry for another computer; `hxo mcp serve xo` listed its
seven tools; a new version swapped in 15 s after it was ready; `remove`
stopped it (no `xo mcp` left); after the hub stopped, a restarted daemon
with no hub started `xo` from the catalog it had kept.

## Not built yet

- The hub runs no catalog server itself (a hub runs no broker), so "the
  hub updates first" does not apply to catalog servers.

## Consequences

- One place decides the servers every agent on every computer gets.
- An upgrade is one catalog change, rolled out the way Hxo itself is.
- An entry without a download needs its command on each computer.
- A hub whose catalog file is lost sends an empty catalog, and its
  computers stop the catalog's servers (their own config is untouched).

## Alternatives

| Alternative | Why not |
| --- | --- |
| Each computer's config only (before this) | No one place; every computer drifts |
| A catalog signing key the owner holds | Turned down (decision 1): the hub can already run tools on every computer, so a key guards little and adds key handling |
| Push config files to computers over SSH | Outside Hxo's connection and trust; no rollback |
| A package manager per platform (Homebrew, apt) | Per-platform work, and no way to know which version runs where |
