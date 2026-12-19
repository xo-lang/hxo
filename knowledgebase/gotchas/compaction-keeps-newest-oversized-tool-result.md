# Compaction never trimmed the newest tool result, so one huge result broke every request

Observed: 2026-12-19

**Symptom.** A session failed with `LLM HTTP 400 ... prompt is too long:
2466162 tokens > 1000000 maximum` right after "Checkpoint compacted by a
model summary (6489869 -> 5569482 chars, 6 msgs)". Every retry failed the
same way.

**Cause.** An MCP tool (`mcp__xo__check` on a folder where every module
failed to resolve) returned 4.9 MB of JSON diagnostics as one tool result.
Every safeguard protected the most recent messages:

- the stage-1 pruner (`compactor_plugin`, plugins_guard.xo) skips the last
  6 messages (4 when aggressive);
- checkpoint compaction (`checkpoint_compact`, kernel.xo) keeps the last 4
  messages verbatim (2 on the second overflow retry), and its split never
  separates a `tool_use` from its `tool_result`;
- so the overflow recovery found nothing it was allowed to cut.

Nothing limited a tool result's size when it entered the history.

**Fix.** tool_result_cap.xo. Every tool result is capped when it is added
(`cap_tool_result`, both the parallel and the sequential path in
kernel.xo): over the cap, the whole text goes to
`<session scratch>/tool-results/<tool_use_id>.txt` and the model gets the
head, the tail and that path. Before each model call,
`cap_history_tool_results` cuts any result over the cap anywhere in the
history, which repairs sessions saved before the cap. The cap is
`tool_result_max_tokens` in config (default 25000 tokens, 100000 chars), at
most half of `compact_budget_tokens`.
