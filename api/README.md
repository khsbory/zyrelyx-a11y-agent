# Public preview endpoints

`POST /api/hypothesize` accepts JSON `{initial, observations}` (maximum 48,000 UTF-8 bytes). No caller token is required or read. The endpoint only proposes hypotheses and possible probes; both `LIVE_HYPOTHESES_ONLY` and `REPLAY` return `verified: false`. A browser re-probe is still required for independent confirmation. Responses are not cacheable.

`POST /api/repair` accepts an exact JSON object `{kind, candidates, evidence}`. For `kind: "form"`, offer `"form-name-validation"`, `"none"`, or both; for `kind: "modal"`, offer `"modal-name-focus"`, `"none"`, or both. Duplicates and extra top-level fields are rejected. Evidence is a plain JSON object (up to 12,000 UTF-8 bytes after serialization, 256 nodes, five levels below the root, 32 members per object or array, and 1,024 UTF-16 code units per string). Raw JSON text is limited to 16,000 bytes when supplied unparsed. Send only synthetic, non-personal evidence.

A successful repair response is `{mode: "LIVE_REPAIR_PROPOSAL", proposal: {recipe}, verified: false, budget: [{globalBefore, globalAfter, ipBefore, ipAfter}]}`. An offered `"none"` is an abstention, not a repair. The endpoint neither applies nor verifies changes and has no server-side replay. The local helper `makeRepairProvider({env, reserve, fetcher, onResponse})` takes the same request and resolves to `{recipe}`; inject the shared local slot reservation. The optional `onResponse({status, model})` reports upstream transport metadata, not a validated proposal or browser proof.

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
