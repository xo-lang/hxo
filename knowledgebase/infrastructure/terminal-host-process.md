# The terminal host process

Last verified: 2026-12-24 (terminal_host.xo, scripts/term_host_test.js, a
launchd job on macOS, a systemd user service on Debian 13, Windows 11 amd64)

`hxo term-host ~/.hxo` runs beside the daemon while a terminal opened in the
Web UI has a running shell. Why: [web-ui-terminal.md](../designs/web-ui-terminal.md).

| | |
| --- | --- |
| Started by | the daemon, with the first terminal; never by hand |
| Runs on | macOS, Linux and Windows; `HXO_TERM_HOST=off` turns it off |
| Files | `~/.hxo/term-host.json` (address, token, pid; mode 600), `~/.hxo/term-host.lock`; it logs to `~/.hxo/daemon.log`. Windows: the log is `~/.hxo/term-host.log`, and it runs from a copy of the binary, `~/.hxo/term-host/hxo-HASH.exe` (old copies go when the next host starts) |
| Listens | a loopback port, for whoever has the token |
| Ends | a minute after its last shell; with `hxo daemon uninstall`; on SIGTERM, with its shells |
| After an update | keeps the old build until its last shell ends |

It is meant to be there after `hxo daemon stop`. To end it and its shells:
`kill` the pid in `term-host.json`.

## Its tests

| Test | Runs |
| --- | --- |
| `scripts/term_host_test.js` | macOS and Linux; part of `scripts/check.sh` |
| `scripts/term_host_systemd_test.sh hxo-linux` | by hand, with Docker: the daemon as a systemd user service in a container |
| `scripts/term_host_windows_test.sh hxo.exe` | in Git Bash on Windows, by hand, and by `scripts/release.sh` when `~/.hxo/release-windows-test` exists (its header says what that is) |

The last two are not in `check.sh`: they need Docker or a Windows machine. Run
them after a change to how the host or the daemon starts. `UPDATE=1` has the
Windows one update from the published release with a terminal open (its header
says how to build the older binary that takes).
