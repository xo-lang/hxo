# An emulated phone draws the terminal three times too big

Observed: 2026-12-23

**Symptom.** In Chromium's device emulation (Playwright's `devices`, the
DevTools device bar) with a scale of 3, the Web UI's terminal showed letters
three times their size, or nothing, while its text and sizes were right.

**Cause.** The WebGL add-on sizes its canvas from `devicePixelContentBoxSize`.
Emulation changes `devicePixelRatio` but not that box, so the canvas had 368
pixels where 1104 were drawn. A real screen agrees with itself.

**Fix.** None in the page. To look at the drawing, use
`--force-device-scale-factor=3` with no emulated scale, or WebKit; emulation is
fine for touch and layout.
