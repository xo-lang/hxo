# A catalog server's command is not on the daemon's PATH

Observed: 2026-12-17

## Symptom

The daemon log says `[mcp] the catalog's 'xo' 0.64.1 cannot start: ...
spawn mcp 'xo': xo: executable file not found`, while `xo` runs fine in
your terminal.

## Cause

The daemon finds a catalog server's command on its own `PATH`: the
environment of whatever started it. `hxo daemon start` from a terminal
copies that terminal's `PATH`; started from a tool, a script or a service
manager, `PATH` can lack folders your shell profile adds (here `~/xo/bin`).

## Fix

- Restart the daemon from a login shell (`hxo daemon stop`, then
  `hxo daemon start` in a new terminal). The catalog tries a failed server
  again every 60 s, so a fixed `PATH` or a newly installed program needs
  nothing else.
- Or give the entry an absolute command, or a `download` so the daemon
  fetches the program itself.
- `hxo mcp catalog status` on that computer, and the hub's Settings, MCP
  servers page, show the error.
