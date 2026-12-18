# Running the tests on Linux in Docker

Last verified: 2026-12-17 (xo 0.64.1, linux/arm64, Docker on a Mac, in a Debian trixie slim image).

`scripts/check.sh` runs unchanged in a Linux container, given a Linux xo
and the module cache:

```sh
# A Linux xo, from the xo release this repository builds with (check its SHA256SUMS).
gh release download v0.64.1 -R xo-lang/xo -p 'xo-v0.64.1-linux-arm64.tar.gz' -p SHA256SUMS
grep linux-arm64 SHA256SUMS | shasum -a 256 -c - && tar xzf xo-v0.64.1-linux-arm64.tar.gz

docker run --rm --platform linux/arm64 \
  -v "$PWD/hxo":/src:ro \
  -v "$PWD/xo-v0.64.1-linux-arm64":/xo:ro \
  -v "$HOME/Library/Caches/xo/mod":/mod:ro \
  debian:trixie-slim sh -c '
    apt-get update -qq && apt-get install -y -qq git python3 >/dev/null &&
    mkdir -p /root/.cache/xo/mod && cp -r /mod/. /root/.cache/xo/mod/ &&
    cp -r /src /work && cd /work && rm -rf bin &&
    PATH=/xo/bin:$PATH XO_BIN=/xo/bin/xo ./scripts/check.sh'
```

- The container needs no git if the module cache comes with it. Copy the
  whole `mod` folder: copying only `mod/github.com/xo-lang/ambient@VERSION`
  fails with `XO1302: cannot fetch github.com/xo-lang/ambient ... git:
  executable file not found`, and type errors that follow from it.
- The source is copied into the container (`/work`), so the build's `bin/`
  and the tests' files stay out of the worktree.
- The tests need `git` (worktrees, Glob, file lookups, Bash diffs),
  `python3` (the Bash spill test) and `xo` on `PATH` (the live `xo mcp` and
  `xo lsp` tests), besides `/bin/sh` and `sed`. Without them 12 tests fail
  for that reason alone (2026-12-17: 291 passed, 12 failed; with them, all
  303 passed).
