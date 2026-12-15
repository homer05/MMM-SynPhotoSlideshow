# Pre-push security review

**Date:** 2026-12-15  
**Scope:** Tracked working tree + full reachable git history on `feature/reliable-playback`  
**Rule:** No secret values are printed here. No history rewrite was performed.

## Remotes

| Remote     | URL                                                    |
| ---------- | ------------------------------------------------------ |
| `origin`   | `https://github.com/homer05/MMM-SynPhotoSlideshow.git` |
| `upstream` | **absent** (not configured)                            |

## `.gitignore` / tracking

Runtime secrets and caches are ignored (`.env`, `img_cache/`, `.image-cache/`, `data/`, `node_modules/`, `photo_metadata.json*`, tracker files, logs, zip archives, keys, deploy backup directory names). `.env.example` remains tracked.

No live `.env`, `img_cache`, `data/`, or `photo_metadata.json` files are currently tracked.

## Working-tree cleanup in this administrative commit

Removed from the **current** tree (still present in older commits):

| Path                                    | Reason                                                               |
| --------------------------------------- | -------------------------------------------------------------------- |
| `screenshots/MMM-SynPhotoSlideshow.png` | Private family photo + location overlay / maps                       |
| `TEST-GEOCODING.md`                     | Real GPS-style coordinates and place names used for Nominatim checks |

Also replaced an example share-token string and example GPS numbers in docs with obvious placeholders.

## History push blockers (no rewrite)

A push of the **full** branch history would still publish:

1. **Private screenshot** `screenshots/MMM-SynPhotoSlideshow.png` (introduced in commit `fea30ea` and carried until this commit removes it from HEAD).
2. **Private geocoding notes** `TEST-GEOCODING.md` (coordinates and place names) across many commits.

These are **push blockers** until the operator either:

- approves a history rewrite / filter-repo to purge those blobs, or
- accepts publishing them, or
- publishes only a history that does not contain them.

Credential-shaped strings found in tests and docs were classified as placeholders (`testpass`, `envpass`, `your-…`). No private key blocks, no Google iCal URLs, no AWS/GitHub/npm tokens, and no literal `_sid` / `SynoToken` assignments were found in history by pattern scan.

Internal lab hostname labels (for example in Gate docs) and RFC1918 **example** addresses such as `192.168.1.100` appear in documentation as examples; they are not treated as credentials. Do not add real production hostnames or LAN addresses to public docs.

## Remaining production dependency risk

`npm audit --omit=dev` still reports two high findings (`sharp`, `exiftool-vendored`). Fixes are major upgrades and were not applied. See [SECURITY_AUDIT.md](SECURITY_AUDIT.md).
