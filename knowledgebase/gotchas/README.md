# Gotchas

Surprises that cost more than one attempt. Each file: the symptom, the
cause, the fix, and `Observed: YYYY-MM-DD` (it happened) or `Anticipated`
(it will, if nobody acts).

- [bus-wake-skips-canceled-sessions.md](bus-wake-skips-canceled-sessions.md): mail never woke a session whose last turn was canceled or failed (only `idle` was woken); `session_wakeable` now covers both.
- [daemon-relaunch-left-a-second-waker.md](daemon-relaunch-left-a-second-waker.md): an update relaunch left a second daemon with no socket whose waker kept taking mail; the daemon now holds a lock and its waker stops when daemon.json names another pid.
- [chatgpt-authorize-rejects-curl.md](chatgpt-authorize-rejects-curl.md): auth.openai.com answers 400 `invalid_authorize_request` to any authorize request from curl, Codex's own too; test sign-in parameters in a browser.
- [compaction-keeps-newest-oversized-tool-result.md](compaction-keeps-newest-oversized-tool-result.md): one 4.9 MB MCP result sat in the messages compaction never trims, so every request went over 1M tokens; tool results are now capped and saved to a file.
- [daemon-slow-to-answer-taken-for-gone.md](daemon-slow-to-answer-taken-for-gone.md): on a busy computer a live daemon's `daemon.json` was deleted because `/health` took over 500 ms; the file now goes only when nothing listens.
- [gemini-parallel-tool-calls-merged.md](gemini-parallel-tool-calls-merged.md): Gemini streams each parallel tool call whole with no index (or index 0), so the parser joined them into one call named `ReadBashBashBash`; a new call id now opens a new slot.
- [lsp-test-stale-diagnostics-flake.md](lsp-test-stale-diagnostics-flake.md): post-edit diagnostics showed the previous edit's error (an older check still in flight); fixed by waiting for a hover answer after the change.
- [mcp-catalog-command-not-on-daemon-path.md](mcp-catalog-command-not-on-daemon-path.md): a catalog server's command is found on the daemon's `PATH`, which a daemon not started from a login shell may lack; failed servers are retried every 60 s.
- [mcp-connected-terminals-run-their-own-servers.md](mcp-connected-terminals-run-their-own-servers.md): `connection: connected` publishes a terminal's sessions to the daemon but the terminal still runs them, with its own MCP servers.
- [str-slice-inside-a-character.md](str-slice-inside-a-character.md): `s[0..n]` inside a character faults and ends the process; cut with `clip_utf8`.
- [std-fs-helpers-in-real-tests.md](std-fs-helpers-in-real-tests.md): before xo 0.65.3, `write_atomic` and `path.eval_symlinks` fail under `xo test --real`; run the tests with 0.65.3 or newer.
- [terminal-emulated-phone-draws-too-big.md](terminal-emulated-phone-draws-too-big.md): Chromium's emulated 3x screen makes the terminal's text huge or blank; a true scale factor or WebKit shows what a phone does.
- [mac-virtual-display-modes-and-sleep.md](mac-virtual-display-modes-and-sleep.md): a virtual display takes a new size only when mirrored again, may pick the mode where all is half as big, stays behind on a sleeping screen, and a capture stands still when it changes under it.
- [mac-vnc-server-size-changes.md](mac-vnc-server-size-changes.md): macOS's VNC server tells no changes of a virtual display's lock screen (typing seems lost), and sends no whole picture after a new size.
- [web-desktop-black-after-a-reload.md](web-desktop-black-after-a-reload.md): a page that vanished held the display for a minute.
- [web-desktop-keys-doubled.md](web-desktop-keys-doubled.md): a held picture shown inside the send of a key sent the key twice; and a stall between down and up made the Mac repeat it.
- [macos-virtual-display-120-hz.md](macos-virtual-display-120-hz.md): macOS lists 120 Hz but Chrome draws at 60 there, and the encoder gives nothing when told 120 at full size.
- [web-desktop-stalls-from-airdrop-radio.md](web-desktop-stalls-from-airdrop-radio.md): a viewing Mac's Handoff and AirDrop interrupt its Wi-Fi; no change to the connection helps, turning Handoff off does.
- [web-desktop-video-check-fails-on-a-mac.md](web-desktop-video-check-fails-on-a-mac.md): noVNC's 32x34 H.264 test picture is too small for a Mac's decoder, so Chrome silently got JPEG; the page now asks about a real size itself.
- [web-desktop-video-stays-grainy.md](web-desktop-video-stays-grainy.md): after a big change the encoder's budget is spent; small frames do not mean a sharp picture
- [web-headless-browser-timers-late.md](web-headless-browser-timers-late.md): macOS holds back a test browser's timers; run it as an Interactive launchd job.
- [mac-login-agent-runs-late.md](mac-login-agent-runs-late.md): an agent without `ProcessType` gets a low priority and late timers.
