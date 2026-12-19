# auth.openai.com answers 400 to any authorize request from curl

Observed: 2026-12-19

## Symptom

`curl` of a sign-in address built by `chatgpt_authorize_url` answers
`400 {"error": {"code": "invalid_authorize_request"}}`. That looks like a
wrong parameter.

## Cause

Every authorize request without a browser gets this answer. It is not a
sign that a parameter is wrong. Codex's own long-standing address
(`/oauth/authorize?client_id=app_EMoamEEZ73f0CkXaXp7hrann&...`) and
opencode's exact parameters get the same 400 from curl.

## Fix

Don't check the authorize parameters with curl. Check them with a real
sign-in in a browser (`/login chatgpt`). The unit tests in
`chatgpt_login_test.xo` cover the address's shape.
