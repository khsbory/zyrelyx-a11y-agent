# FixProof

FixProof collects accessibility evidence using computed names, roles, attributes, DOM mutations and browser focus. The UI uses bundled synthetic pages in a same-origin iframe; there is no arbitrary URL entry. The local evaluator enumerates actionable controls from the DOM; it does not know fixture IDs, expected messages or answers. Observations are not screen-reader speech or a WCAG conformance claim.

## Reproduce

With Node and Git installed: `npm ci`, `npx playwright install chromium`, `npm run build`, `npm test`, `npm run eval`. The evaluator writes fresh `evidence/eval-*.jsonl` with per-action observations, axe violation IDs, impacts, targets and summaries, matched metrics, runtime file hashes and an explicit completion record. It refuses to score a manifest that differs from its first committed version. It only allows loopback-origin browser requests. The `control` uses all four scenario families. Human validation of apparent live announcements and patch verification are not part of M0: `verified: null` means not run.

### External benchmark manifest

`npm run eval -- --fixtures PATH_TO_FIXTURES --manifest PATH_TO_ANSWERS.json` runs trusted synthetic files supplied by the scorer. Manifest v2 fields: `version: 2`, `pages` (case ID → `{fixture, defects, axeMap?}`), `fixture` (relative `.html` path), `defects` (array of `{check, target}`), optional `axeMap` (array of `{rule, target, check}`). `target` is the exact CSS selector reported by the collector. Use the [full protocol and a JSON example](BENCHMARK.md).

Checks: `field-name`, `meaningless-name`, `expanded-state`, `pressed-state`, `keyboard-toggle`, `status-live`, `status-hidden`, `dialog-name`, `dialog-entry`, `dialog-trap`, `dialog-return`, `error-focus`, `error-description`, `invalid-state`. `status-update` is reserved for labels about an expected-but-absent update and is not detected without observable evidence. The bundled 16 defects are **development only**; their results must not be represented as held-out performance. Axe matches use the scorer's separate exact rule-and-target map; unmapped results remain in JSONL and are not silently treated as hits or false positives.

## Dependencies and provenance

- [axe-core](https://github.com/dequelabs/axe-core): rule-based first-pass signals.
- [dom-accessibility-api](https://github.com/eps1lon/dom-accessibility-api): computed accessible names, descriptions and roles.
- [Playwright](https://github.com/microsoft/playwright): Chromium interaction driver.
- [esbuild](https://github.com/evanw/esbuild): local browser-module bundling.

All application and fixture source was newly written for this project. Model classification, patching, verification, request caps and deployment are not included in M0.
