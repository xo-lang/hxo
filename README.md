# Hxo (Harness Xo) - Coding Agent Harness

`hxo` is a general-purpose, zero-Python coding agent harness written in native Xo and built on the [Ambient Framework](https://github.com/xo-lang/ambient). Tools, policies, guardrails, compaction, subagents, peer agent messaging, MCP servers, and both the CLI TUI and Web UI are all composed as live Ambient plugins.

It also exports a standalone, zero-dependency TUI & terminal Markdown/Mermaid rendering library at `github.com/xo-lang/hxo/tui`.

## Quickstart

Build or install `hxo` globally onto `PATH` (`~/xo/bin/hxo` by default):

```sh
# Build locally into ./bin/hxo
xo build -o ./bin/hxo .

# Or build and install globally onto PATH
./scripts/install.sh

# Generate ~/.hxo/config.json (or pass --project for ./.hxo.json)
hxo init --provider subconscious                     # or anthropic | openai | local
hxo init --provider subconscious --api-key "sk-..."  # saves key under "env" (chmod 600)
```

### Interactive CLI (`chat`) & Live Embedded Web UI

```sh
# Start directly using ~/.hxo/config.json + workspace .hxo.json
# Also hosts the live Web UI automatically (URL printed in banner, e.g. http://127.0.0.1:7781/s/<id>)
# Any second `hxo` terminal in the same workspace automatically attaches over HTTP for live sync!
hxo

# Disable embedded Web UI (or set "web": false in ~/.hxo/config.json / .hxo.json)
hxo --no-web

# Customize Web UI address, attach explicitly, or force standalone mode
hxo --addr 127.0.0.1:8080
hxo --attach http://127.0.0.1:7781 --resume <id>
hxo --standalone

# Or pick any mounted vendor preset plugin on the fly
hxo --provider subconscious
hxo --provider anthropic

# Or pass an explicit profile / name / autonomous peer watch mode
hxo --profile profiles/local-qwen4.json --name backend --watch

# Resume a previous session by ID or human name
hxo --resume backend

# List recent saved sessions
hxo sessions
```

### Structured Traces & Eval Export (`trace`)

```sh
# List recent session traces (turns, tools, errors, tokens, latency)
hxo trace

# Inspect a colored per-turn / per-tool timeline by session ID or name
hxo trace backend

# Dump raw structured JSONL or export a combined eval/RL trajectory bundle
hxo trace backend --jsonl
hxo trace backend --export /tmp/backend-trajectory.jsonl
```

### Single-Shot Run (`run`)

```sh
hxo run --profile profiles/local-qwen4.json "Run xo test and summarize any failures"

# Machine-readable JSON summary (turns, tool_calls, tokens, elapsed_ms, stopped_by)
hxo run --json --profile profiles/local-qwen4.json "Fix the bug in foo.xo"
```

### One terminal client

Every terminal, the first one included, is a client of an hxo server's HTTP
API: the first `hxo` in a workspace starts the server in its own process and
attaches to it, and later terminals (and the Web UI) attach to the same server.
So `/model`, `/login`, `/resume`, `/tasks` and `/watch` behave the same in every
terminal. The server returns data (models, providers, background tasks) and each
client draws its own pickers; events stream over SSE
(`GET /sessions/{id}/stream`). With `--no-web` the server listens on a private
loopback port that other terminals do not discover.

Client API routes (besides sessions, messages, events, approvals and commands):
`GET /models[?refresh=1]`, `GET /providers`, `POST /sessions/{id}/login`,
`GET /slash`, `GET /sessions/{id}/tasks`, `GET /tasks/{tid}`,
`POST /sessions/{id}/tasks/{tid}/stop`, `POST /sessions/{id}/background`,
`GET|POST /watch`, `POST /sessions/{id}/activate`, `POST /sessions/{id}/prefix`,
`GET /sessions/{id}/telemetry`, `POST /sessions/{id}/steer/pop`, and
`POST|DELETE /sessions/{id}/presence`.

### Web UI Daemon (`daemon`)

```sh
hxo daemon --addr 127.0.0.1:7781 --profile profiles/claude-subconscious.json
```

Every server has an access token. Open the link the daemon prints (`http://127.0.0.1:7781/?token=...`), or `/web` in the CLI: it signs the browser in with a cookie for that port. The token sits in `daemon.json` (mode 600); requests without it get 401, other host names and other sites' pages get 403.

#### Remote Control and the daemon

Each `hxo` terminal runs its own sessions, in its own process: it needs nothing else to work. By default it serves its own Web UI. With Remote Control on, it instead publishes its sessions to a hub over a connection it opens itself, so the hub's Web UI shows and drives every terminal's sessions.

Remote Control is off by default. Turn it on in `~/.hxo/config.json` (a project's config cannot), with `/config` (Web UI tab), or for one run on the command line:

```json
{ "remote_control": "local" }
```

- `"off"` (default): the terminal serves its own Web UI.
- `"local"`: the hub is the user daemon on this machine (`~/.hxo/daemon.json`, log in `~/.hxo/daemon.log`). `hxo` starts it when it is not running, and starts it again if it dies; the terminal keeps working meanwhile and reconnects.
- A saved remote's name or URL (`hxo remote add`), such as a daemon in the cloud. The terminal only dials out, so it works behind NAT.
- `--remote-control local|NAME|URL` or `--no-remote-control` (and `--standalone`) override the setting for one run.

A terminal claims the session it has open and any running a turn; the daemon serves idle sessions itself, and the sessions its own Web UI starts (which outlive any terminal). Before a terminal opens a session it asks the hub to let go of it; while a turn of it runs on the hub, the terminal is refused until it ends. In the Web UI a terminal's sessions are marked with its name (▣).

```sh
hxo daemon status          # address, build, sessions, connected terminals, Web UI link
hxo daemon stop [--force]  # --force cancels running turns first
hxo daemon --tls --addr 0.0.0.0:7781   # a hub other machines reach (self-signed, pinned)
hxo remote add cloud https://host:7781 --token T --pin P
hxo --remote-control cloud             # this terminal, published there
hxo --attach cloud                     # a terminal view of the hub itself
```

After an upgrade the next `hxo` restarts the daemon when no turn is running.

Open the daemon's link for live SSE streaming, Markdown + Mermaid SVG rendering, drag-and-drop / clipboard image attachments, `/` slash commands, live token counter, theme switching, Ambient plugin toggles, live **Team** peer messaging sidebar, and Markdown export (`Export .md`).

### Markdown & Mermaid CLI Preview (`render`)

```sh
hxo render docs/markdown-showcase.md
```

Renders full CommonMark/GFM (box-drawing tables, GitHub callouts, colored diffs, task lists, nested quotes) plus 12 pure-Xo Unicode Mermaid diagram types (`flowchart`, `sequenceDiagram`, `stateDiagram-v2`, `classDiagram`, `erDiagram`, `gantt`, `gitGraph`, `pie`, `quadrantChart`, `mindmap`, `timeline`, `sankey-beta`).

## CLI Keyboard Shortcuts & Slash Commands

| Input | Action |
|---|---|
| `Enter` | Send prompt (or soft-interrupt & steer active run if agent is busy) |
| `Shift+Enter` / `Alt+Enter` / `Ctrl+J` / `\`+`Enter` | Insert newline |
| `↑` / `↓` | Move across wrapped & multiline textarea rows; recall persistent history at top/bottom |
| `Ctrl+V` / drag image path | Attach clipboard or local image (`[Image #1]`) |
| `Shift+Tab` | Cycle `ask` → `edit` → `plan` mode (`ask` prompts before writes/shell, `plan` blocks mutating tools at policy time while keeping tool schemas KV-cache-stable) |
| `Esc` / `Ctrl+C` | Hard-cancel active LLM stream / Bash process group; press `Ctrl+C` twice when empty to exit |
| `/` | Interactive slash menu: `/ask`, `/edit`, `/plan`, `/login`, `/logout`, `/model`, `/effort`, `/cost`, `/title`, `/schedule`, `/mcp`, `/lsp`, `/skills`, `/rules`, `/plugin`, `/worktree`, `/goal`, `/memory`, `/rename`, `/msg`, `/watch`, `/compact`, `/context`, `/diff`, `/resume`, `/rewind`, `/clear`, `/plugins`, `/profile`, `/status`, `/help`, `/quit` |

## Project & Global Configuration (`~/.hxo/config.json`, `.hxo.json`, `.hxo/skills/`, & `AGENTS.md`)

- **User-Global Config (`~/.hxo/config.json`) & `~/.hxo/skills/`**: configure default `provider`, `model`, `models`, `models_strict`, `llm_url`, `api`, `api_key_env`, `env`, `mode`, `permissions`, and global skills once so running bare `hxo` in any directory works out of the box. Project `.hxo.json` and `.hxo/skills/` override global settings.
- **Agent guidance (`~/.hxo/prompts/claude.md`, `~/.hxo/prompts/subconscious.md`, `~/.hxo/prompts/gpt.md`)**: with the Anthropic (`claude`), Subconscious (`subconscious`), or OpenAI (`gpt`) providers, Hxo adds a short working-guidance section to the system prompt, ahead of `AGENTS.md`. A non-empty `~/.hxo/prompts/<target>.md` replaces that section with your own text; it is read at each turn and never leaves your machine except as the prompt.
  ```json
  {
    "provider": "subconscious",
    "llm_url": "https://api.subconscious.dev/v1",
    "api": "responses",
    "api_key_env": "SUBCONSCIOUS_API_KEY",
    "model": "subconscious/deepseek-v4.1-flash-marathon",
    "models": [
      "subconscious/deepseek-v4.1-flash-marathon",
      "subconscious/tim-gpt",
      "subconscious/tim-large"
    ],
    "responses_stateful": false,
    "env": {
      "SUBCONSCIOUS_API_KEY": "your-key",
      "BRAVE_API_KEY": "optional-search-key"
    }
  }
  ```
  - **API key precedence**: `--api-key` flag → config `"api_key"` → shell environment → config `"env"` (looked up via `"api_key_env"` or the mounted `llm:preset:*` plugin, with no cross-provider fallback). Both `hxo init` and `/login` write `~/.hxo/config.json` with `chmod 600`.
  - **Switching providers & models mid-session**:
    - `/login` (interactive provider picker + masked API key paste) or `/login <provider> [api-key]` — switches live and persists to `~/.hxo/config.json` without touching other providers' keys or permissions.
    - `/logout [provider]` — removes the saved API key from `~/.hxo/config.json` and clears it from the active session.
    - `/model` — shows active provider/model + numbered acceptable & auto-discovered live models; switch via `/model <#>`, `/model <model-id>`, `/model <provider> [model-id]`, `/model refresh` (queries `GET /models` via the mounted `llm:models:*` plugin), or `/model save`. Set `"models_strict": true` to restrict `/model` strictly to `"models"`.
- **`.hxo.json` & `.mcp.json`** (auto-discovered in workspace root & `~/.hxo/`): declaratively configures model defaults, plugins, MCP servers (supporting both `mcps` and Claude-style `mcpServers`, custom HTTP headers/SSE, `${VAR}` env expansion, and deferred `ToolSearch`), `lsps`, `permissions`, and shell `hooks`. Manage MCP servers from the CLI (`hxo mcp list|get|add|remove`) or live mid-session (`/mcp [list|tools|enable|disable|restart|add|remove]`).
- **LSP Language Servers (`lsp` plugin)**: lazily spawns matching LSP 3.17 servers on demand — `xo lsp` out of the box plus `gopls`, `rust-analyzer`, `typescript-language-server`, `basedpyright`/`pyright`, `clangd`, and `sourcekit-lsp` — exposing a unified read-only `Lsp` tool (`diagnostics`, `definition`, `type_definition`, `references`, `hover`, `symbols`, `workspace_symbols`, `incoming_calls`, `outgoing_calls`), automatic post-edit diagnostics on `Edit`/`Write`/`ApplyPatch`, and `/lsp [status|restart|stop|diagnostics <file>]`.
- **Declarative Permission Rules** (in `~/.hxo/config.json` or `.hxo.json`):
  ```json
  "permissions": {
    "allow": ["Bash(xo test*)", "Bash(git status*)"],
    "deny":  ["Edit(secret/*)", "Bash(rm -rf*)"],
    "ask":   ["WebFetch(*)"]
  }
  ```
  Supports wildcard `*` globs over tool arguments; a matching `allow` rule skips the ask.
- **Tool Permissions** (`/config`, Permissions tab): every tool, built in or MCP, carries MCP-style hints: read-only (`readOnlyHint`), destructive (`destructiveHint`), or neither (adds without destroying). MCP tools take the hints their server publishes. Each tool has a level:
  - `allow` (Always allow), the default for read-only tools
  - `approval` (Needs approval: asks in `ask` mode, not in `edit` mode), the default for every other tool
  - `ask` (Always ask, in every mode)
  - `block` (Blocked)

  `plan` mode runs only read-only tools. Levels are saved globally (`~/.hxo/config.json`) or for the project (`.hxo/config.json`, which wins), under `"tool_permissions": {"Bash": "allow"}`. In the TUI, Enter changes a level, `p` moves a tool between project and global, and `d` returns it to its default; elsewhere use `/config tools` and `/config tool NAME LEVEL [project]`. The ask itself is a picker: Yes; Yes for the session; Yes, and always allow in this project; No; or No with a note to the agent.
- **Plan Mode** (`/plan`, `--mode plan`, or Shift+Tab): the agent explores read-only (Read, Grep, Glob, Lsp, researcher agents), asks what it cannot find out with `AskUserQuestion`, and presents the finished plan with the `PlanReady` tool. The plan prints in the chat with a picker: approve and switch to edit mode, approve and switch to ask mode, or keep planning (type what to change). On approval the agent starts on the plan in the same turn. In ask or edit mode the agent can call `SuggestPlan` to propose planning a large task first. The latest plan is saved under the project's state dir (`~/.hxo/projects/<workspace>/plans/<session>.md`); `/plan show` prints it again.
- **Skills (`.hxo/skills/`, `.claude/skills/`, `.agents/skills/`)**: drop Markdown skills as `<name>.md` or `<name>/SKILL.md` (with optional YAML frontmatter `name:`, `description:`, `disable-model-invocation:`, `allowed-tools:`, and `$ARGUMENTS`). Auto-discovered across workspace and global directories as both `/<name> [args]` slash commands and model-triggered on-demand instructions via the `Skill` tool; inspect or hot-reload with `/skills [list|show <name>|reload]`.
- **Scoped Rules & Nested `AGENTS.md`**: place unconditional or glob-scoped Markdown rules (`paths: ["visor/**", "*.xo"]`) in `.hxo/rules/`, `.claude/rules/`, or `~/.hxo/rules/`, plus subdirectory `AGENTS.md`/`CLAUDE.md` files anywhere in the repo. Unconditional rules load into the static prompt; path-scoped rules and nested `AGENTS.md` files load lazily once per session on the first tool call touching a matching path (KV-cache-safe); inspect or reload with `/rules [list|reload]`.
- **Git Worktree Isolation (`--worktree` & `Agent(isolation="worktree")`)**: launch an isolated session with `hxo --worktree[=NAME]` / `hxo run --worktree`, delegate parallel subagents into temporary git worktrees via `Agent(isolation="worktree")` or `SubagentFork(isolation="worktree")` (auto-cleaned when unchanged, preserved with path + branch when modified), or manage worktrees live via `/worktree [list|create|remove]`.
- **Shareable Plugin Bundles (`hxo plugin` & `/plugin`)**: install portable directory or Git-repo workflow packs (supporting both `.hxo-plugin/manifest.json` and Claude-compatible `.claude-plugin/plugin.json`) that bundle `skills/`, `rules/`, `.mcp.json`, `hooks/hooks.json`, `lsps`, `stdio_plugins`, and `AGENTS.md` with `${HXO_PLUGIN_ROOT}` / `${CLAUDE_PLUGIN_ROOT}` expansion via `hxo plugin install [--project|--user] <path-or-git-url>` or `/plugin [list|info|install|remove|enable|disable]`.
- **Effort Controls, Live Cache/Cost Telemetry, Auto Thread Titles & Scheduled Tasks**:
  - `/effort <off|minimal|low|medium|high|xhigh|max> [save]` switches reasoning effort live across Anthropic (`output_config.effort`), OpenAI/Subconscious (`reasoning.effort` / `reasoning_effort`), and local servers; `/cost` and the TUI footer/post-turn line display live KV-cache hit %, cache savings, and estimated USD cost.
  - Unnamed sessions automatically get a concise thread title after turn 1 (instant heuristic + non-blocking background LLM summary via `auto_title`, never overwriting manual `/rename` or `--name`; inspect or refresh anytime with `/title [<text>|auto]`).
  - `/schedule [in <dur> <prompt>|every <dur> <prompt>|cron "<5-field>" <prompt>|list|cancel <id>|clear]` and the `schedule` plugin tools (`ScheduleCreate`, `ScheduleList`, `ScheduleCancel`) run one-shot timers, fixed intervals, and 5-field cron jobs that deliver prompts back into your session (with optional persistence in `schedules.json`).
- **Declarative Shell `hooks`** (in `.hxo.json` or `--profile`):
  ```json
  "hooks": [
    { "event": "before_tool", "tool": "Bash", "command": "...", "timeout_s": 10 },
    { "event": "after_tool",  "tool": "Edit", "command": "xo fmt \"$HXO_FILE_PATH\"", "timeout_s": 15 },
    { "event": "on_finish",   "command": "echo done" }
  ]
  ```
  - `before_tool`: exit `0` = allow, exit `2` = soft redirect (`◆ Tool Hint:`), other non-zero = hard deny (`Policy denied:`).
  - `after_tool`: appends non-empty stdout/stderr to the tool result as `[hook] ...`.
  - `on_finish`: fires when an agent turn completes.
- **Session Rename & Peer Agent Messaging (`agent_bus`)**:
  - Name any session at launch (`hxo --name backend`), mid-session (`/rename backend`), or in the Web sidebar (`✎`), and resume by name (`hxo --resume backend` or `/resume backend`).
  - Any agent session (even independent non-subagent sessions in `hxo daemon` or separate `hxo` CLI terminals sharing the workspace) can discover peers with `ListAgents`, send direct or broadcast (`"*"`) messages with `SendMessage`, and receive messages via `ReadMessages` or automatic delivery (humans can also send via `/msg <name|id|*> <text>` or the Web UI **Team** sidebar panel).
  - In CLI TUI, an idle inbox watcher prints incoming peer messages live above the composer; enable `/watch on` (or `--watch`) for autonomous cross-terminal replies.
- **`AGENTS.md` / `CLAUDE.md`**: automatically loaded from workspace root into the system prompt alongside any MCP server `instructions`.

## Built-in Ambient Plugins (Everything Is a Plugin)

Every subsystem in `hxo` is mounted as a live, hot-reconfigurable Ambient plugin (inspect with `hxo plugins` or toggle live with `/profile enable|disable <name>`):

- **Granular Tools**: `tools.fs.read` (`Read`, `Grep`, `Glob`), `tools.fs.edit` (`Write`, `Edit` with colored unified diffs; auto-unmounts in `plan` mode), `tools.bash` (`Bash` with persistent per-session `cwd`, 120s default timeout that auto-promotes to background, `Ctrl+B` manual backgrounding, native process-group `kill_group` cancellation, plus async `background: true` + `TaskOutput`/`TaskStop`; toggleable independently of file edits), `tools.webfetch`, `tools.websearch`, `subagent` (`Agent` with parallel `researcher` fan-out), `agent_bus` (`ListAgents`, `SendMessage`, `ReadMessages`), and external `mcp.*` stdio/HTTP bridges.
- **LLM Providers & Vendor Presets (`llm:provider:*` + `llm:preset:*`)**: protocol plugins (`llm.provider.anthropic`, `llm.provider.openai`, `llm.provider.responses`) and vendor preset plugins (`llm.preset.subconscious`, `llm.preset.anthropic`, `llm.preset.openai`, `llm.preset.local`) — zero hardcoded vendor knowledge in `hxo` core; custom or stdio plugins can register `llm:preset:<vendor>` / `llm:provider:<format>` and immediately work in `hxo init`, `hxo --provider <vendor>`, and live `/model <vendor>`.
- **Prompt Sections (`prompt:section:*`)**: `prompt.agents_md` (`AGENTS.md`/`CLAUDE.md`), `prompt.git_context` (branch + dirty status), plus MCP server instruction sections.
- **Slash Commands (`cmd:*` + `slash:*`)**: `commands.core` (`/ask`, `/edit`, `/plan`, `/clear`, `/compact`, `/context`, `/rename`, `/msg`, `/model`, `/rewind`, `/status`, `/plugins`, `/profile`, `/help`), `commands.git` (`/diff`), and `skills` (`.hxo/skills/*.md` & `~/.hxo/skills/*.md`) — unified across CLI TUI, plain REPL, and Web (`POST /sessions/{id}/command`).
- **Observability & Storage**: `telemetry.jsonl` (event-driven JSONL trace recorder subscribing to `turn_llm`, `tool_call`, `peer_msg`, `turn_finished`) and `store.json` (`store:session:save|load|delete|list` — shadowable by SQLite or remote store plugins).
- **Guardrails & UI**: `policy`, `hooks`, `loop_guard`, `compactor`, `auto_continue`, `verify_nudge`, `turn_meter`, `rewind`, `ui.web`, `ui.theme.desert`, `ui.sidebar.files`, `ui.sidebar.team`, `ui.cli.claude`, `ui.cli.tui`.
- **Standalone TUI library (`github.com/xo-lang/hxo/tui`)**: `tui/` has zero dependency on `hxo` or `ambient` (depends only on `std/json`), so any Xo CLI can import `use github.com/xo-lang/hxo/tui` for full CommonMark/GFM + 12 Unicode Mermaid diagram renderers, animated spinners, and the pinned-bottom multiline composer.

## Testing

```sh
./scripts/check.sh
```

## License

MIT — see [LICENSE](LICENSE).
