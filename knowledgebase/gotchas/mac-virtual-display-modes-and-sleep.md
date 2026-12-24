# A Mac's virtual display has the wrong size, or stays behind

Observed 2026-12-24, macOS with Darwin 27.2, `CGVirtualDisplay` mirrored by the
real display (`helpers/screen/main.swift`, `Display`).

**Everything is half as big.** With `hiDPI` a display of 1728x1084 points also has
a mode of 3456x2168 points, and macOS takes either, also with a different answer
from one day's run to the next. Fix: after the mirroring, look at the mode, and
set the one with two pixels to a point.

**Another size does nothing.** After `applySettings` with a new mode, that mode is
not in the display's list, however long one waits, and setting it fails. Fix: set
the mirroring again; then macOS takes the new size, and the mode can be set. So:
apply, mirror, then the mode if it is wrong.

**It stays after its process.** On a sleeping screen macOS changes no displays. A
virtual display whose process ends then stays in the list until the screen wakes,
and a new one cannot be set up. Fix: wake the screen first and keep it awake
(`keepAwake`), then wait until only one display is listed.
