# Gate 3 Review – Final Correctness, Hardening & Release Readiness

**Branch:** `feature/reliable-playback`  
**Verdict:** **NOT CLOSED for deploy.** IR46–IR50 are addressed on the dev PC. IR11, Pi measurements, live NAS, the live MagicMirror socket, and two major dependency upgrades remain open.  
**Date:** 2026-12-14  
**Environment:** Windows 10 / Node 22.24.0 portable (not Raspberry Pi `mm2`, not a real Synology).

## Commits (Gate 3 packages)

| Package | Commit        | Scope                                           |
| ------- | ------------- | ----------------------------------------------- |
| A       | `41df05e`     | IR32/34/35/36/45 persistence + isolation        |
| B       | `2bba71a`     | IR33/37/38/39/40/44 offline + controller        |
| C       | `c7d7034`     | IR17/22/41 catalog + deterministic order        |
| D       | `2b790f7`     | IR42/43 + F11/F21/F22/F24/F27                   |
| E       | `12ce3ec`     | Controller E2E + ImageListManager IR30 slice    |
| F       | `26591bb`     | Review / deployment / migration docs            |
| +       | _(follow-up)_ | New-photo priority + default 1h catalog refresh |

## Independently reproduced items – status

| ID   | Priority | Status           | Notes                                                                                                  |
| ---- | -------- | ---------------- | ------------------------------------------------------------------------------------------------------ |
| IR32 | P0       | **Fixed**        | Journal replay requires matching `sourceFingerprint`                                                   |
| IR33 | P0       | **Fixed**        | Cache-first `ImageProcessor.readFile` without NAS                                                      |
| IR34 | P0       | **Fixed**        | Fail journal restores retries / quarantine                                                             |
| IR35 | P0       | **Fixed**        | Account/share/instance fingerprint. IR47: instance keys never share flat `data/`; cache keys unchanged |
| IR36 | P0       | **Fixed**        | `reconcile` preserves source/journal/diagnostics                                                       |
| IR37 | P0       | **Fixed**        | Bounded NAS recovery scheduler after failure budget                                                    |
| IR38 | P0       | **Fixed**        | Empty-start catalog retry + bootstrap on first complete scan                                           |
| IR39 | P0       | **Fixed**        | Mismatched ACK/FAILED fully rejected                                                                   |
| IR40 | P0       | **Fixed**        | Transition queue + persistence block                                                                   |
| IR41 | P0       | **Fixed**        | Deterministic order across refresh/cycle                                                               |
| IR42 | P1       | **Partial**      | Write metrics harness (Windows); not Pi SD-card measured                                               |
| IR43 | P1       | **Fixed**        | Success log after ACK; event kinds                                                                     |
| IR44 | P0       | **Fixed**        | Initialize single-flight                                                                               |
| IR45 | P0       | **Documented**   | At-least-once claims in `docs/CRASH_RECOVERY.md`                                                       |
| IR17 | P0       | **Fixed**        | Total drift + coverage mismatch → inconsistent                                                         |
| IR22 | P0       | **Fixed**        | album/tag/shared/all via `listBrowseItemPage`                                                          |
| IR30 | P0       | **Fixed**        | RC WP1 (`d5e3816`): known-test-failures allowlist emptied; 4 legacy suites green                       |
| IR11 | P0       | **Open**         | Production build ↔ baseline mapping is operator-owned                                                 |
| IR46 | P1       | **Fixed**        | `2b64462` – journal replay restores new-photo counters, keys and history                               |
| IR47 | P0       | **Fixed**        | `7d17335` – per-instance data dir; catalog without matching source id is rejected                      |
| IR48 | P0       | **Fixed**        | `7d17335` – successful empty catalog clears pending; refill resumes                                    |
| IR49 | P0       | **Fixed**        | `7d17335` – display reserved before cycle-transition await                                             |
| IR50 | P0       | **Fixed (docs)** | Staging swap only. No `cp -a` of `img_cache`, no rsync onto the live tree. Not run on mm2              |

## Mandatory acceptance criteria

| Criterion                                    | Result                                                                                                                 |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `npm ci` successful                          | **Pass** (re-run after IR46–IR50) – 983 packages added, 984 audited                                                    |
| TypeScript build                             | **Pass** (`tsc --noEmit` after axios 1.22.0)                                                                           |
| Rollup build                                 | **Pass** – `MMM-SynPhotoSlideshow.js` and `node_helper.js`                                                             |
| Full green mandatory suite                   | **Pass** – 84 suites / 704 tests; known-test-failures=0; `test:report` and `test:report:fixed` unexpected=0            |
| Independently reproduced P0s IR32–IR41,17,22 | **Pass** (unit/regression)                                                                                             |
| No cross-source journal                      | **Pass** (IR32)                                                                                                        |
| Offline cache playback                       | **Pass** (IR33 regression; not live MagicMirror+NAS-off on mm2)                                                        |
| Automatic NAS recovery                       | **Pass** (scheduler unit path; not live mm2)                                                                           |
| Full 30-scenario controller+frontend E2E     | **Pass (synthetic)** – S01–S30 + FE01–FE05; see [E2E_SCENARIO_MATRIX.md](E2E_SCENARIO_MATRIX.md). Live mm2 still open. |
| 10k/50k/100k scale                           | **Partial** – synthetic S22–S30 + Gate21 10k FS; Pi SD/heap still open                                                 |
| Existing 22 GB cache keys                    | **Preserved** (`thumbnail_<id>_<space>`, `original_<id>_<space>`)                                                      |
| No real NAS / no mm2 deploy / no git push    | **Honored**                                                                                                            |

## Open acceptance criteria (must not be waved into “Gate 3 success”)

1. **IR11** – Operator mapping of productive build to development baseline.
2. **Raspberry Pi** write amplification, heap, and SD wear measurements.
3. **Live Synology** validation (explicitly out of scope here; FakeSynologyNas only).
4. **Live MagicMirror socket** on mm2.
5. **sharp 0.34.5 and exiftool-vendored 23.7.0** – fixes are major upgrades and were not applied. See [SECURITY_AUDIT.md](SECURITY_AUDIT.md).
6. **Gate 4 approval** before any step in [DEPLOYMENT.md](DEPLOYMENT.md).
7. **Single-NAS playback files** in flat `data/` move into `data/instances/<instanceKey>/` only when `PLAYBACK_MIGRATE_LEGACY_DATA=true` once. `img_cache` is not part of that copy.

## Safety

No real Synology credentials, no production MagicMirror edits, no `git push`, no mm2 deploy.
