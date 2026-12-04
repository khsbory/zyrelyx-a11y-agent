## Benchmark (M0.5)

- **Development:** `npm run eval` collects the five bundled fixtures under `/fixtures/` and scores against `development-manifest.json`. It refuses to run unless the manifest matches its first Git registration commit (line endings excepted). The 16 defect labels and defective fixtures remain unchanged. In M1.5, the non-scored control markup gained `role="status"` for its filter result after the broader rule identified a real missing announcement. This change is separate from the initial comparison and does not modify the held-out set. The two missing live semantics use the same `status-live` check on different nodes. The stale `status-update` remains a miss: no observed change can establish that an update was intended.
- **External:** `npm run eval -- --fixtures PATH_TO_FIXTURES --manifest PATH_TO_ANSWERS.json --out ABSOLUTE_OUTSIDE_WORKTREE.jsonl` takes local paths, not URLs. The `--out` destination must be a new JSONL in an existing folder outside the worktree. External mode identifies externally supplied inputs, not independently established holdout provenance; freeze the external answers separately before use. The included CLI regression authors distinct synthetic files. The UI still has no arbitrary URL picker or uploader.

Manifest v2 example:

```json
{
  "version": 2,
  "pages": {
    "example": {
      "fixture": "nested/example.html",
      "defects": [{"check": "field-name", "target": "#reference"}],
      "axeMap": [{"rule": "label", "target": "#reference", "check": "field-name"}]
    }
  }
}
```

Case IDs identify report rows; only the declared fixture path chooses the page. `defects` is an array of exact `(check, CSS target)` identities (empty for a control). Repeat a check on different nodes, never the same exact pair within a page. Optional `axeMap` maps exact `(rule, CSS target)` nodes to canonical checks, including explicitly mapped rules on controls. Unmapped axe summaries are retained but neither credited as detections nor charged as false positives. The collector never receives the expected answers or the baseline map.

The external server issues a temporary `127.0.0.1` lease. Documents must be literal safe relative `.html` paths. Relative script, CSS, image and font dependencies can be fetched under each fixture's directory without query strings; the lease rejects symlinks/junctions, path escapes and non-regular or oversized assets. The driver admits only two explicit navigations per probe, to the harness and the scheduled fixture; it blocks outgoing fetches, websocket handshakes and navigations, and the frame sandbox blocks network form submissions. Use a dedicated directory of trusted synthetic artifacts with no secrets. For an authorized external live run, set `FIXPROOF_TRUSTED_SYNTHETIC_EXTERNAL=1` for that invocation only after reviewing the input scope; observed fixture evidence is sent to the configured model provider. The flag is operator admission, not proof of independent benchmark provenance. This is not a sandbox for hostile programs or a guarantee of OS-level network isolation.

The driver starts from a fresh browser context for each action. It probes up to 24 initially actionable controls with a click and Enter; if the observable effects diverge, it retries keyboard activation with Space in another fresh context. It waits 120 ms after each activation and dismissal, with 3 s default Playwright action/navigation timeouts and a 6 s bound on individual collector evaluations. Opened modals use real Tab/Shift+Tab and Escape or close controls. After a real dismissal, focus restoration is checked against the opener; without a dismissal, restoration is unknown. The optional `runFixture(page, base, key, {fixture, prepare})` hook receives `(frame, activePage)` after every fixture load and before measurement. An explicit `fixture` is relative to the external lease unless `external: false` is passed for a bundled fixture. Observations are DOM/browser evidence, not screen-reader speech, patch verification or WCAG conformance.

Each run writes fresh `evidence/eval-development-*.jsonl` or the explicit external `--out`. It records manifest and runtime hashes, dataset, Chromium version, per-page raw collection and independent score rows, and a `complete` record with status, counts and hashes of the external assets loaded. Scores use detected/expected and unmatched findings, along with the exact hits and misses (`verified: null` means patch verification has not been run for the rules-only arm). The comparison reports rules only, rules + agent, and axe. The hybrid lane retains deterministic rule pairs and adds only an exact, independently corroborated pair from a bounded model-directed browser probe. Pair sources are `rules` or `agent-probe`; a model suggestion or a step without matching evidence does not get credit. `agent-live` page output is a separate model-confirmation diagnostic, not the hybrid score.

Historically `repairBenchmarkEligible: false` in a development run meant the run was not an independent external repair benchmark, not that no repair ran. `repairBenchmarkReason` explains why the CLI does not certify benchmark independence, while `repairMode` and the per-page receipts and repair rollup report actual execution. Live external runs are scored against their external manifest; an external path alone is not proof of a sealed holdout. The completion record separates verified exact repair pairs, verified pairs that match the answer manifest, fully and partially verified pages, and distinct keyboard task recoveries. A verified semantic repair need not recover a user task. Mock mode is a wiring test, not an agent benchmark. A partial run exits nonzero for unavailable live pages; its score totals cover only recorded pages.
