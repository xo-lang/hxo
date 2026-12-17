# Post-edit LSP diagnostics showed the previous edit's error

Observed: 2026-12-17. Fixed the same day (plugins_lsp.xo,
`send_lsp_barrier` and `wait_for_lsp_barrier`).

**Symptom.** `lsp plugin real xo lsp: symbols, hover, and post-edit
auto-diagnostics` (hxo_test.xo) failed now and then at the check after the
corrected edit:

```
expect(ambient.get_str(at_good, "output")) == "Edited main.xo"
left:  "Edited main.xo\n\n[LSP diagnostics: main.xo]\n  error [XO0401] main.xo:2:3: expected `Int`, found `Str`"
```

The error was the one from the *previous*, deliberately broken edit. It
failed 2 of 4 runs on unchanged main (e3382cf). The same thing can show an
agent a fixed file as still broken after a real edit.

**Cause (measured).** After an edit Hxo waited at most 1.8 s for
diagnostics, then returned whatever it held for the file. `xo lsp` (xo
0.63.2, the `~/xo/bin/xo` the test finds) took 1.2 to 1.7 s to publish a
one-file module's check on this Mac, and some checks ran past 1.8 s. When
one did, Hxo returned the diagnostics it already had, the previous text's.
The overrunning check's publish then arrived during the *next* edit's wait
and was taken as that edit's result. Traced 2026-12-17 by teeing the
server's traffic and timing each message in the wait.

A first fix that only waited for a request answer (below) without changing
the budget moved the failure (the broken edit then showed no error, its
check having overrun) and still failed 10 of 20 runs. The budget was the
cause; the barrier makes waiting longer safe.

**Fix.**

- After sending a change, Hxo sends a hover for the file
  (`send_lsp_barrier`) and waits for its answer, up to `LSP_CHECK_BUDGET`
  (6 s). `xo lsp` publishes a check's diagnostics before it answers the
  requests that waited for that check (`merge`, then `pump`, in xo
  compiler/cli/servers/lsp.xo), so the last diagnostics before the answer
  are the new text's, and a late publish from an older check is overwritten.
- No answer in time: the result says the diagnostics are not ready, never
  the older text's (`lsp_not_ready_note`).
- A publish that names an older document `version` is dropped (servers that
  send it; `xo lsp` does not).
- A server with no hover keeps the old wait.

Tests (hxo_test.xo), each failing without the fix, driving a fake server
(a bash script) instead of timing luck:

- `post-edit LSP diagnostics are the edited text's, not an older text's still in flight`
- `post-edit LSP diagnostics of a check that overruns are reported not ready, never an older text's`

**If it comes back.** A server that answers hover without waiting for its
check gets no protection from the barrier; `version` on its
`publishDiagnostics` would. Adding `version` to `xo lsp`'s publishes would
make the version check cover it too.
