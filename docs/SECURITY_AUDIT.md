# Security Audit (release-candidate close)

**Date:** 2026-12-14  
**Branch:** `feature/reliable-playback`  
**Node:** 22.24.0 portable, Windows dev PC  
**Not done:** production penetration test, real NAS, any change on `mm2`, `npm audit fix --force`, major upgrades.

## Commands

```text
npm audit                  full tree, after the axios lockfile update
npm audit --omit=dev       production dependencies only
```

`npm audit fix --force` was not run.

## Production dependencies (`npm audit --omit=dev`)

After moving axios from 1.13.2 to 1.22.0 (still inside the declared `^1.7.7` range):

| Severity | Count |
| -------- | ----- |
| Critical | 0     |
| High     | 2     |
| Moderate | 0     |
| Low      | 0     |
| **Total** | **2** |

| Package             | Installed | Production role        | Fix available                         | Decision                                      |
| ------------------- | --------- | ---------------------- | ------------------------------------- | --------------------------------------------- |
| `axios`             | 1.22.0    | Synology HTTP          | Cleared inside 1.x                    | **Applied** (lockfile only; range unchanged)  |
| `follow-redirects`  | 1.16.3    | axios transitive       | Cleared with the axios update         | **Applied**                                   |
| `form-data`         | 4.0.7     | axios transitive       | Cleared (was 4.0.4, high CRLF)        | **Applied**                                   |
| `sharp`             | 0.34.5    | Image resize           | 0.35.6, flagged **semver major**      | **Not applied**                               |
| `exiftool-vendored` | 23.7.0    | EXIF                   | 39.5.0, flagged **semver major**      | **Not applied**                               |
| `dotenv`            | 16.6.1    | env file               | No finding in this omit=dev audit     | Unchanged                                     |
| `exifr`             | 7.1.3     | EXIF (browser path)    | No finding in this omit=dev audit     | Unchanged                                     |
| `node-cache`        | 5.1.2     | Cache index            | No finding in this omit=dev audit     | Unchanged                                     |
| `exif-js`           | 2.3.0     | EXIF (legacy)          | No finding in this omit=dev audit     | Unchanged                                     |

The same omit=dev audit **before** the axios update reported 5 findings (4 high, 1 moderate): axios, follow-redirects, form-data, sharp, exiftool-vendored.

Reconfirmed after `npm ci` in the final validation: `npm audit --omit=dev` exits 1 and reports only those two high findings. That exit code is the audit tool reporting vulnerabilities. It is not a failed install. `npm audit fix --force` was not run.

### Why sharp and exiftool-vendored stay

Both published fixes are major bumps. `sharp` 0.35 changes the native libvips build and must be retested on the Pi ARM64. `exiftool-vendored` 39 replaces the vendored binary and the package itself warns that only the latest major is supported. Neither bump is a patch or a minor inside the ranges this branch already accepts. They are residual risk, not this release's dependency change.

`sharp` advisories in this audit are inherited native-library issues (libvips, libheif, librsvg). `exiftool-vendored` is argument injection via newline characters in tag names. The module does not pass untrusted tag names from the MagicMirror UI into exiftool; the residual is still real if a filename or tag value can carry a newline into that API.

## Full tree (`npm audit`, includes devDependencies)

| Severity | Count |
| -------- | ----- |
| Critical | 1     |
| High     | 15    |
| Moderate | 22    |
| Low      | 1     |
| **Total** | **39** |

Down from 42 before the axios update (1 critical, 17 high, 23 moderate, 1 low).

The critical finding is `cross-spawn` in the tooling graph. High findings that are not the two production packages above are build and test tools (`rollup`, `glob`, `minimatch`, `ws`, Babel, ESLint plugins, and similar). Several have non-major fixes. They were **not** applied: `npm prune --omit=dev` removes them from the runtime tree, and a blanket `npm audit fix` would rewrite the test toolchain under Feature Freeze. Re-audit those when the toolchain is next touched on purpose.

## Application findings

| Topic                    | Status                                                                 |
| ------------------------ | ---------------------------------------------------------------------- |
| F20 playVideo `exec`     | Mitigated – disabled; socket path rejected                            |
| F23 metadata write race  | Fixed                                                                  |
| F27 long-payload logs    | Mitigated – Logger redacts                                             |
| IR35 / IR47 data isolation | Fixed – instance directories; catalog requires source fingerprint    |
| IR50 deploy              | Documented staging swap. No `cp -a` of `img_cache`, no rsync-over-live |
| Login POST hardening     | Open – not re-audited in this pass                                     |
| Cache path traversal     | Open – key scheme unchanged                                            |
| `_sid` in thumbnail URL  | Accepted risk – runtime only; not stored in the catalog                |

## Residual risk

1. `sharp` 0.34.5 and `exiftool-vendored` 23.7.0 stay until a planned major upgrade is tested on ARM64.
2. Dev-tool CVEs stay in the development install. The Pi runtime procedure prunes devDependencies after the build.
3. `npm ci --omit=dev` does **not** produce a working install today, because postinstall runs Rollup. The runtime install is `npm ci`, `npm run build`, then `npm prune --omit=dev`. See [DEPLOYMENT.md](DEPLOYMENT.md).
4. No claim is made about a live NAS or about `mm2`.
