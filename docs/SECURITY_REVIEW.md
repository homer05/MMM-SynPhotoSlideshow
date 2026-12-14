# Security Review (Gate 3)

Synthetic / code review only. No production penetration test.

## Addressed / improved

| Finding            | Status                                                                                        |
| ------------------ | --------------------------------------------------------------------------------------------- |
| F20 video `exec`   | Remains disabled (Gate 2)                                                                     |
| F27 base64 in logs | Logger redacts `data:image…;base64` payloads                                                  |
| F21 Logger path    | Multiple MagicMirror logger path candidates                                                   |
| IR35 isolation     | Account/share hashed into source fingerprint; per-instance data dirs when no legacy flat data |
| Catalog offline    | Refuses mismatched `sourceFingerprint`                                                        |
| Socket video path  | Still rejected                                                                                |

## Open / partial

| Finding                        | Status                                                                        |
| ------------------------------ | ----------------------------------------------------------------------------- |
| F23 metadata write races       | **Fixed** (RC WP3) – `runMetadataMutation` serializes DB RMW; regression test |
| Login POST                     | Not re-audited in Gate 3                                                      |
| Dependency audit (`npm audit`) | Not run in Gate 3 Package F                                                   |
| Native ARM64 deps on mm2       | Deployment doc only                                                           |
| Cache path traversal           | Existing key scheme retained; no new hardening pass                           |
| Session / `_sid` in URLs       | Thumbnail URL still uses sid at runtime; not persisted in catalog entries     |

## Credentials policy

Never commit `.env`, session ids, share tokens, real filenames with PII, or GPS into tests/docs. Diagnostics snapshot omits filenames and tokens.
