# Public preview endpoints

`POST /api/hypothesize` accepts JSON `{initial, observations}` (maximum 48,000 UTF-8 bytes). No caller token is required or read. The endpoint only proposes hypotheses and possible probes; both `LIVE_HYPOTHESES_ONLY` and `REPLAY` return `verified: false`. A browser re-probe is still required for independent confirmation. Responses are not cacheable.

`POST /api/repair` accepts `application/json` with exactly `{kind, evidence: {nodes, findings}, task}`. `kind` is `"form"`, `"modal"`, or `"generic"`. `nodes` is an array of records with unique, nonblank `selector` strings (maximum 512 UTF-16 code units) and optional bounded semantic observations such as `tag`, `role`, `text`, `name`, and `purposes`. `findings` is an array of exact `{check, target}` records; `check` is a nonblank string up to 96 code units and `target` is an exact `nodes[].selector`. `task` is a bounded object, a nonblank string up to 1,024 code units, or `null` when no task was observed. Both arrays may be empty. Send only synthetic, non-personal observations; do not send markup, page input values, URLs, or credentials.

The request is capped at 16,000 UTF-8 bytes (raw when supplied unparsed and after serialization) with at most 12,000 for `evidence`. There are at most 64 node rows and 64 findings. Evidence and structured task metadata are bounded to 1,024 JSON values, five nesting levels below their root, 32 keys per object and 32 elements per nested array (64 for direct child arrays), and 1,024 code units per string. Unsupported request shapes are rejected before Redis or the model.

A successful response is `{mode: "LIVE_REPAIR_PROPOSAL", proposal: {operations}, verified: false, budget: [{globalBefore, globalAfter, ipBefore, ipAfter}]}`. `operations` contains at most 16 exact `{op, target, related, value}` records. `target` is a string; `related` and `value` are strings or `null`, and all four keys are required. Every selector argument must equal a `nodes[].selector` verbatim. No code or free-form edits are accepted.

| `op` | `target` | `related` | `value` |
| --- | --- | --- | --- |
| `setAccessibleName` | control | Naming source selector or `null` | Exact observed `nodes[].text`, `name`, or `accessibleName` (nonblank, at most 512 code units, no angle brackets or control characters). If a naming source is supplied, use its observed name/text or `null`. |
| `linkLabel` | control | label selector | `null` |
| `markInvalidAndDescribe` | field | error message selector | `null` |
| `focusFirstInvalidOnSubmit` | form | `null` | `null` |
| `setExpanded` | disclosure trigger | controlled node selector | `null` |
| `setPressed` | toggle button | controlled checkbox selector | `null` |
| `makeLiveRegion` | region | `null` | `"polite"` or `"assertive"` |
| `dialogize` | dialog container | opener selector | title selector |
| `makeKeyboardOperable` | control | `null` | `null` |

An empty `operations` array is a successful abstention, not a repair. Invalid provider output (including JSON with duplicate keys or over 8,192 UTF-8 bytes) returns `503 MODEL_SCHEMA` with the admitted budget receipt; none of the invalid output is returned. The endpoint neither applies nor verifies proposals and has no server-side repair replay. The local `makeRepairProvider({env, reserve, fetcher, onResponse})` accepts the same request and resolves to `{operations}`; supply the shared local slot reservation. `onResponse({status, model})` fires after schema and evidence validation, including for abstentions. It is not browser proof.

## Live admission

- Deploy behind Vercel with its [system environment variables](https://vercel.com/docs/environment-variables/system-environment-variables) exposed. Only Vercel's [`x-vercel-forwarded-for`](https://vercel.com/docs/headers/request-headers#x-vercel-forwarded-for) is accepted; no generic forwarding header or socket fallback. A missing, ambiguous, or invalid IP rejects the request before model access.
- Server credentials: `FIXPROOF_MODEL_API_KEY`, `FIXPROOF_MODEL_ID`, optional `FIXPROOF_MODEL_BASE_URL`; plus a write-capable Redis HTTPS REST URL/token pair. Supported pairs in precedence order: `FIXPROOF_BUDGET_REDIS_URL` / `FIXPROOF_BUDGET_REDIS_TOKEN`, [`UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`](https://upstash.com/docs/redis/howto/connect-with-upstash-redis), [`KV_REST_API_URL` / `KV_REST_API_TOKEN`](https://vercel.com/marketplace/upstash/upstash-kv). A partially set higher-priority pair fails closed rather than falling back or mixing credentials.
- One Redis `EVAL` reserves against the **same 60 total and 5 per normalized IP per UTC day** for both endpoints before each model attempt, including hypothesis retries. It debits both counters or neither on quota denial. An uncertain reservation is never refunded or retried by the endpoint. Use the same Redis database and IP-key secret across all deployments that share the budget. Do not use a store that evicts budget keys under pressure.
- `budget` contains only admitted attempts. The four numbers are returned by the same atomic script that updates the counters; no IP or key identifier is included. Live hypothesis successes can include receipts for multiple attempts; replay is unchanged and carries none. A repair failure after known admission still includes its receipt.
- Redis sees an HMAC of the canonical IP and UTC day, never the original IP. Configure a stable independent `FIXPROOF_BUDGET_IP_SECRET` to avoid changing per-IP keys when rotating credentials; by default the Redis write token is the HMAC secret. Keep that secret stable across concurrently active deployments. Keys expire after the following UTC day; the next day's counters start at midnight regardless of expiry.
- With no matching replay, quota denial is `429` (`MODEL_BUDGET_EXHAUSTED`); missing live prerequisites or ambiguous Redis responses are `503`. There is no in-process or unmetered live fallback.

## Bundled replay contract (optional)

When live is unavailable and the request still has a trusted IP, the server may serve an **exact-match recording**, without any additional Redis or model call. This is not a mock, a new live result, or a confirmed finding. Missing files, input mismatches, and invalid records keep the original unavailable status.

Only the authorized recorder should populate `api/_data/hypothesis-replay.v1.json`; no placeholder is shipped. The UTF-8 JSON object has `version: 1` and a `records` array (at most 200 records / 1 MB total), with these fields per record:

| Field | Value |
| --- | --- |
| `source` | `LIVE_HYPOTHESES_ONLY` after an actual successful live model call |
| `requestSha256` | lowercase hex SHA-256 of the UTF-8 `JSON.stringify([getEvidence(raw), rubricText])` using the same core and exact `RUBRIC.md` bytes as the deployment |
| `model` | actual recorded provider model ID |
| `recordedAt` | original UTC time in `Date.toISOString()` format |
| `output` | actual validated `{hypotheses, steps}` as received from the live execution; not a transcription, fixture, or invented result |

Keep one record per digest. The server re-validates the recorded packet against the requested evidence and returns `mode: 'REPLAY'` and `replay: {model, recordedAt}`. Provenance depends on the trusted, build-time capture process; the file format alone cannot prove an upstream call took place. Do not package credentials, IPs, prompts, request bodies, or logs. When a real recording is available, verify it is in the function bundle, not in `dist`; if tracing misses it, add the artifact to the function's `includeFiles` alongside `RUBRIC.md`.
