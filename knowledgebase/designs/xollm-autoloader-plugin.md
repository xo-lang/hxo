Status: Built

# `xollm` Auto-Loader Plugin for `/model`

## Problem

Running large local models (e.g. Mistral 5 Nano with MTP/LoRA or Qwen 4) via
`xollm serve` previously required manually starting and stopping `xollm` in a
separate terminal, and the built-in `local` preset defaulted to a 44K compaction
budget. Loading two 50+ GB local models simultaneously also risks exhausting
unified GPU memory.

## Design

### 1. Modular Ambient Plugin (`plugin_xollm.xo`)

- Follows Hxo's Ambient + Bridge pattern (`XollmBridge` + `run_xollm_bridge`,
  registering `xollm:control` via `xollm_plugin(xb)`), with a single pre-turn
  hook in `kernel.xo` (`ensure_xollm_before_turn`) for transparent re-launch
  after idle unload.
- **Portable `xollm` discovery** (`resolve_xollm_binary`, zero machine-specific
  paths):
  1. `xollm_bin` in `~/.hxo/config.json`
  2. `XOLLM_BIN` environment variable
  3. `xollm` on `PATH`
  4. Standard user-portable locations (`~/.local/bin/xollm`,
     `/opt/homebrew/bin/xollm`, `/usr/local/bin/xollm`)

### 2. Local Model Registry (`~/.hxo/config.json`)

```json
{
  "xollm_bin": "~/.local/bin/xollm",
  "xollm_port": 18789,
  "xollm_idle_minutes": 15,
  "local_models_dir": "~/models",
  "local_models": [
    {
      "name": "mistral-5-nano",
      "model_dir": "~/models/mistral-5-nano",
      "mtp": "~/models/mistral-5-nano/mtp-draft.gguf",
      "lora": "~/models/loras/xo.lora",
      "lora_scale": 0.75,
      "context_limit_tokens": 262144,
      "compact_budget_tokens": 256000,
      "extra_args": []
    }
  ]
}
```

- `local_models_dir` scans subdirectories containing `config.json` and
  auto-detects sibling `mtp-*.gguf` draft heads.
- Explicit `local_models` entries override scanned entries of the same name and
  can set per-model `context_limit_tokens` / `compact_budget_tokens` (e.g.
  256K–512K for Mistral 5 Nano instead of `local`'s 44K default).
- Configured and scanned models surface automatically in `/model` and Web UI
  under provider `xollm` (`llm.preset.xollm`).
- Top-level `/login` lists cloud providers, harnesses (`claude-code`,
  `antigravity`), first-class `xollm` (auto-managed on demand, default port
  `18789`, no key needed), and a `local ->` submenu for external OpenAI-compatible
  local servers (`ollama`, `omlx`, `mlx`, `lmstudio`, `llamacpp`, `vllm`,
  `custom`) — all also selectable directly via `/login <name>` or
  `--provider <name>`.
- Loopback `/v1/models` probes use a fast 800ms timeout so offline external
  local servers never stall `/model`.
- Legacy `"provider": "local"` remains a backwards-compatible alias: it maps to
  `xollm` when `local_models` or `local_models_dir` is configured, and to
  `ollama` otherwise.

### 3. Single-Model GPU Safety & External Server Preservation

- Hxo tracks its single managed `xollm serve` child in memory and in
  `~/.hxo/xollm.pid`.
- Before starting a new local model, Hxo stops the previous managed process and
  waits for it to exit completely so two large models are never resident on the
  GPU at the same time.
- Switching away to any non-`xollm` provider (`ollama`, `anthropic`,
  `claude-code`, `antigravity`, `gemini`, `openai`, etc.), hitting
  `xollm_idle_minutes` (defaults to `15`; set `0` to disable idle unload), or
  exiting Hxo cleanly stops the managed `xollm serve` and removes
  `~/.hxo/xollm.pid`.
- When a managed `xollm serve` has been unloaded due to idle timeout, the next
  turn on that local model transparently re-launches `xollm serve` and waits
  for `GET /v1/models` before sending the request.
- If an external server (not started by Hxo) is already listening on
  `127.0.0.1:<port>`, Hxo never kills it; probing `/v1/models` continues to work
  for unmanaged local models, and managed auto-start refuses to collide with the
  occupied port.
