# Security Audit (Gate 3 Release Closure WP6)

**Date:** 2026-12-14  
**Branch:** `feature/reliable-playback`  
**Method:** `npm audit` after successful `npm ci` (Node 22.24.0 portable, Windows).  
**Scope:** Dependency CVE inventory + prior code findings. **No** production penetration test, **no** real NAS, **no** mm2 changes.  
**Feature Freeze:** No `npm audit fix --force` applied (would pull major-breaking jest/sharp upgrades).

## Summary (`npm audit`)

| Severity  | Count  |
| --------- | ------ |
| Critical  | 1      |
| High      | 17     |
| Moderate  | 23     |
| Low       | 1      |
| **Total** | **42** |

Artifacts: `output/security-audit-npm.txt`, `output/security-audit-npm.json` (local, not committed).

## Production-path packages of interest

| Package             | Role                 | Audit note                                                              |
| ------------------- | -------------------- | ----------------------------------------------------------------------- |
| `axios`             | Synology HTTP client | **High** – multiple advisories in 1.x range; upgrade planned for Gate 4 |
| `sharp`             | Image resize         | Advisories require major bump (`0.35.x`) – defer; re-test on Pi ARM64   |
| `exiftool-vendored` | EXIF                 | No direct critical finding called out in this audit slice               |
| `node-cache`        | Cache index          | No direct finding in top slice                                          |

Most of the 42 findings are **devDependency** tooling (Jest, Babel, ESLint, ws via test stack). They do not ship inside the MagicMirror runtime helper on mm2 when only production `dependencies` are installed — but `npm ci` on device currently installs the full tree unless a production install strategy is used.

## Application findings (code)

| ID / topic              | Status                                                     |
| ----------------------- | ---------------------------------------------------------- |
| F20 playVideo `exec`    | **Mitigated** – disabled; socket path rejected             |
| F23 metadata write race | **Fixed** (RC WP3)                                         |
| F27 base64 / long logs  | **Mitigated** – Logger redacts                             |
| IR35 data isolation     | **Fixed**                                                  |
| Login POST hardening    | **Open** – not re-audited this WP                          |
| Cache path traversal    | **Open** – key scheme unchanged; no new hardening          |
| `_sid` in thumbnail URL | **Accepted risk** – runtime only; not persisted in catalog |
| Deploy `rm -rf` docs    | **IR50** – corrected (safe swap / rsync)                   |

## Decisions (Feature Freeze)

1. **Do not** run `npm audit fix --force` on this branch (breaks jest major / sharp major).
2. **Do** document axios/sharp upgrades as Gate 4 / dependency hygiene work.
3. **Do** prefer `npm ci --omit=dev` on mm2 for runtime installs once verified (DEPLOYMENT.md).
4. Credentials policy unchanged: no `.env`, `_sid`, share tokens, real PII in git.

## Residual risk (honest)

Dependency CVEs remain until deliberate upgrades. Runtime risk is dominated by **axios** (outbound NAS HTTP) and any future re-enablement of shell/video paths (currently disabled).
