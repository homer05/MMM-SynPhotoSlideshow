# Deployment (mm2) – IR50 staging swap

**IR53 Phase 4:** `scripts/prepare-release.sh`, `scripts/deploy-release.sh` and
`scripts/rollback-release.sh` exist. Productive execution of either script is
refused until a separate Gate 5 review. The manual procedure in this document
remains the procedure for `mm2`. Architecture:
[IR53-deployment-architecture.md](adr/IR53-deployment-architecture.md).
The recovery guard is not wired into PM2 or systemd. Power-loss safety is not
claimed. Exact later commands are in
[RECOVERY_GUARD_RUNBOOK.md](RECOVERY_GUARD_RUNBOOK.md) and are not run from
this phase.

**Production proofs still open (not passed):** two consecutive deployments on
the same canonical transaction root; state-directory lifecycle after
`COMMITTED` / `ROLLED_BACK`; effective `DATA_DIR` / `IMAGE_CACHE_PATH` usage;
rollback compatibility on the effective data path; health check with a new
process identity and successful ACK; real PM2 guard wiring on `mm2`. See the
ADR table. Do not mark these passed without evidence.

**Productive deployment of `v2.0.0-mm2.2-rc.1`:** commit
`7931602e380a2a6ff4a92b200a54c7bf9cedbf11` was deployed on `mm2` and reached
`COMMITTED`. Playback data, the image cache, and the Sonos process were
preserved. The first attempt stopped because the separate deployment control
worktree had no `@babel/core`. The staging tree already had its own
dependencies. After `npm ci` in the control worktree, recovery on `mm2`
used `cp -a --reflink=auto`, and the same transaction then reached
`COMMITTED`. This repository still has no `scripts/GATE5_APPROVED` file. A
productive rollback of this deployment was **not performed**. A real
power-loss test was **not performed**.

## Control-worktree tooling

`deploy-release.sh` and `rollback-release.sh` run from a git worktree that is
neither the staging tree nor the live module. `scripts/capture-playback-state.mjs`
loads `@babel/core`, `@babel/preset-typescript`, and `@babel/preset-env` by
Node ESM resolution from that worktree. Packages installed only under staging
or live are invisible to that resolution.

Install the tooling in the control worktree itself, from the lockfile, with no
dependency upgrade:

```bash
cd /path/to/control-worktree
npm ci
```

`node_modules` in that worktree is a real directory created by `npm ci`. It is
not a symlink to staging or to the live module. `npm update` is not part of
deployment.

Before a dry-run is accepted, and before a confirming deploy or rollback
acquires the deployment lock, stops PM2, or writes transaction state, both
scripts resolve those three packages from the control worktree. ESM resolution
uses `scripts/capture-playback-state.mjs` as the parent. Package resolution
uses the control worktree `package.json`, which is also Babel's `cwd`. A
missing package, a `node_modules` symlink, or a package that resolves inside
staging or live refuses the run. Existing transaction files and the lock are
left as they were, including when the run is a resume.

**Release flow overview:** [RELEASE_PROCESS.md](RELEASE_PROCESS.md)  
**Pilot status:** [GATE4_PILOT_REPORT.md](GATE4_PILOT_REPORT.md)

**Do not execute on mm2 until Gate 4 is explicitly approved.**  
This document was verified as a command sequence on the development PC (Windows, Node 22, temporary copy). It was **not** run on `mm2` from the development PC. Native ARM64 modules must be installed on the Pi. Do not copy a Windows `node_modules` tree.

## Target host

| Item        | Value                                                |
| ----------- | ---------------------------------------------------- |
| Hostname    | `mm2`                                                |
| MagicMirror | 2.33.0                                               |
| Node.js     | 22.23.4                                              |
| npm         | 10.9.9                                               |
| Arch        | aarch64                                              |
| RAM         | ~3.7 GiB                                             |
| PM2 process | `mm`                                                 |
| Module path | `/home/pi/MagicMirror/modules/MMM-SynPhotoSlideshow` |
| Image cache | `…/MMM-SynPhotoSlideshow/img_cache` (~22 GB)         |

Staging and the live module must sit on the **same filesystem**. `mv` of `img_cache` is then a rename. A copy of the cache is not part of this procedure.

## What this procedure keeps

Left untouched until `mm` is stopped, then renamed or moved, never deleted:

- `.env`
- `img_cache`
- `photo_metadata.json` and `photo_metadata.json.backup`
- legacy tracker files (`filesShownTracker.txt` inside the module, and `/home/pi/MagicMirror/filesShownTracker.txt` which stays at the MagicMirror root)
- the previous module tree, including its `node_modules`
- `data/` (catalog, playback state, journal)

`img_cache` is not under `data/`. Cache keys stay `thumbnail_<id>_<space>` and `original_<id>_<space>`.

## Install strategy (verified)

`package.json` `postinstall` is `npm run build` (`rollup -c`). `rollup` and `typescript` are devDependencies.

| Command                                 | Result on the dev-PC temp copy                                                            |
| --------------------------------------- | ----------------------------------------------------------------------------------------- |
| `npm ci --omit=dev`                     | **Exit 1.** postinstall cannot find `rollup`. Do not use this as the install.             |
| `npm ci` then `npm run build`           | **Exit 0.** Produces `MMM-SynPhotoSlideshow.js` and `node_helper.js`.                     |
| `npm prune --omit=dev` after that build | **Exit 0.** axios, sharp and exiftool-vendored remain. rollup and typescript are removed. |

Run tests **before** `npm prune --omit=dev`. Prune removes Jest and TypeScript.

Set `HUSKY=0` when the staging tree is not a git checkout. `prepare` runs Husky.

## Steps

Work only after Gate 4 approval. Read [ROLLBACK.md](ROLLBACK.md) first.

### 1. Prepare the new tree outside the live module

```bash
mkdir -p /home/pi/staging
# Place the release at:
#   /home/pi/staging/MMM-SynPhotoSlideshow-<sha>
# Do not unpack it into the live module directory.
```

The staging tree must not contain the production `.env`, `img_cache`, or `data/`.

### 2. Install dependencies on the Pi (ARM64)

```bash
cd /home/pi/staging/MMM-SynPhotoSlideshow-<sha>
export HUSKY=0
npm ci
```

### 3. Build in staging

`npm ci` already runs the build via postinstall. Run it again so a failed bundle is obvious:

```bash
npm run build
test -f MMM-SynPhotoSlideshow.js
test -f node_helper.js
```

### 4. Check the build and the tests you can afford

Before prune, with devDependencies still present:

```bash
npx tsc --noEmit
# Focused regression if RAM allows. The full suite is large for a 4 GB Pi.
# Example:
# npx jest src/regression/playback/IR46-journal-new-photo-replay.regression.test.ts --no-coverage
```

Do not start `mm` yet.

### 5. Stop MagicMirror

```bash
pm2 stop mm
pm2 status mm
```

`mm` must be stopped before any runtime directory moves. Nothing else may write `img_cache`, `photo_metadata.json`, or `data/` during the swap.

### 6. Rename the live module (reversible)

```bash
cd /home/pi/MagicMirror/modules
STAMP=$(date +%Y%m%d%H%M)
mv MMM-SynPhotoSlideshow "MMM-SynPhotoSlideshow.prev-${STAMP}"
```

The previous code, `node_modules`, `.env`, cache, metadata and `data/` are now inside `MMM-SynPhotoSlideshow.prev-${STAMP}`. Nothing was deleted.

### 7. Move runtime data onto the new tree

Same filesystem. `mv`, not `cp` and not `rsync`, for the cache.

```bash
PREV="/home/pi/MagicMirror/modules/MMM-SynPhotoSlideshow.prev-${STAMP}"
mv /home/pi/staging/MMM-SynPhotoSlideshow-<sha> \
  /home/pi/MagicMirror/modules/MMM-SynPhotoSlideshow
LIVE=/home/pi/MagicMirror/modules/MMM-SynPhotoSlideshow

mv "$PREV/.env" "$LIVE/.env"
mv "$PREV/img_cache" "$LIVE/img_cache"
mv "$PREV/photo_metadata.json" "$LIVE/photo_metadata.json"
test -f "$PREV/photo_metadata.json.backup" && \
  mv "$PREV/photo_metadata.json.backup" "$LIVE/photo_metadata.json.backup"
test -d "$PREV/data" && mv "$PREV/data" "$LIVE/data"
test -f "$PREV/filesShownTracker.txt" && \
  mv "$PREV/filesShownTracker.txt" "$LIVE/filesShownTracker.txt"
```

`/home/pi/MagicMirror/filesShownTracker.txt` stays where it is.

Skip a `mv` when the destination already exists. Do not overwrite production runtime files with empty staging placeholders.

**Single-NAS playback progress.** This release always stores catalog, playback state and journal under `data/instances/<instanceKey>/` when an instance key is in use (it is, for every reliable-playback start). Flat files directly in `data/` are not selected automatically. For the existing single-NAS install, set this in `.env` for the **first** start only:

```bash
PLAYBACK_MIGRATE_LEGACY_DATA=true
```

That copies `catalog.json`, `playback-state.json` and `playback-journal.log` once into the instance directory and writes `legacy-flat-data.migrated`. It does not delete the flat originals and does not touch `img_cache`. After a healthy start, set the flag back to `false`. A second start does not merge again because of the marker.

A catalog file with no `sourceFingerprint` is not loaded as the offline catalog. The next successful scan writes a catalog that carries the source identity. Image bytes already in `img_cache` stay valid.

Leave `PLAYBACK_IMPORT_LEGACY_TRACKER=false` unless a tracker import was planned separately.

### 8. Activate

`mm` is still stopped.

```bash
cd /home/pi/MagicMirror/modules/MMM-SynPhotoSlideshow
npm prune --omit=dev
pm2 start mm
```

### 9. Health checks

- `pm2 status mm` shows the process online
- logs show a completed catalog scan, or an offline restore whose source fingerprint matches
- one image is displayed and acknowledged
- `du -sh img_cache` is still on the order of 22 GB, not an empty directory
- `.env` is present and is not in git
- logs contain no passwords, session ids or share tokens

### 10. Failure

Follow [ROLLBACK.md](ROLLBACK.md) while `mm` is stopped. Move `img_cache`, `.env`, metadata and `data/` back onto the previous tree **before** that tree becomes the live name again.

## Not part of this procedure

- `cp -a` of the module directory (that copies the 22 GB cache)
- `rsync` onto the live module while it is the running tree
- `rm -rf` of the live module, the cache, or the previous tree
- `npm ci --omit=dev` as the install command
- `npm audit fix --force`
- copying `node_modules` from the development PC
- any step executed from this repository session onto `mm2`
