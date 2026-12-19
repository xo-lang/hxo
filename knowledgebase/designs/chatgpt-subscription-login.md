# ChatGPT subscription login: provider `chatgpt`

Status: Built (2026-12-19). The owner signed in and used it on a live
account the same day.
Code: `chatgpt_login.xo`, `build_chatgpt_payload` in `llm_gpt.xo`, the
LLM bridge in `plugins_llm.xo`; tests: `chatgpt_login_test.xo`.

## Context

Every provider took an API key. A ChatGPT Plus or Pro subscription can
pay for an agent's requests instead, through OpenAI's token sharing for
coding agents. hxo copies opencode's way of doing it
(`packages/core/src/plugin/provider/chatgpt.ts` in anomalyco/opencode,
read 2026-12-19). opencode used to sign in the way the Codex CLI does
(Codex's client id, `chatgpt.com/backend-api/codex`) and moved off that.

## Decision

### Sign-in (`/login chatgpt`)

- PKCE in the browser: `https://auth.openai.com/api/accounts/authorize`
  with `client_id=dynamic_agent_client`, `agent_name_hint=hxo`, a stable
  `ext_agent_host_id` (`urn:uuid:...`, kept in the auth file), scope
  `openid profile email offline_access resource.invoke
  chatgpt.tokens.use.direct`, `resource=https://api.openai.com/v1`, state,
  nonce, S256.
- On a first sign-in OpenAI registers a client for this user and sends its
  id back as `client_id` on the redirect. Later sign-ins and every refresh
  use that id. A client takes only its own ChatGPT account, so
  `/logout chatgpt` forgets it, and the next sign-in can use another
  account.
- The redirect goes to a one-time listener on `127.0.0.1:<random port>/auth/callback`,
  run by whichever process runs the session's commands (the daemon, or a
  solo terminal). The command answers at once with the address. The
  sign-in finishes in the background and sends the session a `login` event,
  which the terminal and the Web UI show as a note.
- If the browser runs on another computer (a phone on the hub), the
  redirect cannot load. Paste its address with `/login chatgpt <address>`.
  The state must match the waiting sign-in.
- Token exchange: a form POST to `https://auth.openai.com/api/accounts/oauth/token`
  (`grant_type=authorization_code`, `client_id`, `code`, `code_verifier`,
  `redirect_uri`, `resource`). The answer must include
  `chatgpt.tokens.use.direct` in `scope` (the user may refuse token
  sharing) and an ID token whose nonce and audience match. hxo reads the
  ID token's claims without checking its signature: it came straight from
  the token endpoint over TLS. opencode checks it against the JWKS.
- The tokens are saved to `~/.hxo/chatgpt-auth.json` (mode 600): client_id,
  access_token, refresh_token, expires_ms, email, scope, host_id.

### Requests

- Wire format `chatgpt`: the public Responses API at
  `https://api.openai.com/v1/responses`, with the access token as
  `Authorization: Bearer`. It does not use `chatgpt.com/backend-api/codex`.
  The payload follows OpenAI's rules (`build_gpt_payload`) with these
  differences: `store: false`, no `previous_response_id`, and no reasoning
  items sent back (with nothing stored, a reasoning item without its id
  would point at nothing). It also sends the headers opencode sends:
  `session-id`, `thread-id`, `x-client-request-id` (the session key; ChatGPT
  keys its prompt cache on `session-id`).
- No native compaction: opencode notes that token sharing does not support
  `/responses/compact`, so hxo summarizes instead.
- gzip request bodies: uncompressed bodies over about 1 MiB are refused.
  opencode sends zstd, which hxo's std lacks. A refused gzip body falls back
  to uncompressed (`should_retry_uncompressed`).
- The LLM bridge (`run_llm_bridge`) adds the token to each `chatgpt`
  request. It refreshes the token when it expires within 5 minutes, and
  once more after a 401. A refresh is a form POST to the same token URL
  (`grant_type=refresh_token`, `client_id`, `refresh_token`, `resource`),
  under a lock, because OpenAI rotates the refresh token.
  `invalid_grant` means the sign-in is gone, and the error says to run
  `/login chatgpt` again.
- Models: `GET /v1/models` with the token answers
  `{"models": [{"slug", "visibility", "supported_in_api", ...}]}`. hxo keeps
  each model that is `visibility: "list"` with `supported_in_api: true`.
  After sign-in, a session model the account lacks becomes the account's
  first model. The preset's list is opencode's fallback list. Each model's
  `context_window` sets its compaction limit (90% of it); see
  [model-switch-confirm.md](model-switch-confirm.md).
- Signed in counts as logged in: `/model` lists another provider's models
  only for providers with credentials (`preset_has_credentials`). Provider
  `chatgpt` has no key, so `HxoConfig.chatgpt_signed_in` (never saved)
  stands in for one. It is read from the auth file at startup and again
  before `/model`, `/login` and `/logout`, `GET /models` and `GET /health`
  (the Web UI's model menu): a terminal and the daemon are separate
  processes, and either may have signed in since the other started. Without
  it, a session that started on another provider showed no ChatGPT models
  after a restart, though the sign-in was still saved (found 2026-12-19).

## Turned down

- Codex's client id against `chatgpt.com/backend-api/codex`: that client
  belongs to the Codex CLI. opencode left it for token sharing.
- Device-code sign-in (`/api/accounts/deviceauth/*`, Codex's headless
  flow): it belongs to Codex's client too. Pasting the redirect address
  covers a browser on another computer.

## Open

- Cost: `/cost` prices these models as the API would. A subscription pays
  nothing per token (opencode shows no cost).
- Errors with codes `subscription_sharing_*` (usage limit, not eligible)
  should not be retried. They are not singled out yet.
