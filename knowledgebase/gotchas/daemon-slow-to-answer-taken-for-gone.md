# A daemon slow to answer was taken for gone

Observed: 2026-12-24. Fixed the same day (daemon.xo, `discover_live_daemon`;
main.xo, `stop_user_daemon`).

**Symptom.** On a busy computer `embedded web config flags, daemon.json
discovery ...` (hxo_test.xo) failed now and then at `found.is_some()`. Outside
the tests the same thing removes a running daemon's `~/.hxo/daemon.json`, and
every later `hxo` then finds no daemon until it restarts.

**Cause.** The lookup gave `/health` 500 ms and took any failure for a daemon
that is gone, so it deleted the file as stale. `hxo daemon stop` likewise said
"stopped" for a daemon that was only slow.

**Fix.** With no answer, it is asked whether anything listens there
(`something_listens`: the system accepts a connection even when the program is
too busy). Nothing listens: gone, and the file goes. Something does: 3 s more
for an answer, and the file stays either way. An answer that is not a healthy
hxo's still removes the file.

Test: `a slow daemon is found and keeps its daemon.json; a gone one loses it`.

**In tests.** Wait for the thing itself with a generous limit, never for a
fixed time: at a load of 50 a 0.7 s wait for a command's first output was too
short.

A test whose `uses` names no `net` effect gets an in-memory network, where
client timeouts do not fire: a test about slowness has to declare `net`.
