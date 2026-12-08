# AI provider intake and Poe routing

## Supported routes and fixed model authority

The server exposes authenticated help text at `POST /api/help-chat`, audio
conversations at `POST /api/conversations/:id/messages`, and image generation at
`POST /api/generate-image`. Audio uses `gpt-4o-mini-transcribe` for incoming
speech and `gpt-audio` for streamed responses. Image generation uses
`gpt-image-1`. The separate legacy text-chat registration is intentionally not
mounted because audio owns the conversation-message URL.

Poe is restricted to one code-owned registry containing exactly
`Gemini-3.1-Pro` and `Claude-Sonnet-4.5`. The registry is the sole source for
enabled routes, capabilities, model selection, limits, approved data use,
evidence, and failure policy. Runtime environment variables, browser model
preferences, saved values, and provider responses cannot add IDs, routes, or
capabilities. Each Poe request repeats authorization immediately before the
Chat Completions transport. Unknown, disabled, or incompatible choices fail
locally without provider traffic.

The Poe help-chat request uses `model`, bounded `messages`, `stream: true`, and
`max_tokens: 512`. Scanner requests use `model`, the server-cropped
image/text `messages`, bounded `max_tokens`, and
`extra_body: { web_search: false }`; they do not send `response_format`.

| Model | Enabled routes | Verified capabilities | Data sent |
| --- | --- | --- | --- |
| `Gemini-3.1-Pro` | Help chat | Text input/output and streaming; image input remains unknown and is disabled | Bounded help messages and public approved help content |
| `Claude-Sonnet-4.5` | Help chat, label scan, session scan | Text input/output, streaming, and image input | Help content, or authorized server-cropped label images only |

Both use `https://api.poe.com/v1/chat/completions`. Poe's full model catalogue is
not queried during startup, health, administration, setup, probing, refresh, or
inference. `POE_API_KEY_001` is the only Poe environment setting; endpoint and
capability overrides are not supported.

## Help-chat primary and fallback

`POST /api/help-chat` retains its existing authentication, approved-user,
same-origin/rate protections, message validation, app-owned help source, and SSE
response contract. Help history is bounded before either provider receives it.
Poe is primary. The only fallback is a separate lazy, server-only Replit AI
Integration text adapter using the fixed `gpt-4o-mini` model and the managed
`AI_INTEGRATIONS_OPENAI_API_KEY` and `AI_INTEGRATIONS_OPENAI_BASE_URL`
configuration. Its endpoint is the configured Replit-managed base URL followed
by `/chat/completions`; it sends only the fixed `model`, bounded `messages`,
`stream: true`, and `max_tokens: 512`, with SDK retries disabled. Missing or
invalid managed configuration fails safely; it cannot select a different model
or send a request directly to another provider.

The shared request budget is 20 seconds total, at most four concurrent help
requests, one Poe attempt followed by at most one Replit attempt, 512 output
tokens, 16,000 input characters, 256 KiB of provider response data, and 4,096
stream events. SDK retries are disabled. The single transition to Replit is
allowed only for a confirmed Poe quota/billing response (`402`), unavailable
model (`404`), rate limit (`429`), or provider-unavailable response (`5xx`),
and only before any validated Poe text is emitted. No other error triggers
fallback: local validation or policy rejection, missing configuration,
authentication, cancellation, unsupported capability, unknown model, or an
ambiguous network failure. Once text has begun, failures end the stream with a
stable terminal error; the providers are never mixed and the request never
returns to Poe. Success is reported only after the selected provider's stream
has a completion marker.

The fallback receives only the same bounded help-chat messages and public help
source. It never receives warehouse images, provider credentials, or
provider-specific state. Telemetry stores provider/model, outcome, timing,
token counts when supplied, and a bounded fallback reason, but no prompts,
responses, image bytes, or credentials.

## Scanner contract

Label and session scans continue to use Poe only; there is no Replit vision
fallback. Only authorized, server-cropped image data is sent. The selected
model must have verified image-input support. Image count, decoded input bytes,
prompt size, output tokens, total deadline, response bytes, and retry count are
bounded. Scanner requests pass `extra_body: { web_search: false }` to disable
Poe's default web search so label scans avoid extra search latency and
web-search narration. Poe's documented `response_format` is ignored, so scanner
output is prompted as raw JSON, unwrapped if enclosed in markdown code fences
or surrounding prose/citations around a single JSON object, and locally
validated as a strict `labels` array with exactly one entry per image,
preserving the existing pin ordering and authorization contracts. Scanner calls
may make at most three attempts within a 15-second total deadline, retrying
only confirmed rate-limit responses.

## Admin health and evidence

The owner-only Admin endpoint reports static registry configuration and model
labels. Availability is explicitly `unknown`; configured credentials do not
prove provider availability. Loading the Admin page makes no Poe request, and
there are no paid probe controls.

Capability evidence was reviewed against current Poe Creator API documentation
on 2026-11-07:

- [OpenAI-compatible API](https://creator.poe.com/docs/external-applications/openai-compatible-api)
  documents the Chat Completions endpoint, streaming, model examples, and
  `max_tokens`; it states that `response_format` is ignored.
- [Create Chat Completion](https://creator.poe.com/api-reference/createChatCompletion)
  documents request parameters and multimodal image input.
- [Model reference](https://creator.poe.com/api-reference/listModels) documents
  `Claude-Sonnet-4.5` with text and image input and text output. This is
  documentation evidence only; the application does not call the live
  catalogue endpoint.
- [Replit AI Integrations](https://docs.replit.com/features/integrations/replit-ai-integrations)
  documents the managed OpenAI text model list, including `gpt-4o-mini`, and
  server-side integration configuration. No paid live request was made.

Review the registry when provider documentation or model capabilities change,
when routes or approved data use change, or after a provider incident. No live
provider availability or production deployment is claimed by this document.
