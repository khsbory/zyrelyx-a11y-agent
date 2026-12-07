# FixProof

FixProof puts AI-proposed accessibility repairs through a verification gate: it repeats keyboard tasks on synthetic pages and rolls back patches that fail. You can review each diff before approval and request one retry using the verifier's failure reason. The retry must pass the same checks.

Submission build: tag FREEZE (204dd8b); later commits are documentation only. Branch post-freeze/tag FREEZE2 is an unadopted experiment (3/24 vs 4/24 on blind v3).

[Try the public FixProof app](https://fixproof-zyrelyx.vercel.app/).

**Hackathon build and open source:** FixProof's core code was written during the December 1–7, 2026 hackathon window. The frozen build declares axe-core 4.14.1 and dom-accessibility-api 0.7.1 as dependencies, and esbuild 0.25.12 and Playwright 1.58.0 as development dependencies; browser tests use Chromium.

## Try it locally

With Node.js and Git installed, check out `FREEZE`, then run:

```sh
npm ci
npx playwright install chromium
npm run build
npm test
npm run eval
npm run demo
```

`npm run eval` writes a fresh JSONL report. `npm run demo` runs a labeled mock repair; it does not call a live model and is not benchmark evidence. The public app includes live guided repair on the bundled form and dialog. It does not accept arbitrary URLs. See `BENCHMARK.md` for the scoring protocol and `api/README.md` for server configuration.

## Results

| Evaluation | Who wrote it and what they knew | Exact detections | Clean-control false positives | Ground-truth-matched repairs | Keyboard tasks recovered |
| --- | --- | ---: | ---: | ---: | ---: |
| Development | Project builder; authored the fixtures for development and knew the tool. | 11/16 | — | — | — |
| Development variation | Renamed and reworded copy of the builder's development fixtures; not an independent blind test. | 11/16 | — | — | — |
| Held-out v2 | Reviewers authored the fixtures after seeing the tool's check names, but not its code. | 8/24 | 3 | 3 pairs | 0 |
| Blind Kimi | Kimi authored the fixtures without prior knowledge of the tool. | 2/12 | — | — | — |
| Blind v3 | Grok and Gemini authored the fixtures without prior knowledge of the tool. | 4/24 | 2 | 1 pair (6 verified pairs in total; 5 were outside the answer key) | 1 |

A dash means no figure is reported here, not zero. A repair pair is an exact check and target; it is not a distinct keyboard task. One of the three ground-truth-matched v2 pairs came from a partially verified page. Clean-control false positives count raw rules-stage detections, not findings confirmed by the model. On held-out v2, the three clean-control false positives came from mistaking a menu for a dialog. Rules alone and rules plus the agent produced the same exact detection scores on every held-out set. Model-directed probes added no detections. There is no comparable mapped baseline to report for the external sets.

The public app returned live hypotheses on 3/3 pages and completed guided repair on 1/2 eligible pages: the dialog passed; the form failed its first repair, and its public retry was not verified. Separately, in one observed run (development fixture, protected Preview), the first form patch failed and rolled back. The model received the reason and added focus restoration on its single retry; the browser test then corrected the field and submitted by keyboard. No newly blocked task was observed in the reported evaluation, which is not a guarantee about other pages.

## Known limitations

Detection on unfamiliar pages was low. The frozen build can mistake a nonmodal menu for a dialog, and it may decline a repair when the target or its label cannot be grounded. Some checks and repair types are unsupported. The public guided flow covers the bundled form and dialog only; the third tested page returned hypotheses without verifying a finding or repair. Browser evidence is not screen-reader speech or a WCAG conformance finding. Form submission is simulated locally. A labeled replay is evidence from a prior run, not a new model result.

## What's next

Report a comparable axe baseline by mapping its findings to the same categories and scoring criteria.

## Withdrawn results

- The original M0 **16/16** was tied to fixture-specific detection logic. It was withdrawn and is not a benchmark result.
- The early G1 repair demonstration selected fixture-specific repair recipes. Those repair results were withdrawn and are not evidence of general repair performance.
