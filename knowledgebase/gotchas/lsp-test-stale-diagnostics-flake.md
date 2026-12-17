# The real `xo lsp` test fails now and then with the previous edit's error

Observed: 2026-12-17

**Symptom.** `lsp plugin real xo lsp: symbols, hover, and post-edit
auto-diagnostics` (hxo_test.xo) fails at the check after the corrected edit:

```
expect(ambient.get_str(at_good, "output")) == "Edited main.xo"
left:  "Edited main.xo\n\n[LSP diagnostics: main.xo]\n  error [XO0401] main.xo:2:3: expected `Int`, found `Str`"
```

The error shown is the one from the *previous*, deliberately broken edit.
With xo 0.64.1 it failed 2 of 4 runs on unchanged main (e3382cf) and 2 of 5
on a docs-only branch, so it is not caused by the change under test.

**Cause (unverified).** Diagnostics are published by the language server
asynchronously. The likely race: the server's diagnostics for the broken
edit arrive after the corrected edit is sent, and the plugin attaches the
latest published set without checking it belongs to the document version
just written.

**Fix.** Until the plugin matches diagnostics to the document version, rerun
the test alone before blaming a change:
`xo test --real --run="lsp plugin real xo lsp" .`. A fix would wait for
diagnostics whose version matches the edit (LSP `publishDiagnostics` carries
`version` when the server sends it), and the test would then run many times
in a loop to show the race is gone.
