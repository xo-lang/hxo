# A relaunch left a second daemon whose waker kept taking mail

Observed: 2026-12-19

**Symptom.** Three `hxo daemon` processes ran at once. One (started by an
update relaunch, `sh -c "sleep 2; nohup hxo daemon"`) had no listening
socket and no `daemon.json` naming it, ignored `kill` (TERM), and its
sampled stack sat in `run_daemon_inbox_waker`: it read the shared
mailboxes and could start turns no terminal or Web UI could see.

**Cause.** Nothing kept a second daemon from starting: when the usual port
was taken, `cmd_daemon` listened on any port and overwrote `daemon.json`, so
the first daemon lost its name but kept every worker, its waker included.
Why that one also lost its socket and did not exit on TERM is not known yet.

**Fix.** `hxo daemon` holds `<bus>/daemon.lock` for its lifetime
(`acquire_daemon_lock`, daemon.xo; it waits 20 s for an exiting daemon, so an
update restart still works) and a second daemon exits with a message. A
daemon's waker stops when `daemon.json` names another pid
(`daemon_info_names_pid`). Still open: reproduce the TERM hang (two daemons on
a scratch `--state-dir`, TERM the stale one, `sample` it).
