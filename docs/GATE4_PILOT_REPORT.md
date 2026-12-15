# Gate 4 Pilot Report

**Date:** 2026-12-15  
**Status:** Pilot running. Long-term acceptance is **not** complete.  
**Release candidate:** `092ebb3`  
**Repository:** https://github.com/homer05/MMM-SynPhotoSlideshow

This report intentionally omits private hostnames, account names, credentials, session ids, share tokens, addresses, GPS coordinates, and personal names.

## Environment

| Item           | Value                                                                   |
| -------------- | ----------------------------------------------------------------------- |
| Host class     | Raspberry Pi 4, ARM64                                                   |
| MagicMirror    | 2.33.0                                                                  |
| Module build   | release candidate `092ebb3`                                             |
| Install method | On-device `npm ci` and Rollup build (not a Windows `node_modules` copy) |

## Build and verification on the pilot host

| Check                          | Result                          |
| ------------------------------ | ------------------------------- |
| `npm ci`                       | Successful                      |
| TypeScript (`tsc --noEmit`)    | Exit code 0                     |
| Rollup build                   | Successful                      |
| Jest suites                    | 84 / 84 passed                  |
| Jest tests                     | 704 / 704 passed                |
| Sharp                          | Exercised successfully on ARM64 |
| ExifTool (`exiftool-vendored`) | Exercised successfully on ARM64 |

## Security (production dependencies)

Two high-severity findings remain in production dependencies. Compatible fixes are major upgrades and were not applied under Feature Freeze:

- `sharp`
- `exiftool-vendored`

Details: [SECURITY_AUDIT.md](SECURITY_AUDIT.md).

## Catalog and playback (anonymized)

| Observation                  | Result                               |
| ---------------------------- | ------------------------------------ |
| Synology authentication      | Successful                           |
| Configured photo sources     | 2                                    |
| Raw records seen during scan | 19,519                               |
| Duplicate records            | 2,031                                |
| Unique photos in the catalog | 14,864                               |
| Existing image cache         | Taken over without a full cache copy |
| Playback                     | Cycle 1 started successfully         |
| Display ACK                  | First two ACKs successful            |
| Unexpected repeats           | None observed so far                 |
| Catalog refresh              | Hourly refresh configured            |

## What is still open

1. Long-term acceptance on the pilot host (multi-day / multi-cycle stability, SD wear, heap).
2. Operator mapping of this pilot build to the development baseline (IR11), if not already recorded privately.
3. Public git push of the full history remains blocked while historical private media and geocoding notes still exist in older commits. See the security section of the administrative release notes in the latest chore commit message / readiness docs.
4. SonarCloud is disabled for this fork until a dedicated project exists.

## Safety

No credentials, session ids, share tokens, private photos, or private addresses are recorded in this document.
