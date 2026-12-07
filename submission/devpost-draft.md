# FixProof — Devpost draft for supervisor review

**Project name:** FixProof  
**Solo entrant:** Hyongsop Kim  
**Affiliation:** Sejong Cyber University, Department of Artificial Intelligence

**One-line introduction**

FixProof puts AI-proposed accessibility repairs through a verification gate: it repeats keyboard tasks on synthetic pages, rolls back failed patches, and offers one retry using the verifier's feedback.

## Inspiration

I chose keyboard completion as the test. On a form, adding an accessible name is useful, but it doesn't solve the problem if an invalid submission still leaves focus in the wrong place.

## What it does

FixProof observes a synthetic page and asks a live model for a bounded repair proposal. I review the diff before applying it. The browser then rechecks the page and repeats the keyboard task. A failed verification rolls the patch back. The verifier can send the failure reason to the model for one new proposal, which must pass the same checks.

## How I built it

I built the browser collector and verifier with JavaScript, Playwright, and Chromium. The model can propose only allowlisted operations against targets grounded in the observation; it cannot mark its own proposal verified. I used AI agents to help implement and test FixProof. The submitted build is the frozen revision `204dd8b`.

**Hackathon build and open source:** FixProof's core code was written during the December 1–7, 2026 hackathon window. The frozen build declares axe-core 4.14.1 and dom-accessibility-api 0.7.1 as dependencies, and esbuild 0.25.12 and Playwright 1.58.0 as development dependencies; browser tests use Chromium.

## Challenges

The first form proposal in my development demo linked the input label and error message but omitted focus restoration. The keyboard check rejected it. The held-out tests showed a different problem: the detector sometimes mistook a nonmodal menu for a dialog. I kept those misses and false positives in the results rather than choosing a demonstration that hid them.

## Accomplishments

The form retry succeeded in one observed run (development fixture, protected Preview). The first repair failed and rolled back. The model received the failure reason and added focus restoration in its second proposal. After I approved that proposal, the browser test corrected the field and submitted by keyboard. The public app separately verified the dialog task. No newly blocked task was observed in the reported evaluation; that does not establish safety on arbitrary pages.

| Evaluation | Who wrote it and what they knew | Exact detections | Clean-control false positives | Ground-truth-matched repairs | Keyboard tasks recovered |
| --- | --- | ---: | ---: | ---: | ---: |
| Development | Project builder; authored the fixtures for development and knew the tool. | 11/16 | — | — | — |
| Development variation | Renamed and reworded copy of the builder's development fixtures; not an independent blind test. | 11/16 | — | — | — |
| Held-out v2 | Reviewers authored the fixtures after seeing the tool's check names, but not its code. | 8/24 | 3 | 3 pairs | 0 |
| Blind Kimi | Kimi authored the fixtures without prior knowledge of the tool. | 2/12 | — | — | — |
| Blind v3 | Grok and Gemini authored the fixtures without prior knowledge of the tool. | 4/24 | 2 | 1 pair (6 verified pairs in total; 5 were outside the answer key) | 1 |

A dash means no figure is reported here, not zero. One of the three ground-truth-matched v2 pairs came from a partially verified page. Clean-control false positives count raw rules-stage detections, not findings confirmed by the model. The three clean-control false positives in v2 came from mistaking a menu for a dialog. Rules alone and rules plus the agent produced the same exact detection scores on every held-out set; model-directed probes added no detections. The public app returned live hypotheses on 3/3 pages and completed guided repair on 1/2 eligible pages. The dialog passed; the public form did not complete verification. The successful form retry described above was a separate development demonstration.

## What I learned

A plausible diff is not proof of a fix. The baseline, repeated keyboard task, and rollback made it possible to tell the difference. The independent sets also showed how little the development results tell me about detection on unfamiliar pages.

## What's next

I want to reduce menu and dialog confusion, then evaluate on new independently authored fixtures. I also want to pair browser checks with manual screen-reader testing. FixProof is not a conformance checker and does not automatically repair arbitrary sites.

I'll report a comparable axe baseline by mapping its findings to the same categories and scoring criteria.

## How to run

Check out `FREEZE` with Node.js and Git installed. Run `npm ci`, `npx playwright install chromium`, `npm run build`, and `npm test`. Run `npm run eval` for the local benchmark or `npm run demo` for the labeled mock repair. The mock does not call a live model.

- [Public FixProof app](https://fixproof-zyrelyx.vercel.app/)
- Repository: `[REPOSITORY_URL_AFTER_APPROVAL]`
