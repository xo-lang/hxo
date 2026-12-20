# Wake grace for sessions a terminal left, and resume of a busy session

Status: Built

**Problem** (2026-12-19). After the wake fix (canceled and failed sessions
wake on mail), a user stopped and restarted the daemon, then ran
`hxo --resume tidy-leopard-76`. The new daemon had already found xw's mail
for that session, whose terminal was gone, and run a turn; the resume
failed with "a turn of it is running on the Remote Control hub", which named
the local daemon wrongly.

**Built.**

- Host files carry `"kind"` ("daemon" for `hxo daemon` and the hub, else
  "terminal"). `session_wake_waits` (session.xo) keeps every wake path (the
  inbox waker and the bus send) off a session while its host heartbeats, and
  for `wake_grace_seconds` more when that host was a terminal. Default 60 s;
  global config key `wake_grace_seconds` or `/config` (Tools); 0 wakes at
  once. A daemon-hosted session, or a host file written before kinds, gets no
  grace.
- `hxo --resume` of a session whose turn runs in the daemon or hub opens it
  attached there (`run_attached_tui`) instead of refusing; the message for a
  non-terminal run names "the hxo daemon" for a loopback address
  (`server_where`, tunnel.xo).

**Turned down.**
- Daemon never wakes terminal sessions: xw agents left by their terminal
  would sleep until someone opens them, the gap the wake fix closed.
- A startup pause in the waker only: covers a daemon restart, not a
  terminal closed for a moment.
