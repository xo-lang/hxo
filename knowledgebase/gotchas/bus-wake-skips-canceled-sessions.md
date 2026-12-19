# A message never woke a session whose last turn was canceled or failed

Observed: 2026-12-19

**Symptom.** A peer (xw) sent a message to an hxo session that had died on
an error and been canceled. The message stayed unread in its mailbox and no
turn started, though the session sat idle at its prompt.

**Cause.** Both wake paths started a turn only for `status == "idle"`: the
in-process bus send (plugins_bus.xo) and the inbox waker that polls the
mailboxes (`run_daemon_inbox_waker`, main.xo). A turn that ends canceled or
with an error leaves the status `"canceled"` or `"error"` (kernel.xo, end of
the turn loop), and nothing resets it until a new turn runs.

**Fix.** `session_wakeable` (session.xo): idle, canceled and error sessions
are woken; running and waiting-for-approval ones are not. Both wake paths use
it. A session that fails every turn now fails once per message instead of
staying silent.
