# The terminal host process

Last verified: 2026-12-23 (terminal_host.xo, scripts/term_host_test.js, a
launchd job on macOS)

`hxo term-host ~/.hxo` runs beside the daemon while a terminal opened in the
Web UI has a running shell. Why: [web-ui-terminal.md](../designs/web-ui-terminal.md).

| | |
| --- | --- |
| Started by | the daemon, with the first terminal; never by hand |
| Runs on | macOS and Linux (`HXO_TERM_HOST=on` on Windows, not tried; `off` anywhere) |
| Files | `~/.hxo/term-host.json` (address, token, pid; mode 600), `~/.hxo/term-host.lock`; it logs to `~/.hxo/daemon.log` |
| Listens | a loopback port, for whoever has the token |
| Ends | a minute after its last shell; with `hxo daemon uninstall`; on SIGTERM, with its shells |
| After an update | keeps the old build until its last shell ends |

It is meant to be there after `hxo daemon stop`. To end it and its shells:
`kill` the pid in `term-host.json`.
