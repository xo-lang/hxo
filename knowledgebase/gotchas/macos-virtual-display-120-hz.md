# A virtual display of 120 Hz still draws at 60

Observed: 2026-12-26, macOS 27.2, Mac Studio, `CGVirtualDisplay` mirrored by a screen of 120 Hz.

**Symptom.** macOS takes a mode with `refreshRate: 120` and lists it as "@ 120.00Hz", but a
page in Chrome there gets 60 animation frames a second. With the helper's rates set to 120
too, not one picture comes out of it, and no error.

**Cause.** The first: not known; others report a limit of 60 for mirrored virtual displays. The
second is the encoder: with low latency rate control and
`kVTCompressionPropertyKey_ExpectedFrameRate` 120 it gives nothing at 3388x1428, but does at
1692x714. A capture at 120 with the encoder told 60 works.

**Fix.** The virtual display stays at 60, and the page evens out films (`Film` in
`web/desktop.js`).
