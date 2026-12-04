# FixProof

FixProof collects accessibility evidence using computed names, roles, attributes, DOM mutations and browser focus. The UI uses bundled synthetic pages in a same-origin iframe; there is no arbitrary URL entry. The local evaluator enumerates actionable controls from the DOM; it does not know fixture IDs, expected messages or answers. Observations are not screen-reader speech or a WCAG conformance claim.

## Reproduce

With Node and Git installed: `npm ci`, `npx playwright install chromium`, `npm run build`, `npm test`, `npm run eval`. The evaluator writes fresh `evidence/eval-*.jsonl` with per-action observations, axe violation IDs, impacts, targets and summaries, matched metrics, runtime file hashes and an explicit completion record. It refuses to score a manifest that differs from its first committed version. It only allows loopback-origin browser requests. The `control` uses all four scenario families. Human validation of apparent live announcements and patch verification are not part of M0: `verified: null` means not run.

### External benchmark manifest

`npm run eval -- --fixtures PATH_TO_FIXTURES --manifest PATH_TO_ANSWERS.json` runs trusted synthetic files supplied by the scorer. Manifest v2 fields: `version: 2`, `pages` (case ID → `{fixture, defects, axeMap?}`), `fixture` (relative `.html` path), `defects` (array of `{check, target}`), optional `axeMap` (array of `{rule, target, check}`). `target` is the exact CSS selector reported by the collector. Use the [full protocol and a JSON example](BENCHMARK.md).

Checks: `field-name` (input-like control lacks a name), `control-name` (button/link lacks a usable name or has only icon symbols), `meaningless-name` (generic text), `expanded-state`, `pressed-state`, `keyboard-toggle`, `status-live`, `status-hidden`, `dialog-name`, `dialog-entry`, `dialog-trap`, `dialog-return`, `error-focus`, `error-description`, `invalid-state`. `status-update` is reserved for expected-but-absent updates and is not detected without observable evidence. The bundled 16 defects are **development only**; their results must not be represented as held-out performance. Axe matches use a separate rule-and-target map; unmapped axe signals remain in JSONL. The expanded rules are bounded heuristics, not accessibility conformance. The original clean fixture had one unseeded issue (its filter result had no live-region semantics); M1.5 repairs that specific control markup, not the detector, and keeps the original 16 defect labels frozen. Development reports count unmatched findings separately from preregistered hits.

## Dependencies and provenance

- [axe-core](https://github.com/dequelabs/axe-core): rule-based first-pass signals.
- [dom-accessibility-api](https://github.com/eps1lon/dom-accessibility-api): computed accessible names, descriptions and roles.
- [Playwright](https://github.com/microsoft/playwright): Chromium interaction driver.
- [esbuild](https://github.com/evanw/esbuild): local browser-module bundling.

All application and fixture source was newly written for this project.

## M1 mock repair

Run `npm run demo` to collect and verify one supported minimal repair in Chromium. The UI starts from a fresh bundled fixture, tags the proposal **MOCK**, and validates severity 1–4 and the exact one-attribute edit against its response schema and local scope guard. `verified` means the original node is still present, computes the proposed accessible name, and passes the same scan without a new generic finding. The UI will not run an unrecognized patch, arbitrary code, or a user-supplied URL. Rejected or unavailable model responses are never marked verified. Mock results are not part of `npm run eval` and are not benchmark evidence. The demo JSONL also records a shell-only accessibility check; it is not a manual screen-reader test.

The Vercel preview contains no secrets or network model client. Reserved names for Vercel Functions are `FIXPROOF_MODEL_API_KEY`, `FIXPROOF_MODEL_ID`, and `FIXPROOF_DAILY_CALL_LIMIT`; leave these unset for this preview. The status function fails closed and makes no model calls. No live provider, daily serverless counter, or live-run replay is active. A mock trace must never be labeled a replay of a live result.
