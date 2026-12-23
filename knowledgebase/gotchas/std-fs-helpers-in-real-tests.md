# Some std file helpers use the fake file system under `xo test --real`

Observed: 2026-12-21 (xo 0.63.2 and 0.65.2, darwin/arm64). Fixed in xo
0.65.3 (checked 2026-12-23, darwin/arm64).

**Symptom.** In a test, `write_atomic` or `path.eval_symlinks` answers "no
such file or directory" for a folder the test just made. The same code works
under `xo run` and in a built program.

**Cause.** Xo's precompiled std for tests was built without `--real`, so
calls std makes inside these helpers went to the fake file system.

**Traps.** `write_atomic` passes when the folder is left over from an earlier
run. Both pass when Xo has no precompiled std yet and builds it from source.

**Fix.** Test with xo 0.65.3 or newer.

**Not workarounds.** `write_state_file` (types.xo) and
`resolve_symlinks_direct` (plugins_tools.xo) stay: `write_atomic` makes a new
file readable by others and replaces a symbolic link with a file, and
`eval_symlinks` fails for a file that does not exist yet.
