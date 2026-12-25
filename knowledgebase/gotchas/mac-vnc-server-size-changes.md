# macOS's VNC server when the display changes

Observed 2026-12-24, macOS 27.2, Screen Sharing (`screensharingd`), VNC client hxo.

**Typing on the lock screen shows nothing.** Symptom: with a virtual display as the
main one (Fit display) and the Mac locked, the password field stays empty. The keys
arrive: what was typed shows as soon as the display is changed back. Cause: the
server sends no changes of the lock screen on that display. It looks as if the keys
were lost, and was taken for that twice. Fix: ask for whole pictures over and
over while it is locked (`poll_locked` in `desktop_shrink.xo`): those are fresh.

**The old picture in a corner, with new pieces beside it.** Symptom: after a change
of the display the page has the new size, the old picture at the top left, and only
what changes at its new place. Cause: the server tells the new size (encoding -223)
without a picture, and an incremental request after it brings only changes. A request
for all of it made while the displays change is dropped: its log says "Did not finish
screen change after N ticks" and "display bad - ignore". Fix: ask for a whole picture
after each new size, and again until all of its pixels are there (`lacks` in
`desktop_shrink.xo`).

**Tests.** A stand-in server answers whatever it is asked, so neither shows with one.
The server's own log tells what it did:

    log show --last 5m --predicate 'process == "screensharingd" OR process == "ScreensharingAgent"'
