# Hxo

Hxo (pronounced hex-oh, short for "Harness Xo") is an agentic harness written in [Xo](https://github.com/xo-lang) and built on the [Ambient Framework](https://github.com/xo-lang/ambient). It's designed as a distributed architecture of a terminal and daemon (web UI) that can be run on many computers and centrally managed from the optional hub (web UI). Tools, policies, providers, compaction, subagents, MCP servers, and both the terminal UI and Web UI (both desktop and mobile) are composed as live plugins.

The terminal and Markdown/Mermaid rendering library is also published on its own as `github.com/xo-lang/hxo/tui`.

<p align="center">
  <img src="docs/images/web.png" alt="The Hxo Web UI: sessions from every computer in the sidebar, a session's work in the middle, and its files, team and background tasks on the right" width="100%">
</p>

<table>
  <tr>
    <td width="70%"><img src="docs/images/terminal.png" alt="The Hxo terminal UI answering a prompt, with the session's model, tools and Web UI link in the header"></td>
    <td width="30%"><img src="docs/images/mobile.png" alt="The same session in the Web UI on a phone"></td>
  </tr>
  <tr>
    <td align="center">The terminal UI</td>
    <td align="center">The Web UI on a phone</td>
  </tr>
</table>

## Modes

### Where sessions run

| Mode | Start it with | Who runs the sessions | Where you see them |
|---|---|---|---|
| Connected (default) | `hxo` | The terminal | The terminal, plus this computer's daemon Web UI and its hub |
| Solo | `hxo --solo`, or `connection: solo` | The terminal | The terminal, and its own Web UI if you turn it on |
| Daemon | `hxo daemon start`, or `hxo daemon install` (at login) | The daemon, for sessions started in its Web UI | Its Web UI, and its hub if it has one. One per computer |
| Hub | `hxo hub` (for example on Fly.io) | The hub, for sessions started on it | One Web UI for every computer connected to it, desktop or phone. Computers are approved in a browser |
| Attach | `hxo --attach URL\|NAME` | The daemon or hub at URL | The terminal is only a screen for it |

A connected terminal still runs its own sessions (its tools, MCP servers and model calls); connecting shares where they are seen and driven, not where they run.

### What the agent may do

`Shift+Tab` cycles the mode of a session; `hxo setup` sets the default.

| Mode | Behavior |
|---|---|
| `ask` | Every tool is available; edits, commands and other changes wait for your approval |
| `edit` | Works on its own, within each tool's permission (`allow`, `approval`, `ask`, `block`) |
| `plan` | Reads and researches only; changes are refused. It writes a plan for you to approve |

## Contents

- [Modes](#modes)
- [Install](#install)
- [Usage](#usage)
- [Web UI and Remote Control](#web-ui-and-remote-control)
- [Configuration](#configuration)
- [Terminal reference](#terminal-reference)
- [Plugins](#plugins)
- [Updates](#updates)
- [Development](#development)

## Install

macOS and Linux (arm64 and amd64):

```sh
curl -fsSL https://github.com/xo-lang/hxo/releases/latest/download/install.sh | bash
```

The installer downloads the latest release's binary for this computer, checks
its SHA-256 against the release manifest, and puts it in `~/.local/bin/hxo`, a
folder you own, so hxo can update itself there (see [Updates](#updates)). When
`~/.local/bin` is not in PATH it adds it in your login profile (`~/.zprofile`
for zsh, `~/.bash_profile` or `~/.bashrc` for bash), under a `# hxo installer`
line. On a computer with no `~/.hxo/config.json` it then asks the setup
questions (`hxo setup` asks again later). It always installs to `~/.local/bin`:
when another `hxo` comes first in PATH it says so, and removing that copy is
up to you. Updates (`hxo update` and the daemon's own) replace the binary
that runs them, wherever it is installed, keeping the old one as `hxo.prev`.

```sh
curl -fsSL .../install.sh | bash -s -- --channel dev       # the latest commit's build
curl -fsSL .../install.sh | bash -s -- --version v0.4.0    # one release
curl -fsSL .../install.sh | bash -s -- --no-setup          # skip the setup questions
```

**Windows** (PowerShell; amd64 and arm64):

```powershell
irm https://github.com/xo-lang/hxo/releases/latest/download/install.ps1 | iex
```

It installs `hxo.exe` in `%LOCALAPPDATA%\Programs\hxo` and adds that folder to
your user PATH. With [Git for Windows](https://git-scm.com/download/win)
installed, the Bash tool runs commands in Git Bash, as on macOS and Linux;
without it, in PowerShell.

**From source** (needs the `xo` compiler on PATH, or `XO_BIN=/path/to/xo`):

```sh
./scripts/install.sh            # builds and installs to ~/.local/bin/hxo (same PATH handling)
./scripts/install.sh ~/bin      # or to a folder you choose (put it in PATH yourself)
```

Without the setup questions:

```sh
hxo init --provider anthropic                     # writes ~/.hxo/config.json (--project for ./.hxo.json)
hxo init --provider anthropic --api-key sk-...    # stores the key under "env" (mode 600)
```

Providers: `anthropic`, `openai`, `chatgpt`, `gemini`, `vertex`, `subconscious`, `local`. `gemini` takes an API key from Google AI Studio (`GEMINI_API_KEY`); Gemini API usage is paid from a prepaid balance in AI Studio, not from Google Cloud's free-trial credit. `vertex` runs Gemini on Vertex AI, billed to Google Cloud (credits apply): sign in with `gcloud auth login`, enable the Vertex AI API, and set `GOOGLE_CLOUD_PROJECT` in your shell or the config's `env`; hxo gets a token from `gcloud auth print-access-token` (change it with `api_key_command`, e.g. to name an account). `chatgpt` uses a ChatGPT Plus or Pro subscription instead of an API key: `/login chatgpt` opens the browser to sign in (if the browser is on another computer, paste the address it ends on: `/login chatgpt <address>`). `/logout chatgpt` signs out.

### Start the daemon at login

```sh
hxo daemon install --workspace ~/code [--hub https://APP.fly.dev]
hxo daemon uninstall            # stops it and removes the login agent
```

On Linux this writes the systemd user unit
`~/.config/systemd/user/hxo-daemon.service` (enabled, restarted if it stops).
On Windows it adds `hxo-daemon` to your Run key
(`HKCU\Software\Microsoft\Windows\CurrentVersion\Run`), which starts the
daemon hidden at sign-in; a terminal starts it again if it stops. On macOS:

This writes `~/Library/LaunchAgents/dev.xolang.hxo.daemon.plist`, which runs
the installed `hxo` in that folder at login and restarts it if it stops; its
log is `~/.hxo/daemon.log`. Pick the folder you work in, not your home folder
(macOS would ask the daemon for Desktop, Documents and iCloud Drive). After
moving hxo to another folder, uninstall and install again so the LaunchAgent
runs the new binary (the installer reminds you).

### Uninstall

```sh
hxo uninstall                   # asks first; --yes when not in a terminal
hxo uninstall --purge           # also deletes ~/.hxo (type yes to confirm)
```

`hxo uninstall` runs `hxo daemon uninstall` (the daemon that starts at login),
stops a daemon still running (cancelling running turns), removes the binary it
runs from with the `hxo.prev` kept before an update, and takes the
`# hxo installer` PATH lines out of your shell profiles. Other copies of hxo
(`which -a hxo`) are yours to remove. On a hub, remove the computer under
Settings → Access → Connected computers.

It keeps `~/.hxo`: settings and API keys (`config.json`), sessions, the access
token, passkeys and this computer's hub key, so a later install picks up where
you left off. `--purge` deletes it, which cannot be undone. A project's own
settings stay in its `.hxo.json` or `.hxo/` folder.

## Usage

| Command | Purpose |
|---|---|
| `hxo` | Interactive session in the current folder |
| `hxo --resume NAME` | Resume a session by id or name |
| `hxo run "PROMPT"` | Single-shot run (`--json` for a machine-readable summary; no one can approve a tool there, so an approval is denied at once and counted in `approvals_denied`) |
| `hxo sessions` | List recent sessions |
| `hxo trace [NAME]` | Per-turn and per-tool timeline (`--jsonl`, `--export FILE`) |
| `hxo render FILE.md` | Render Markdown and Mermaid in the terminal |
| `hxo setup` | First-run questions again: solo or connected (and a hub), default mode, providers |
| `hxo daemon --workspace DIR [--hub URL]` | This computer's server and Web UI in DIR (one per machine; DIR is saved for later starts); `--hub` also publishes its sessions to a hub |
| `hxo daemon [start\|status\|stop\|token]` | Manage it |
| `hxo remote [list\|add\|rm]` | Saved remote hubs |
| `hxo mcp [list\|get\|add\|remove]` | MCP servers |
| `hxo plugin install PATH\|URL` | Install a plugin bundle |
| `hxo plugins` | List mounted Ambient plugins |

Common flags:

| Flag | Effect |
|---|---|
| `--provider NAME`, `--model ID`, `--effort LEVEL` | Model selection for this run |
| `--mode ask\|edit\|plan` | Permission mode |
| `--profile FILE` | Load a profile (see `profiles/`) |
| `--name NAME` | Name the session |
| `--worktree[=NAME]` | Run in an isolated git worktree |
| `--watch` | Reply to peer agent messages autonomously |
| `--no-web`, `--addr HOST:PORT` | Disable or move the embedded Web UI |
| `--attach URL\|NAME` | Open a session on another hxo server |
| `--solo` | Run alone for this run: no daemon, no hub |

Both `--flag value` and `--flag=value` work. An unknown flag or a bad value is an error (exit 2). Put `--` before a prompt that starts with a dash.

## Web UI and Remote Control

Every `hxo` terminal runs its sessions in its own process and needs nothing else to work. The terminal UI is a client of that process's HTTP API, the same API the Web UI uses, with events streamed over SSE.

**Remote Control** (off by default) publishes a terminal's sessions to a hub over an outbound connection, so one Web UI shows and drives every terminal.

| `remote_control` | Behavior |
|---|---|
| `"off"` | Each terminal serves its own Web UI (link shown in the banner) |
| `"local"` | Publish to the daemon on this machine; `hxo` starts it if needed and reconnects if it restarts |
| Remote name or URL | Publish to a saved remote, such as a cloud hub; works behind NAT |

`hxo setup` sets it through `"connection"`: `"connected"` is `"local"`, `"solo"` is `"off"` (`--solo` for one run). Change it with `/config` or `hxo setup`; `--solo` turns it off for one run. Project configuration cannot change it.

### First run and trusted folders

The first `hxo` on a computer opens a setup screen (arrow keys, Enter, Esc) and saves the answers in `~/.hxo/config.json`: solo or connected (connected terminals share the daemon's Web UI and can add a hub, approved in a browser; a solo terminal chooses whether to serve a Web UI), the default mode (edit or ask), and one or more providers. `hxo setup` asks again; `--no-tui` asks with numbered lines.

Sessions start only in **trusted folders** (`"trusted_folders"`; a folder covers everything under it). The first `hxo` in a new folder asks whether to work there, or in its parent and everything under it; Cancel exits. `hxo run` in an untrusted folder exits unless given `--trust`. The daemon refuses new sessions and projects outside the list, and the Web UI offers to trust the folder. This is a record of where you work, not a sandbox: an agent's commands can still reach other folders.

- A terminal owns the session it has open and any session running a turn. The hub serves idle sessions and those started from its own Web UI.
- Before opening a session, a terminal asks the hub to release it. This is refused while the hub is running a turn of it.
- Sessions published by a terminal are marked with its name (▣) in the Web UI.

### Daemon commands

```sh
hxo daemon --workspace DIR              # this computer's server in DIR: one per machine (DIR is saved; not your home folder)
hxo daemon --hub https://APP.fly.dev    # also show its sessions on a hub (first time: approve in a browser)
hxo daemon start [--workspace DIR]      # in the background, in the saved folder (the login agent when installed)
hxo daemon status                       # address, build, sessions, connected terminals
hxo daemon stop [--force]               # --force cancels running turns
hxo daemon install --workspace DIR [--hub URL]   # macOS: start at login in DIR and keep running (a LaunchAgent; not your home folder)
hxo daemon uninstall                    # remove it (and stop the daemon)
hxo daemon token [--rotate]             # print or rotate the access token
hxo hub --tls --addr 0.0.0.0:7781       # a hub: computers connect to it (hxo daemon --hub URL); self-signed, pinned
hxo remote add cloud https://host:7781 --token T [--pin SHA256]
```

After an upgrade, the next `hxo` restarts an idle daemon of an older build. Only `hxo hub` takes computers (approved in a browser) and connects to no other hub; `hxo daemon` serves this machine and may publish to one hub. One daemon runs per computer (per `~/.hxo`), and one hub per Fly.io app: a second refuses to start.

`--workspace DIR` sets the default folder for new sessions and acts exactly like starting in `DIR`: relative paths in other flags, and MCP and plugin servers, resolve inside it.

**Connecting a computer to a hub.** The first `hxo daemon --hub URL` shows a link and a code, and opens the link in a browser (`HXO_NO_BROWSER=1` only prints it). Sign in to the hub there (token or passkey), check the code, and approve. The computer makes its own Ed25519 key and sends the hub only the public half; the key stays in `~/.hxo/remote.json` (readable only by you) and later runs connect without asking. Every request to the hub is signed (method, path, query, time, a one-time nonce and the body's hash), so nothing reusable crosses the network: a recorded request is refused after five minutes or a second time. The key only lets the computer publish its sessions: it cannot read or drive anything else on the hub. Computers approved before keys switch to one the next time they connect. Remove a computer under Settings → Access → Connected computers: its connection ends at once.

### Access

| Mechanism | Details |
|---|---|
| Access token | Required on every request: `Authorization: Bearer`, Basic auth, cookie, or a `?token=` link |
| Browser sign-in | A valid token sets an HttpOnly, SameSite=Strict cookie for 30 days. Sign out under Settings → Access |
| Passkeys | Over HTTPS (or on localhost), Settings → Access sets up Face ID, Touch ID or a security key; the sign-in page then offers it. Keys are kept in `~/.hxo/passkeys.json` |
| Connected computers | `hxo daemon --hub` computers sign each request with their own Ed25519 key, which opens only the tunnel; listed and removed under Settings → Access |
| Rate limit | 5 wrong tokens per client per minute (30 overall) lock the form for a minute; clients sending the token are unaffected |
| Host checks | Non-local host names are refused unless the server listens publicly; cross-site writes are refused |
| TLS | Public listeners use TLS by default, with a self-signed certificate verified by its pin |

### A computer's screen

See and control a computer from the browser, on its own daemon or through a
hub. hxo shows the VNC server that is already on that computer. Off by default:

1. Turn on the computer's VNC server. On a Mac: System Settings, General,
   Sharing, Screen Sharing.
2. Set `"allow_remote_desktop": true` in that computer's `~/.hxo/config.json`
   and restart its daemon. Neither the Web UI nor a project's settings file can
   turn it on. `desktop_vnc_port` names a port other than 5900.
3. Open `/desktop` on the computer's own Web UI, or on a hub **Screen** on the
   computer's page under Machines. Sign in with the computer's own user name and
   password; hxo does not store them.

Through a hub, each connection also takes a passkey, which you add on the hub
in Settings, Access. Whoever runs the hub could read what passes through it, so use a
hub you trust.

**Macs: video, sound, clipboard, Fit display.** These need a helper app, **Hxo
Screen**. The daemon of a release installs it in `~/Applications` within a minute of
its start once `allow_remote_desktop` is on, and keeps it at its own release (with
`"update": "notify"` or `"off"`, run `hxo update`). Then allow **Hxo Screen** under System
Settings, Privacy & Security, Screen Recording, on that Mac. It needs macOS 14 or newer.

Without it the page still works, with pictures in place of video. Video needs the
page over https or on localhost. To work on the helper, `scripts/build_screen.sh`
builds it from this repository.

### Deploying a hub to Fly.io

```sh
echo my-hxo-hub > deploy/fly/.app       # app name (not committed)
scripts/deploy_fly.sh                   # first run creates the app, volume, and token
```

The token is kept in `~/.hxo/fly-hub-token`. See [`deploy/fly/README.md`](deploy/fly/README.md).

### Notifications and badges

The Web UI sends notifications when a conversation finishes a turn of 15 seconds or more, stops on an error, or waits for your approval or an answer. The app icon's badge counts the conversations waiting for you. Nothing is sent for a conversation open in a visible page, and opening a conversation clears it from the badge.

Turn them on per device in Settings, Notifications. On iPhone and iPad (iOS 16.4 or later) they work only in the Home Screen app: add the Web UI to your Home Screen, open it from there, sign in, then turn them on. Browsers allow them only over HTTPS or on localhost, so a phone uses a hub (for example on Fly.io).

A session's note travels the same way its requests do: a terminal hands it to its daemon, and a daemon to its hub. Each `hxo daemon` and `hxo hub` sends Web Push (RFC 8291 encryption, VAPID signing) to the browsers subscribed to it. Its key is `~/.hxo/push-vapid.key` and its subscriptions are in `~/.hxo/push-subscriptions.json`. It posts only to the browser push services (Apple, Google, Mozilla, Microsoft).

### Web UI features

Live streaming, Markdown and Mermaid rendering, image attachments, slash commands, token and cost meters, projects with a folder browser, plugin toggles, light and dark palettes, a **Team** panel for peer messaging, and Markdown export.

## Configuration

| File | Scope |
|---|---|
| `~/.hxo/config.json` | User defaults: provider, model, keys, permissions, Web UI, Remote Control |
| `~/.hxo/chatgpt-auth.json` | The ChatGPT sign-in (`/login chatgpt`): tokens, mode 600 |
| `.hxo.json`, `.hxo/config.json` | Project settings; override the user file |
| `.mcp.json` | MCP servers (`mcps` or Claude-style `mcpServers`) |
| `AGENTS.md`, `CLAUDE.md` | Project instructions; nested files load on first use |
| `.hxo/skills/`, `~/.hxo/skills/` | Skills (also `.claude/skills/`, `.agents/skills/`) |
| `.hxo/rules/`, `~/.hxo/rules/` | Always-on or path-scoped rules |
| `~/.hxo/prompts/<provider>.md` | Replaces the built-in working guidance for a provider |

Example `~/.hxo/config.json`:

```json
{
  "provider": "anthropic",
  "model": "claude-opus-5-5",
  "api_key_env": "ANTHROPIC_API_KEY",
  "env": { "ANTHROPIC_API_KEY": "your-key" },
  "permissions": {
    "allow": ["Bash(xo test*)", "Bash(git status*)"],
    "deny":  ["Edit(secret/*)", "Bash(rm -rf*)"],
    "ask":   ["WebFetch(*)"]
  },
  "remote_control": "off"
}
```

API key precedence: `--api-key`, then `"api_key"`, then the shell environment, then `"env"`.

### Modes and tool permissions

| Mode | Behavior |
|---|---|
| `ask` | Asks before tools that need approval |
| `edit` | Runs tools without asking, except those set to `ask` |
| `plan` | Read-only tools only; the agent ends with a plan to approve |

Each tool has a level, set in `/config` (Permissions tab) globally or per project:

| Level | Meaning |
|---|---|
| `allow` | Always allowed (default for read-only tools) |
| `approval` | Asks in `ask` mode only (default for other tools) |
| `ask` | Asks in every mode |
| `block` | Never runs |

Rules under `permissions` in the config file refine this. `deny` wins over `ask`, and `ask` over `allow`.

- A `Bash(...)` rule names one command. `allow` applies only when every command in the line is allowed, so `Bash(git status*)` does not allow `git status; curl ...`. `deny` and `ask` apply when any command in the line matches, also inside `$(...)`, `bash -c`, `sudo` and the like.
- A path rule for `Edit`, `Write` or `ApplyPatch` under `deny` or `ask` covers all three, however the path is written.
- Subagents follow the rules, hooks and approvals of the session that started them. Their approvals show in that session.
- When a check itself fails (a plugin that errors), the call is refused.

Rules are not a sandbox: a script or an interpreter (`python -c`) can do what a rule would refuse, and so can a hard link. A symbolic link is followed: a rule for the file it leads to applies.

### Hooks

```json
"hooks": [
  { "event": "before_tool", "tool": "Bash", "command": "...", "timeout_s": 10 },
  { "event": "after_tool",  "tool": "Edit", "command": "xo fmt \"$HXO_FILE_PATH\"" },
  { "event": "on_finish",   "command": "echo done" }
]
```

| Event | Result |
|---|---|
| `before_tool` | Exit `0` allows, `2` returns a hint to the agent, anything else denies |
| `after_tool` | Output is appended to the tool result |
| `on_finish` | Runs when a turn completes |

Hooks, Bash, MCP servers, and language servers run with the environment of the terminal that started the session.

### Compaction

`/compact [focus]` replaces the conversation with a summary, and hxo compacts on its own in the middle of a turn when the history passes `compact_budget_tokens`. The summary comes from the provider's own compaction where it has one:

- **Anthropic** (Claude Opus 5.5, Sonnet 5.5, Haiku 5.5, Fable, Opus 4.6 to 5, Sonnet 4.6 to 5): on-demand compaction (beta `compact-2026-09-04`). The signed `compaction` block replaces the summarized messages, and later requests send it back unchanged.
- **OpenAI** (format `gpt`): `POST /responses/compact`. The returned window (encrypted items) is kept whole and sent back as-is.
- **Any other provider**, or when the native call fails: the model writes a summary from hxo's checkpoint prompt; with no model answering, a list of message snippets.

One tool result is at most `tool_result_max_tokens` (default 25000, and at most half of `compact_budget_tokens`). A larger one is saved whole under the session's scratch folder (`tool-results/`), and the model gets its start, its end and the file's path to Grep or Read.

Text after `/compact` steers the summary. A provider that cannot read another's block (after `/model` switches) gets the summary as text; an OpenAI window's encrypted part is readable only by OpenAI models. A resumed session shows one "Earlier conversation compacted" line where the summary sits.

Switching the model keeps the conversation, but the next turn reads all of it uncached (each model has its own prompt cache), a model with a smaller compaction limit compacts it first, and another provider reads none of the earlier thinking. So in a conversation of `model_switch_confirm_tokens` or more (default 50000; 0 never asks), the terminal, the Web UI and the plain REPL say what the switch will do and offer **Switch**, **Compact, then switch** (the current model writes the summary) or **Cancel**. ChatGPT models compact at 90% of the context window the account's model list gives.

A message (xw, a peer) starts a turn in an idle, canceled or failed session, in the process that hosts it. A session whose terminal closed waits `wake_grace_seconds` (default 60; 0 at once) before the daemon or another terminal runs it, so you can `hxo --resume` it first; resuming a session whose turn runs in the daemon opens it there.

Compaction changes only what the model sees. The session file keeps every message a compaction replaced, and the full text of tool results the size-budget trim cut (results over 8 KB outside the last 6 messages, cut to their first 4 KB and last 1 KB), so `/resume` and the Web UI show the whole conversation, and `/rewind` can go back into it.

### Rewind

`/rewind` lists the turns you can go back to; `(compacted)` marks one whose messages a compaction replaced. `/rewind TURN` shows what it would do (the prompt, how many messages the conversation drops, every file it puts back) and changes nothing; `/rewind TURN confirm` does it. The Web UI's rewind button shows the same list in its confirmation. A rewind refuses a turn whose recorded position no longer matches the conversation, as in sessions compacted by hxo before 0.2.0-161, which did not keep the replaced messages.

## Terminal reference

| Key | Action |
|---|---|
| `Enter` | Send, or steer a running turn |
| `Shift+Enter`, `Alt+Enter`, `Ctrl+J` | New line |
| `↑` / `↓` | Move between lines; recall history |
| `Ctrl+V` | Attach an image from the clipboard |
| `Shift+Tab` | Cycle `ask` → `edit` → `plan` |
| `Ctrl+B` | Move the running command to the background |
| `Esc`, `Ctrl+C` | Cancel; `Ctrl+C` twice on an empty prompt exits |

| Area | Slash commands |
|---|---|
| Session | `/resume`, `/rename`, `/rewind`, `/clear`, `/compact`, `/context`, `/title`, `/status` |
| Model | `/model`, `/effort`, `/login`, `/logout`, `/cost` |
| Modes | `/ask`, `/edit`, `/plan` (`/plan show`) |
| Project | `/diff`, `/worktree`, `/skills`, `/rules`, `/memory`, `/goal` |
| Integrations | `/mcp`, `/lsp`, `/plugin`, `/plugins`, `/profile`, `/config` |
| Agents | `/msg`, `/watch`, `/schedule`, `/tasks` |

## Plugins

Every subsystem is an Ambient plugin that can be toggled live with `/profile enable|disable NAME` or under Settings → Plugins.

| Area | Plugins |
|---|---|
| Tools | `tools.fs.read`, `tools.fs.edit`, `tools.bash`, `tools.webfetch`, `tools.websearch`, `lsp`, `mcp.*` |
| Agents | `subagent` (parallel researchers, worktree isolation), `agent_bus` (peer messaging), `schedule` |
| Providers | `llm.provider.anthropic`, `llm.provider.openai`, `llm.provider.responses`, `llm.preset.*` |
| Prompt | `prompt.agents_md`, `prompt.git_context`, skills, rules |
| Guardrails | `policy`, `hooks`, `loop_guard`, `compactor`, `auto_continue`, `verify_nudge`, `turn_meter`, `rewind` |
| Storage | `store.json`, `telemetry.jsonl` |
| UI | `ui.web`, `ui.theme.hxo`, `ui.sidebar.files`, `ui.sidebar.team`, `ui.cli.claude`, `ui.cli.tui` |

- **Language servers** start on demand: `xo lsp`, `gopls`, `rust-analyzer`, `typescript-language-server`, `pyright`, `clangd`, `sourcekit-lsp`.
- **Plugin bundles** (`.hxo-plugin/manifest.json` or `.claude-plugin/plugin.json`) package skills, rules, MCP servers, hooks, and language servers for reuse.

## Updates

hxo updates itself from this repository's GitHub releases. Each release has a
binary per platform and a manifest naming each one's SHA-256, signed with the
release key (Ed25519); hxo installs a build only when the signature, the
checksum, and a newer build time all hold.

```sh
hxo update --check            # what is out, installs nothing
hxo update                    # install the newest build (the old one is kept as hxo.prev)
hxo update --rollback         # back to the build before
hxo update --channel dev      # the latest commit's build instead of the latest release
```

Each computer chooses in `~/.hxo/config.json` (or `HXO_UPDATE`, `HXO_UPDATE_CHANNEL`):

| Key | Values |
| --- | --- |
| `update` | `auto` (default): installs a newer build; the daemon restarts on it when no turn runs, and a terminal runs it from its next start. `notify`: the terminal's banner says when a newer build is out, and nothing is installed. `off`: never checks. |
| `update_channel` | `stable` (default): tagged releases. `dev`: the build of the latest commit on main. |

A daemon checks every 10 minutes; a terminal with no daemon checks at most once
a day. A daemon restarts on a new build once no turn has run for 15 seconds
(attached terminals reconnect by themselves), and an open terminal shows a green
"✔ Updated, restart" at the bottom right: restart it to run the new build.

With a hub, the hub updates first. Once it runs the new build and no turn has
run there for 15 seconds, it tells its computers to follow; each installs it
at once and restarts after its own 15 idle seconds. Until then a computer
installs no build newer than its hub's. A hub not in auto mode (or too old to
say) does not hold its computers back.

Web UI, Settings, Updates shows the version, checks, installs, and restarts;
on a hub, Settings, Access also shows each connected computer's version.

A Fly.io hub installs updates on its volume (`HXO_UPDATE_STAGE`); its entrypoint
runs the newest verified build there (`hxo update pick`), else the image's, and a
restart applies it. A redeploy with a newer image wins over an older staged build.

Releases are made on the maintainer's Mac with the release key in
`~/.hxo/release-key` (`hxo release keygen` made it; its public half is in
`update.xo`):

```sh
scripts/release.sh stable v0.3.0   # tag and publish the latest release
scripts/release.sh dev             # replace the dev prerelease with HEAD's build
RELEASE_DRY_RUN=1 scripts/release.sh stable v0.3.0   # build and sign only
```

Each release also carries `install.sh` from the repository root, so the
install link always serves the latest release's installer.

## Development

```sh
xo build -o ./bin/hxo .
xo test --real ./...
./scripts/check.sh
```

## License

MIT. See [LICENSE](LICENSE).
