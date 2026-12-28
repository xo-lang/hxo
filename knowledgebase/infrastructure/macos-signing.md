# The macOS builds' signature

Last verified: 2026-12-28 (macOS 27.2, by the system log and a test LaunchAgent)

`scripts/release.sh` and `scripts/install.sh` sign hxo for macOS with a
Developer ID Application certificate and the identifier `dev.xolang.hxo`
(`scripts/sign_mac.sh`).

## Why

launchd keeps a launch constraint (LWCR) for the program of a LaunchAgent that was
loaded at login. What it holds depends on the signature:

| Signature | The constraint names | The first start after an update |
| --- | --- | --- |
| ad hoc (as xo builds it) | that file's own hash (`cdhash`) | refused |
| Developer ID | the team and the identifier | starts |

Refused is `OS_REASON_CODESIGNING`, Launch Constraint Violation, in the log and a
crash report `hxo-*.ips`. launchd then renews the constraint and starts it after
`ThrottleInterval` (5 s), so the daemon came back late, not never.

To see it: `launchctl print gui/$(id -u)/dev.xolang.hxo.daemon`, under `LWCR`.

## What to know

- An agent loaded by `launchctl bootstrap` has no constraint until the next login,
  so a new test agent does not show the fault. `SpawnConstraint` in its plist sets one.
- The update from a build with no certificate to one with it is refused once more.
  A local build without the certificate, over a signed one, too.
- The certificate names its owner, and anyone can read that from the binary.
- Releases have the hardened runtime and are notarized
  ([release-signing.md](release-signing.md)); local builds have neither. The installers
  fetch with curl, which sets no quarantine flag, so they worked without.
- The keychain may ask once to let `codesign` use the key.
