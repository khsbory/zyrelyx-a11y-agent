# FixProof

M0 is a local, read-only accessibility collector. It uses five synthetic pages in a fixed, same-origin iframe, with no arbitrary URL entry, model calls, upload, or deployment. The browser UI collects a snapshot; Chromium drives the recorded interaction scenarios. Results are computed names, roles, attributes, text changes and focus, not screen-reader speech or a WCAG conformance claim.

## Reproduce

With Node and Git installed: `npm ci`, `npx playwright install chromium`, `npm run build`, `npm test`, `npm run eval`. The evaluator writes fresh `evidence/eval-*.jsonl` with per-action observations, axe violation IDs, impacts, targets and summaries, matched metrics, runtime file hashes and an explicit completion record. It refuses to score a manifest that differs from its first committed version. It only allows loopback-origin browser requests. The `control` uses all four scenario families. Human validation of apparent live announcements and patch verification are not part of M0: `verified: null` means not run.

The axe-only baseline maps only `label` on `#email` and `aria-dialog-name` on `#preferences` to their matching seeded defect IDs. Unmapped axe signals remain in raw JSONL; they are neither credited as detections nor equated with false positives, since general axe findings are not necessarily covered by this corpus. Axe is not itself ground truth. The fixture-specific behavioral contracts are not general-purpose proof of accessibility.

## Dependencies and provenance

- [axe-core](https://github.com/dequelabs/axe-core): rule-based first-pass signals.
- [dom-accessibility-api](https://github.com/eps1lon/dom-accessibility-api): computed accessible names, descriptions and roles.
- [Playwright](https://github.com/microsoft/playwright): Chromium interaction driver.
- [esbuild](https://github.com/evanw/esbuild): local browser-module bundling.

All application and fixture source was newly written for this project. Model classification, patching, verification, request caps and deployment are not included in M0.
