# Security Review (Gate 3)

Synthetic / code review only. No production penetration test.

## Addressed / improved

| Finding            | Status                                                                                        |
| ------------------ | --------------------------------------------------------------------------------------------- |
| F20 video `exec`   | Remains disabled (Gate 2)                                                                     |
| F27 base64 in logs | Logger redacts `data:image…;base64` payloads and long non-image payloads                      |
| F21 Logger path    | Multiple MagicMirror logger path candidates                                                   |
| IR35 isolation     | Account/share hashed into source fingerprint; per-instance data dirs when no legacy flat data |
| Catalog offline    | Refuses mismatched `sourceFingerprint`                                                        |
| Socket video path  | Still rejected                                                                                |
| F23 metadata races | **Fixed** (RC WP3) – serialized `photo_metadata.json` mutations                               |

## Dependency audit (RC WP6)

See [SECURITY_AUDIT.md](SECURITY_AUDIT.md). `npm audit` after `npm ci`: **42** findings (1 critical / 17 high / 23 moderate / 1 low). Production-relevant: **axios**, **sharp**, **exiftool-vendored** (high). No `audit fix --force` under Feature Freeze.

## Open / partial

| Finding                  | Status                                                            |
| ------------------------ | ----------------------------------------------------------------- |
| Login POST               | Not re-audited in Gate 3                                          |
| Native ARM64 deps on mm2 | Deployment doc; install on device                                 |
| Cache path traversal     | Existing key scheme retained; no new hardening pass               |
| Session / `_sid` in URLs | Thumbnail URL still uses sid at runtime; not persisted in catalog |
| axios / sharp upgrades   | Deferred to Gate 4 dependency hygiene                             |

## Credentials policy

Never commit `.env`, session ids, share tokens, real filenames with PII, or GPS into tests/docs. Diagnostics snapshot omits filenames and tokens.
