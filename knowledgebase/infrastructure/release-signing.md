# What a release signs

Last verified: 2026-12-28 (trial releases on macOS 27.2)

`scripts/release.sh` signs these. The manifest comes last: it holds the SHA-256 of
each file as signed.

| What | With | Without it |
| --- | --- | --- |
| `hxo-darwin-*` | Developer ID from the keychain (`scripts/sign_mac.sh`) | an error; `HXO_SIGN_ID=off` skips it |
| Hxo Screen.app, for both kinds of Mac | the same (`scripts/build_screen.sh FOLDER release`) | an error; left out with `HXO_SIGN_ID=off` |
| Apple's check of all three | `~/.hxo/release-notarize ZIP` (`HXO_NOTARIZE`, `off`) | a note; not notarized |
| `hxo-windows-*.exe` | `~/.hxo/release-sign-windows EXE...` (`HXO_SIGN_WINDOWS`, `off`) | a note; not signed |
| the manifest | `~/.hxo/release-key` | an error |

The two programs in `~/.hxo` are the releaser's own, as `release-windows-test` is: they
know the accounts, this repository does not. A dry run signs no Windows build unless
`HXO_SIGN_WINDOWS` names the program: signatures are billed.

- The app carries Apple's ticket (`stapler`) and opens offline. A plain program
  cannot carry one: macOS asks Apple when it is first opened with a quarantine flag.
- The app goes out as `hxo-screen-darwin.zip`, in the manifest under `darwin-screen`.
  An hxo that does not know that name passes over it.

## What runs beside what

The Mac builds with Apple's check, the Linux and Windows builds, and
`scripts/check.sh` start together. In `check.sh` the unit tests, which mostly wait,
run beside the build and the tests of the built program. When all of that has passed,
the Windows builds are signed and tested on Windows, then the manifest is made and the
release published. One failure ends it: nothing is signed for money or published.

The log has a line for each part, `-- NAME: N s after the start`. On 2026-12-28 (30
cores) a dry run took 140 s: the checks 110, the Mac builds 91, the others 88, the
Windows test 26. One after another the same took about 5 minutes. A real release adds
the Windows signatures and the upload (67 s for v0.10.2).

## To check a file

```sh
codesign --verify --strict FILE
spctl --assess --type open --context context:primary-signature -vv FILE   # source=Notarized Developer ID
spctl --assess --type execute -vv "Hxo Screen.app"
```

On Windows: `(Get-AuthenticodeSignature hxo.exe).Status` says `Valid`.
