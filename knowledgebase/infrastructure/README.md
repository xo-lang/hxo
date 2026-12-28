# Infrastructure

How things run today: processes, files, commands and hosts. Facts that go
stale carry `Last verified: YYYY-MM-DD` and the source they were checked
against.

- [linux-tests-in-docker.md](linux-tests-in-docker.md): running scripts/check.sh on Linux in a Docker container (a Linux xo, the module cache).
- [macos-signing.md](macos-signing.md): why the macOS builds carry a Developer ID signature: launchd refused the first start after each update.
- [mcp-servers-how-they-run.md](mcp-servers-how-they-run.md): where MCP servers are configured, which process starts them, one child per session environment, what is not implemented.
- [terminal-host-process.md](terminal-host-process.md): the process that keeps the Web UI's shells running: its files, start, end and settings.
- [release-signing.md](release-signing.md): what `scripts/release.sh` signs and notarizes, with which programs of the releaser's own, and how to check it.
- [session-runtimes-solo-connected-attach.md](session-runtimes-solo-connected-attach.md): which process runs a session in solo, connected, attach, daemon and hub modes.

Elsewhere: deploying a hub to Fly.io is in [deploy/fly/README.md](../../deploy/fly/README.md), next to its files.
