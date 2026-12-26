# Letters typed in the remote desktop come twice

Observed on 2026-12-25, through a hub. Two causes, both fixed in `web/desktop.js`.

**Symptom.** Now and then a letter was there twice, often the first one after a pause.

**Cause 1: a key sent inside another send.** "Even video" holds pictures back, and a key
shows them at once. That ran inside the sending of the key: noVNC answered the picture with
a request for the next one, and its buffer still had the key, which so went out twice (7 of
36 first keys in a test). `Pace.used` now shows them in a microtask, after the send.
Nothing may call noVNC from inside a socket's `send`.

**Cause 2: a stall between down and up.** They were two messages. When only the second was
late the Mac saw a key held for more than 225 ms and repeated it (3 to 9 of 208 keys on one
connection with 1% loss). `tapKeys` sends both in one message.

**How it was found.** By counting at each step: the browser's event, `WebSocket.send`, and
what a stand-in VNC server got.
