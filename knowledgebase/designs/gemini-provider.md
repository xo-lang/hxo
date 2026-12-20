# Provider gemini: Google's Gemini API through its OpenAI-compatible endpoint

Status: Built (live check against the API pending a key)

**Shape.** Preset `gemini` (alias `google`, llm_gemini.xo): URL
`https://generativelanguage.googleapis.com/v1beta/openai`, wire format
`openai` (Chat Completions, already used for other servers), an AI Studio
API key in `GEMINI_API_KEY` sent as the bearer token. Default model
`gemini-4-carbon`; `gemini-helium` and `gemini-3.8-flash` listed, and
`/models` gives the account's own list. Context 1,048,576 tokens, output
65,536, compaction at 900K.

**Rules Gemini adds** (Google's docs, aistudio.google.com/docs/openai and
/docs/thought-signatures, read 2026-12-19):

- Gemini 3 and 4 answer 4xx when a function call's thought signature is not
  sent back. The docs do not show where the OpenAI-compatible endpoint puts
  it, so hxo keeps whatever Google sends beside a tool call (`extra_content`)
  verbatim: on `ToolUse.extra_json`, through the LLM service's JSON, on the
  stored `tool_use` block, and back on that call in the next request. It is
  sent only to Gemini, and dropped before an Anthropic request (which refuses
  unknown fields), so `/model` can switch either way.
- `reasoning_effort`: low, medium and high everywhere; xhigh only on
  gemini-4-neon, gemini-helium and gemini-4-hydrogen (else high, as is
  hxo's max); minimal only on gemini-helium; reasoning cannot be off on
  Gemini 3 or 4 (off sends low).
- No `temperature` or `seed`: Google advises keeping Gemini 3's default
  temperature, and documents neither field for this endpoint.

**Billing.** A Gemini API key bills to its Cloud project's billing account
through a prepaid Gemini API balance bought in AI Studio. The Google Cloud
Welcome credit and the $300 Free Trial do not pay for Gemini API usage
(accounts opened after March 2, 2026). Pricing in telemetry_cost.xo.

**Turned down.**
- The native `generateContent` API: a new wire format (request, response and
  stream parsers) for no gain the compatible endpoint lacks today.
- Vertex AI: it needs OAuth (gcloud credentials or a service account), not a
  key; a later provider if Cloud credits must pay.

**Still to confirm live:** where the signature appears (expected
`extra_content.google.thought_signature`), whether thinking summaries come
back, and the cached-token usage field.
