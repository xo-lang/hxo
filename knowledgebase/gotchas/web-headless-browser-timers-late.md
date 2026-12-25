# A page's timers fire 140 ms late in a test browser

Observed on 2026-12-24 (macOS 27, headless Chromium).

**Symptom.** A change that paces video with `setTimeout` made it worse in the browser and
better in a simulation. In an empty page a 20 ms timer fired 140 ms late.

**Cause.** macOS lets the timers of background programs come late to save power, and a
browser started from a terminal's child without a window is one. `taskpolicy -l 0 -t 0`
did not help.

**Fix.** Run the test as a launchd job with `ProcessType` `Interactive`: 7 ms late.
The same cause as in [mac-login-agent-runs-late.md](mac-login-agent-runs-late.md).

A film for such a test needs an SPS that says there is no reordering
(`libx264 -tune zerolatency`): with VideoToolbox's from ffmpeg the decoder kept the first
picture, noVNC waited for it, and nothing was drawn, without an error.
