Status: Built

# TurnDriver / Harness Plugin Seam (`native`, `acp`, `claude`)

## Problem

Hxo's TUI, Web UI, daemon, Fly.io hub, mobile PWA, Web Push notifications,
approval prompts, and session persistence all consume Hxo's `SessionStore`
event stream (`TurnEvent`) and approval pipeline (`ApprovalRequest`). We want
Hxo to drive external coding-agent harnesses — specifically Antigravity
(`agy acp`) and Claude Code (`claude --output-format stream-json`), as well as
any ACP-compatible server (Codex ACP, OpenCode) or custom Ambient plugin —
without duplicating the UI/daemon/hub stack or pulling Node.js into Hxo.

## Design

### 1. Thin Ambient Seam Above `run_hxo_turn`

- `kernel.xo` gains a 4-line check at the top of `run_hxo_turn_held`:
  `resolve_session_harness(s0, cfg)` resolves the session's saved harness (or
  `cfg.harness`, defaulting to `"native"`). Native sessions continue into the
  existing Ambient kernel loop unchanged.
- Non-native sessions delegate to `run_harness_turn(...)` in
  `plugins_harness.xo`, which calls the Ambient service `harness:<name>` via
  `rt.call_service(...)`.
- Just like `LlmBridge` and `SubagentBridge`, `HarnessBridge` +
  `run_harness_bridge(os, st, hb)` runs in a background actor with full `Os`
  effects (`clock`, `env`, `fs`, `proc`, `sync`) so `run_hxo_turn` keeps its
  exact effect signature (`uses (clock, fs, net.dial, sync)`).
- Each harness plugin exposes the same action contract (`start`, `send_turn`,
  `respond_approval`, `cancel`), emits standard Hxo `TurnEvent`s (`user`,
  `turn_start`, `thinking_delta`, `text_delta`, `text`, `tool_start`,
  `tool_done`, `approval_required`, `approval_denied`, `turn_done`, `done`,
  `error`, `canceled`), and routes permission requests through
  `harness_request_approval` -> `SessionStore.request_approval` /
  `wait_approval_note`.

### 2. ACP Harness Plugin (`plugin_harness_acp.xo`)

- Pure-Xo JSON-RPC 2.0 client over stdio (`proc`), defaulting to
  `agy acp --process-per-session` (configurable via `--acp-cmd` or
  `acp_command` in config/profile JSON for Codex ACP / OpenCode).
- Handshakes with `initialize`, then `session/load` when `acp_session_id` is
  persisted on the session (falling back to `session/new`), and executes turns
  via `session/prompt` (with `session/cancel` on cancel).
- Streams `session/update` notifications (`agent_message_chunk`,
  `agent_thought_chunk`, `tool_call`, `tool_call_update`, `plan`) into Hxo
  `TurnEvent`s.
- Bridges `session/request_permission` through Hxo's approval pipeline and
  replies with the selected `optionId` (or `cancelled`).
- Detects `-32000` (Authentication required) and surfaces actionable login
  guidance (`agy acp --login`).
- Auto-mounts `xo mcp` in `mcpServers` whenever the `xo` binary is available.

### 3. Claude Code Harness Plugin (`plugin_harness_claude.xo`)

- Pure-Xo NDJSON stdio driver spawning:
  `claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages --permission-prompt-tool stdio`
  with `--resume <claude_session_id>`, `--model`, `--effort`,
  `--permission-mode`, and `--mcp-config`.
- **Env hygiene (`sanitize_claude_env`)**: strips outer `CLAUDECODE*` and
  `CLAUDE_CODE_*` environment variables to prevent nested-session collisions,
  strips `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN` / `ANTHROPIC_BASE_URL`
  (so Hxo's native Anthropic API key in `~/.hxo/config.json` never hijacks
  Claude Code subscription auth), preserves `HOME` (required for macOS Keychain
  credentials), and supports optional `CLAUDE_CONFIG_DIR` (`--claude-config-dir`
  / `claude_config_dir`).
- Maps `stream_event` (`content_block_delta`), `assistant` (`text`, `tool_use`),
  `user` (`tool_result`), and `result` (usage/cost/`session_id`) into Hxo
  events and session telemetry.
- Bridges `control_request` (`can_use_tool`) through Hxo's approval pipeline
  and writes `control_response` (`allow` / `deny`) on stdin.
- Auto-mounts `xo mcp` via a generated `--mcp-config` JSON file when `xo` is
  available.

### 4. `/login`, `/model`, Session Persistence & Mid-Thread Switching

- `claude-code` (`harness: "claude"`) and `antigravity` (`harness: "acp"`) are
  mounted as built-in `LlmPreset` plugins (`llm.preset.claude-code`,
  `llm.preset.antigravity`).
- `/login claude-code` and `/login antigravity` verify the local CLI binary and
  record sign-in flags in `~/.hxo/harness-auth.json` (no secrets), causing
  their models to appear in `/model` alongside API providers (e.g.,
  `claude-sonnet-4-6 [claude-code]` alongside `claude-sonnet-4-6 [anthropic]`).
- Selecting a model under `claude-code` or `antigravity` in `/model` (or Web UI
  model menu) switches both `Session.provider`/`model` and `Session.harness`.
  Switching mid-thread into a harness with no external session ID yet prepends
  a compact `<conversation-handoff>` summary of prior turns automatically.
- `Session` and `SessionSummary` persist `harness`, `acp_session_id`, and
  `claude_session_id` in session JSON so `--resume`, `/resume`, reconnects,
  and daemon restarts resume the external session automatically.
- CLI flags (`--harness native|acp|claude`, `--acp-cmd`, `--claude-cmd`,
  `--claude-config-dir`) and `LaunchOpts` also work for explicit per-session
  launch overrides.
