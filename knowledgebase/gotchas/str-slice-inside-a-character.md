# Slicing a Str inside a character ends the process

Observed: 2026-12-21

**Symptom.** hxo exits (code 70) on some non-English text: a long title, a
device name, a web page.

**Cause.** `s[0..n]` counts bytes and faults when n is inside a character. A
fault in a spawned task ends the whole process. `to_lower` can also change a
text's length, so an offset found in the lowered copy is wrong in the original.

**Fix.** Cut with `clip_utf8(s, max)`, and search without case in
`ascii_lower(s)`, which keeps every offset (types.xo).
