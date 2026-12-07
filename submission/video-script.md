# FixProof video script — review only

Target cut: **2:37**. English narration, generated with an AI voice. Put `AI-generated narration` on the opening card as well as in the spoken disclosure. Add English captions; keep plain-language status labels next to visible focus changes. Local review cut only; no uploads. The public dialog gets one live take after 09:05 KST on December 7.

## 0:00–0:12 — Title and the proof standard

**Screen:** FixProof, `FREEZE 204dd8b`, and `AI-generated narration`. Show the focus indicator on the synthetic form.

**VO:** “I'm Hyongsop Kim. This narration uses an AI-generated voice. FixProof tests repairs with keyboard tasks on synthetic pages. Failed patches roll back.”

## 0:12–0:55 — Development form: failure, rollback, retry

**Screen:** Briefly show the local `FREEZE 204dd8b` page as context, not as verification. Then show clearly marked excerpts from the same saved protected Preview run: attempt 1 `FORM_FOCUS_NOT_RESTORED` and restored original fixture; attempt 2 `focusFirstInvalidOnSubmit`, focus back on the email field, and the recorded verified keyboard outcome. Keep the original evidence excerpts visually distinct from the app UI. Do not reenact either attempt.

**Evidence source:** `saved evidence · 2026-12-05 run` — one protected Preview run (`dpl_D92au`, `204dd8b`) on a development fixture. The on-screen excerpts are from the saved browser test log, not original video, a fresh model call, or a composite of separate runs.

**VO:** “I chose keyboard completion as the test. This is a development fixture, not a blind test. The first patch links the label and error message but leaves focus in the wrong place. FixProof rolls it back. The model gets the failure reason and adds focus restoration on one retry. Again, this is a development fixture, not a blind test. In this one observed Preview run, the browser test corrected the field and submitted by keyboard.”

## 0:55–1:33 — Public app: dialog

**Screen:** Show the public app URL in a signed-out browser. Select the dialog fixture. Show diff and approval, then Enter, Shift+Tab, Tab, Escape, and focus returning to the opening button. Hold on the verified status. If a later take fails, label it as such; don't substitute a mock or replay for a live run.

**VO:** “On the public app, the browser test opened the dialog by keyboard, checked that Tab and Shift-Tab stayed inside, and confirmed that Escape returned focus to the opening button. All three pages returned live hypotheses, but only one of the two eligible repairs passed: this dialog. The public form did not complete verification.”

## 1:33–2:18 — Evaluation card

**Screen:** Keep development and independent rows visually distinct without relying on color. Show development 11/16; renamed development 11/16; held-out v2 8/24 (3 clean-control false positives, 3 ground-truth-matched pairs, 0 tasks recovered); blind Kimi 2/12; blind v3 4/24 (2 clean-control false positives, 1 ground-truth-matched pair, 1 task recovered). Footer: `Held-out exact detections: rules only = rules + agent`. Note that clean-control false positives are raw rules-stage detections, not model-confirmed findings, and that one of the three v2 pairs came from a partially verified page. Do not show an axe score or the broader v3 pair count.

**VO:** “The development set scored eleven out of sixteen. Held-out v2 scored eight out of twenty-four. Blind Kimi scored two out of twelve, and blind v3 scored four out of twenty-four. I am not claiming the model finds more defects. Adding the agent did not improve exact detections. Held-out v2 recovered no keyboard tasks. Blind v3 recovered one.”

## 2:18–2:37 — Scope and next step

**Screen:** `Synthetic fixtures only · browser evidence, not a conformance claim`. End on the public app URL. Keep the last title readable while the narration ends.

**VO:** “This doesn't show that FixProof can repair unfamiliar sites. It shows how we test a proposed patch and roll it back if it fails. Next: more independent fixtures, a comparable axe baseline, and manual screen-reader checks.”
