# Designs

How a feature is or will be built: the shape, the reasons, and the
alternatives turned down. Each file starts with a `Status:` line: Proposed,
Accepted, Built, or Superseded by `<file>`. A reversed design is never
deleted; it is marked Superseded and points at the new one.

- [chatgpt-subscription-login.md](chatgpt-subscription-login.md): provider `chatgpt` signs in with a ChatGPT subscription (OpenAI token sharing, as opencode does it) and sends Responses requests with its token (Built).
- [model-switch-confirm.md](model-switch-confirm.md): in a conversation of 50K tokens or more, a model switch says what it will do (uncached re-read, compaction, lost thinking) and offers switch, compact then switch, or cancel; ChatGPT models compact at 90% of their own context window (Built).
- [gemini-provider.md](gemini-provider.md): provider `gemini` uses Google's OpenAI-compatible endpoint with an AI Studio key; thought signatures ride on each tool call, effort maps to Gemini's levels, no temperature or seed (Built).
- [vertex-provider.md](vertex-provider.md): provider `vertex` runs Gemini on Vertex AI so Google Cloud credits pay for it; the token comes from `api_key_command` (gcloud), reused 5 minutes and fetched again after a 401 (Built).
- [wake-grace-and-busy-resume.md](wake-grace-and-busy-resume.md): mail waits `wake_grace_seconds` (60) before running a session its terminal left elsewhere, and `--resume` of a busy session attaches to where it runs (Built).
- [markdown-showcase.md](markdown-showcase.md): every Markdown feature in one page, the formatting reference for docs (the CLI renderer's test reads it).
- [mcp-catalog.md](mcp-catalog.md): the hub keeps a catalog of which MCP servers every computer runs, and their versions, delivered over the tunnel and applied by each daemon, with downloads, idle swaps, rollback and a Web UI page (Built).
- [mcp-daemon-broker.md](mcp-daemon-broker.md): the daemon serves one copy of each MCP server to every terminal and harness on a computer, and the hub manages which servers run and their versions (the broker built as `mcp_servers: daemon`; the catalog built, see mcp-catalog.md).
- [web-ui-elements.md](web-ui-elements.md): the Web UI's building blocks (toggle, dropdown, dialogs, colours) and the rules for using them.
- [harness-plugin-seam.md](harness-plugin-seam.md): pluggable Ambient TurnDriver / Harness seam (`native`, `acp`, `claude`) with pure-Xo ACP JSON-RPC 2.0 and Claude Code NDJSON stdio plugins, unified approvals, `xo mcp` auto-mount, and persisted external session resume (Built).
- [xollm-autoloader-plugin.md](xollm-autoloader-plugin.md): pure-Xo `xollm` auto-loader Ambient plugin for `/model` with portable binary discovery, `local_models` / `local_models_dir` registry, single-PID GPU-safe lifecycle (`~/.hxo/xollm.pid`), optional idle timeout, and external server preservation (Built).
- [permission-rules.md](permission-rules.md): what `permissions` rules match (each command of a shell line, worked-out paths), and that they bind subagents (Built).
- [live-panels.md](live-panels.md): a plugin's own screen in the Web UI, sent as plain data and also shown on a hub (Built).
- [hub-computers.md](hub-computers.md): how a hub names its computers, what a computer may answer, and requests that name none (Built).
- [web-ui-terminal.md](web-ui-terminal.md): the Web UI's terminal: xterm.js over a WebSocket that resumes, the host process that keeps shells across daemon restarts, how a hub carries it, touch, the fallback, and why its odd parts are there (Built; the host is off on Windows).
- [web-ui-desktop-udp.md](web-ui-desktop-udp.md): the remote desktop over UDP, passed on unread by the hub, so that a lost packet holds up nothing (Built, on a branch).
- [web-ui-desktop.md](web-ui-desktop.md): a computer's screen in the Web UI, shown and controlled: noVNC over a WebSocket to the computer's own VNC server, who can use it, the passkey a hub asks for, and how it sends less (Built).
