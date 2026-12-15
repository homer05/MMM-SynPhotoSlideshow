# Gate 3 E2E Scenario Matrix (Release Closure WP4)

**Synthetic only** – FakeSynologyNas / temp dirs / jsdom. Not run on `mm2`.

## Suites

| Suite                                                     | Env   | Count                                |
| --------------------------------------------------------- | ----- | ------------------------------------ |
| `src/regression/e2e/gate3-scenario-matrix.e2e.test.ts`    | node  | **S01–S30** (controller/store)       |
| `src/regression/e2e/gate3-frontend-ack.e2e.test.ts`       | jsdom | **FE01–FE05** (ModuleController ACK) |
| `src/regression/e2e/gate3-controller.e2e.test.ts`         | node  | prior Gate 3 slice (kept)            |
| `src/regression/e2e/gate21-reliable-playback.e2e.test.ts` | node  | catalog↔engine 10k / overlap        |

## S01–S30 (controller / engine / store)

| ID  | Scenario                                  |
| --- | ----------------------------------------- |
| S01 | Two full cycles via ACK                   |
| S02 | Restart mid-cycle restores displayed      |
| S03 | Mismatched ACK rejected                   |
| S04 | Source change isolates journal            |
| S05 | Pause retains ACK progress                |
| S06 | FAILED increments retries                 |
| S07 | Duplicate ACK idempotent                  |
| S08 | Stale token ACK ignored                   |
| S09 | Deterministic order across cycle          |
| S10 | Cycle boundary increments completedCycles |
| S11 | Empty catalog start                       |
| S12 | Reconcile preserves displayed             |
| S13 | Priority newcomers after reconcile        |
| S14 | Persistence restores cycleId              |
| S15 | Journal commitAck survives restart        |
| S16 | Quarantine map survives save/load         |
| S17 | History bounded; cycle complete           |
| S18 | Init single-flight                        |
| S19 | Diagnostics null before playback          |
| S20 | playVideo disabled (F20)                  |
| S21 | Pause/play control surface                |
| S22 | 1k in-memory cycle                        |
| S23 | 10k pending → empty                       |
| S24 | Interleave newcomers                      |
| S25 | Random newcomers                          |
| S26 | Fail journal commitFail                   |
| S27 | Cross-cycle pending reset                 |
| S28 | sourceFingerprint on load                 |
| S29 | 50k catalog smoke                         |
| S30 | 100k catalog smoke                        |

## Frontend ACK (FE01–FE05)

| ID   | Scenario                              |
| ---- | ------------------------------------- |
| FE01 | DISPLAY → onload → IMAGE_UPDATED      |
| FE02 | onerror → IMAGE_FAILED                |
| FE03 | empty data → IMAGE_FAILED             |
| FE04 | superseded token ignores stale onload |
| FE05 | missing DOM → IMAGE_FAILED            |

## Remaining gaps (not waved)

- Live MagicMirror socket on `mm2`
- Pi SD write / heap under 50k–100k with real cache
- Full DOM slideshow timer integration with node_helper process
