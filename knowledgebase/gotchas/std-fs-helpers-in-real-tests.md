# Some std file helpers use the fake file system under `xo test --real`

Observed: 2026-12-21 (xo 0.63.2 and 0.65.2, darwin/arm64)

**Symptom.** In a test, `write_atomic` or `path.eval_symlinks` answers "no
such file or directory" for a folder the test just made. The same code works
under `xo run` and in a built program.

**Cause.** Not traced in the compiler. The test's own calls reach the real
files; calls std makes inside these helpers do not.

**Trap.** `write_atomic` passes when the folder is left over from an earlier
run, so try it with a folder that does not exist yet.

**Fix.** `write_state_file` (types.xo) does the steps itself.
