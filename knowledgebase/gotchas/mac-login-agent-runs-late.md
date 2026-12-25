# A program started at login on a Mac runs late

Observed on 2026-12-24 (macOS 27).

**Symptom.** The remote desktop stood still for 100 to 300 ms at a time, and the panel
said it was the Mac. `ps -o pri` gave 20 for the daemon and all it starts, and 31 to 47
for programs with windows. Other programs used about 14 of the 30 cores.

**Cause.** launchd runs an agent whose plist has no `ProcessType` as `Standard`: a lower
priority, and timers that macOS lets come late to save power. The same small program,
run both ways at once for 30 s, asked to wake every 5 ms:

| `ProcessType` | priority | woken late, median | worst |
|---|---|---|---|
| none | 20 | 15.7 ms | 26.1 ms |
| `Interactive` | 31 | 1.3 ms | 1.8 ms |

**Fix.** `ProcessType` is `Interactive` in `launchd_plist` (launchd.xo). An agent
installed before keeps its old plist until `hxo daemon install` is run again.

Whether this ends the stalls is not shown by the table: compare the panel's numbers.
