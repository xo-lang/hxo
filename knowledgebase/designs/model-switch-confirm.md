# Asking before a model switch in a long conversation

Status: Built (2026-12-19). Code: `model_switch.xo`, the
`GET /sessions/{id}/model-switch-check` route in `daemon.xo`, the terminal's
`TuiOverlay.ConfirmModel` (`attach_client.xo`), the plain REPL in
`main.xo`, and `pickModel` in `web/app.js`; tests: `model_switch_test.xo`.

## Context

`/model` keeps the conversation: hxo owns the history and sends all of it
to the new model. A switch late in a long conversation still costs:

- the prompt cache is per model, so the next turn reads the whole
  conversation uncached (for a subscription, a bigger share of its limits);
- a model with a smaller compaction limit (`chatgpt` against `anthropic`)
  compacts it on the next turn, with that model's summary;
- another provider reads none of the earlier thinking (Claude refuses
  unsigned thinking; ChatGPT gets no reasoning back).

## Decision

- Ask before a switch when the conversation is `model_switch_confirm_tokens`
  or more (`HxoConfig`, default 50000, 0 never asks; set in config.json).
  The count is `/context`'s total (`compute_context_breakdown`).
- Any change of model asks, within one provider too: the cache is per model.
  Choosing the current model, `/model save` and `/model refresh` never ask.
- The question says what this switch does: the uncached read; the
  compaction, only when the conversation is over the target's limit
  (`target_compact_budget`); the thinking, only across provider families
  (Anthropic's formats, OpenAI's). Choices: **Switch**, **Compact, then
  switch** (the current model summarizes with `/compact`, which uses its
  native compaction where it has one, then the switch), **Cancel**.
- The server decides (`check_model_switch`) and each client asks:
  - the terminal (attached or self-attached) calls the route, then shows a picker;
  - the Web UI calls it from `pickModel`, then shows `uiDialog` with
    `extraLabel` for the third button;
  - the plain REPL computes it in process and asks on one line.
  A server too old for the route answers 404, and the client switches
  without asking.
- Scripts, `hxo run`, the `POST /model` API itself and scheduled jobs never
  ask.

### ChatGPT context windows

The account's `GET /models` answer gives each model's `context_window`.
hxo keeps them in `SessionStore.model_contexts` and in
`~/.hxo/chatgpt-models.json`, so a later process starts with them.
`with_model_context` (applied in `session_run_cfg` and `run_hxo_turn`) then
sets a ChatGPT session's compaction limit to 90% of its model's window, as
the anthropic preset's 360K of 400K. This replaces any configured
`compact_budget_tokens` for these models. A model with no known window
keeps the preset's 180K.

## Turned down

- Asking only across providers: Opus to Sonnet also re-reads everything uncached.
- A fixed message with only the token count: it does not say whether the
  switch compacts, which is the part that changes the conversation.
