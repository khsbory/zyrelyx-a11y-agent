# FixProof

FixProof collects accessibility evidence using computed names, roles, attributes, DOM mutations and browser focus. The UI uses bundled synthetic pages in a same-origin iframe; there is no arbitrary URL entry. The local evaluator enumerates actionable controls from the DOM; it does not know fixture IDs, expected messages or answers. Observations are not screen-reader speech or a WCAG conformance claim.

## Reproduce

With Node and Git installed: `npm ci`, `npx playwright install chromium`, `npm run build`, `npm test`, `npm run eval`. The evaluator writes fresh `evidence/eval-*.jsonl` with per-action observations, axe violation IDs, impacts, targets and summaries, matched metrics, runtime file hashes and an explicit completion record. It refuses to score a manifest that differs from its first committed version. It only allows loopback-origin browser requests. The `control` uses all four scenario families. Human validation of apparent live announcements and patch verification are not part of M0: `verified: null` means not run.

### External benchmark manifest

`npm run eval -- --fixtures PATH_TO_FIXTURES --manifest PATH_TO_ANSWERS.json --out ABSOLUTE_OUTSIDE_WORKTREE.jsonl` runs trusted synthetic files supplied by the scorer. The output must be a new file in an existing folder outside the repository. Manifest v2 fields: `version: 2`, `pages` (case ID → `{fixture, defects, axeMap?}`), `fixture` (relative `.html` path), `defects` (array of `{check, target}`), optional `axeMap` (array of `{rule, target, check}`). `target` is the exact CSS selector reported by the collector. Use the [full protocol and a JSON example](BENCHMARK.md).

Checks: `field-name` (input-like control lacks a name), `control-name` (button/link lacks a usable name or has only icon symbols), `meaningless-name` (generic text), `expanded-state`, `pressed-state`, `keyboard-toggle`, `status-live`, `status-hidden`, `dialog-name`, `dialog-entry`, `dialog-trap`, `dialog-return`, `error-focus`, `error-description`, `invalid-state`. `status-update` is reserved for expected-but-absent updates and is not detected without observable evidence. The bundled 16 defects are **development only**; their results must not be represented as held-out performance. Axe matches use a separate rule-and-target map; unmapped axe signals remain in JSONL. The expanded rules are bounded heuristics, not accessibility conformance. The original clean fixture had one unseeded issue (its filter result had no live-region semantics); M1.5 repairs that specific control markup, not the detector, and keeps the original 16 defect labels frozen. Development reports count unmatched findings separately from preregistered hits.

## Dependencies and provenance

- [axe-core](https://github.com/dequelabs/axe-core): rule-based first-pass signals.
- [dom-accessibility-api](https://github.com/eps1lon/dom-accessibility-api): computed accessible names, descriptions and roles.
- [Playwright](https://github.com/microsoft/playwright): Chromium interaction driver.
- [esbuild](https://github.com/evanw/esbuild): local browser-module bundling.

All application and fixture source was newly written for this project.

## M1 mock repair

Run `npm run demo` to collect and verify one supported minimal repair in Chromium. The UI starts from a fresh bundled fixture, tags the proposal **MOCK**, and validates severity 1–4 and the exact one-attribute edit against its response schema and local scope guard. `verified` means the original node is still present, computes the proposed accessible name, and passes the same scan without a new generic finding. The UI will not run an unrecognized patch, arbitrary code, or a user-supplied URL. Rejected or unavailable model responses are never marked verified. Mock results are not part of `npm run eval` and are not benchmark evidence. The demo JSONL also records a shell-only accessibility check; it is not a manual screen-reader test.

The mock UI does not call a model. Separately, the protected live Preview uses server-side credentials and shared Redis limits. A mock trace must never be labeled a replay of a live result.

## M2 local evidence-first agent

- `npm run eval` is rules-only plus the axe baseline. `npm run eval -- --agent mock` runs the mock side by side as a wiring smoke test, not final accuracy. The judge may append `--agent live` to the same CLI after configuring the authorized server-side model and spend gate. Do not send a sensitive fixture to a model; the mode sends a bounded projection of its observations, never the expected answers. The rubric is [RUBRIC.md](RUBRIC.md).
- The adapter accepts OpenAI-compatible structured chat output and reserves a UTC daily slot before each model attempt. `/api/hypothesize` proposes hypotheses and `/api/repair` proposes bounded operations; neither endpoint verifies a repair. The protected Preview shares Redis limits across both endpoints. See [server protocol and configuration](api/README.md). No key belongs in browser code.
- `npm run build && node scripts/task-proof.mjs` is a separate fixture-only mock smoke: literal evidence citation, independent re-probe, reviewable unified diff, before/after semantics, and Chromium keyboard traversal through form error, correction, and accepted synthetic submission. Results from this fixture do not enter the fixed development or holdout scores. The general benchmark currently scores discovery separately; unsupported fixes are not awarded `verified` or task recovery. The proof adapter is deliberately limited to one form task; it does not generalize patching to arbitrary pages or perform any real-site write.

## M2.5 generalized repair evaluation

- External scoring: append `--agent live --repair live` to the external benchmark command. Only use scorer-authored, trusted synthetic fixture code, with no answers or sensitive data embedded in HTML, attributes or scripts. The manifest stays outside the browser. A same-origin scripted fixture is not an adversarial sandbox. Use only the approved live launcher for model credentials.
- Build a renamed and reworded development copy with `node scripts/generate-variation.mjs ABSOLUTE_NEW_DIRECTORY_OUTSIDE_REPO`. Score that directory separately using its generated `fixtures/` and `manifest.json`. The frozen original fixtures and labels remain unchanged.
- The model proposes allowlisted functions and exact selectors from evidence. A detached DOM preview produces HTML changes and declarative behavior calls. The browser tests the proposed edits on a fresh fixture, checks real keyboard transitions, and rejects regressions. The form proof is a local validation/submission simulation, not a backend transaction. Complex or ambiguous forms and dialogs can remain unsupported; generic operations are not automatically counted as successful tasks. No production page is mutated.
- Count distinct recovered tasks separately from verified `(check, target)` pairs. The retired fixture-specific G1 repairs are not benchmark evidence.
