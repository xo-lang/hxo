# Provider vertex: Gemini on Vertex AI, paid from Google Cloud billing

Status: Built and verified live against Vertex AI (`google/gemini-4-carbon`, 2-turn tool call)

**Why.** Gemini API usage through an AI Studio key (preset `gemini`) is paid
from an AI Studio prepaid balance; Google Cloud credits, including the $300
free trial, do not apply to it. Vertex AI usage is billed to a Cloud billing
account, so the credits do pay for Gemini there. They do not pay for
partner models on Vertex (Claude and other "model as a service" APIs).
Source: docs.cloud.google.com/free, read 2026-12-19.

**Shape.** Preset `vertex` (aliases `vertex-ai`, `gcp`, llm_gemini.xo):
Vertex's OpenAI-compatible endpoint
`https://aiplatform.googleapis.com/v1/projects/${GOOGLE_CLOUD_PROJECT}/locations/global/endpoints/openapi`,
wire format `openai`, models named `google/<id>`. The endpoint has no
`/models` list, so discovery is off (`models_endpoint: ""`). Gemini models
there take the same rules as preset `gemini` (thought signatures, effort
levels, no temperature or seed): `is_gemini_cfg` is true for a Vertex URL
when the model, without its `google/` prefix, starts with `gemini`.

**Credential: `api_key_command`.** Vertex wants an OAuth access token, which
lasts an hour. A config key (and preset field) `api_key_command` names a
command whose output is the bearer token; the vertex preset sets
`gcloud auth print-access-token`. The LLM bridge (run_llm_bridge,
plugins_llm.xo) runs it before a request, reuses the token for 5 minutes
(KEY_COMMAND_TTL_MS; gcloud returns its own cached token until near expiry,
so a short reuse never sends one about to lapse), and runs it again once
after a 401. Runs are serialized by one lock per process. The command runs under `sh -c` (`cmd /c` on Windows) and inherits the config's
`env` (when not already set in the shell), so setting `CLOUDSDK_CORE_ACCOUNT`
in `env` selects a non-active gcloud account without disturbing other providers
or `api_key_command`. You can also override `api_key_command` directly, e.g.
`gcloud auth print-access-token you@example.com`.

**Project & `/login vertex`.** `${NAME}` placeholders in `llm_url` are filled by
resolve_api_key (main.xo) from the shell's environment, else the config's
`env`. A placeholder still there at request time fails the request with the
variable's name instead of sending it. `/login vertex [project] [account]`
(or interactive `/login vertex`) auto-detects or prompts for
`GOOGLE_CLOUD_PROJECT` and `CLOUDSDK_CORE_ACCOUNT` via non-interactive `gcloud`
queries and saves them into `~/.hxo/config.json`'s `env`.

**Not done.** Regions other than `global`; Claude on Vertex (needs the
Anthropic wire format with Vertex's URL shape, and credits do not cover it).
