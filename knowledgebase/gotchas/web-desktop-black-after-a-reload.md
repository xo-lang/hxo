# The remote desktop is black after a reload, on a locked Mac

Observed on 2026-12-24 (macOS 27), through a hub.

**Symptom.** After the page was reloaded and signed in again, the picture was black for
about a minute. The page said "Connected", and nothing was in the logs.

**Cause.** The page before had gone without closing its connection, and hxo gives such a
one up after 60 s (`TERM_SILENCE`). Until then its helper held the Mac's virtual display
(Fit display). The new page's helper wants to find one screen only, waited 3 s and ended,
and for a locked Mac on another's virtual display the VNC server gave black pictures.
`pmset -g log | grep hxo-screen` shows when each helper began and ended.

Why the page's connection stayed is not known: reloads and closed tabs ended a session
within 0.3 s in tests, with one connection and with two.

**Fix.** The page that asked last has the display: its helper ends the one before
(`take_display` in desktop_video.xo). The earlier page, if it is still there, is told
"failed" and turns Fit display off. This holds among the pages of one hub connection, and
among those of the computer's own daemon, not between the two.
