# Deployment Guide (mm2) – Gate 3 / IR50

**Do not execute on mm2 until Gate 4 is explicitly approved.**

## Target host

| Item        | Value                                                          |
| ----------- | -------------------------------------------------------------- |
| Hostname    | `mm2`                                                          |
| MagicMirror | 2.33.0                                                         |
| Node.js     | 22.23.4                                                        |
| npm         | 10.9.9                                                         |
| Arch        | aarch64                                                        |
| RAM         | ~3.7 GiB                                                       |
| PM2 process | `mm`                                                           |
| Module path | `/home/pi/MagicMirror/modules/MMM-SynPhotoSlideshow`           |
| Image cache | `/home/pi/MagicMirror/modules/MMM-SynPhotoSlideshow/img_cache` |

## Pre-flight (operator)

1. Complete **IR11**: map the running production build to the development baseline commit.
2. Confirm `.env` exists and will be preserved (never commit it).
3. Confirm `img_cache`, `photo_metadata.json`, and `data/` will be preserved.
4. Note both legacy tracker paths if present:
   - `/home/pi/MagicMirror/filesShownTracker.txt`
   - `/home/pi/MagicMirror/modules/MMM-SynPhotoSlideshow/filesShownTracker.txt`
5. Read [ROLLBACK.md](ROLLBACK.md) (IR50) before starting.

## Suggested install sequence (after Gate 4 approval)

Work from `/home/pi/MagicMirror/modules`. **Never** `rm -rf` the live module.

1. `pm2 stop mm`
2. Backup the entire live tree (preserves cache + env + data):

   ```bash
   cp -a MMM-SynPhotoSlideshow MMM-SynPhotoSlideshow.bak-$(date +%Y%m%d)
   ```

3. Deploy new code into a **staging** directory first, e.g. `MMM-SynPhotoSlideshow.next`, **or** rsync over the live tree while excluding runtime data:

   ```bash
   rsync -a --delete \
     --exclude '.env' \
     --exclude 'img_cache/' \
     --exclude 'photo_metadata.json' \
     --exclude 'photo_metadata.json.backup' \
     --exclude 'data/' \
     --exclude 'node_modules/' \
     /path/to/release/MMM-SynPhotoSlideshow/ \
     MMM-SynPhotoSlideshow/
   ```

4. Install native ARM64 deps **on the Pi** (do not copy Windows `node_modules`):

   ```bash
   cd MMM-SynPhotoSlideshow
   npm ci --omit=dev   # preferred once verified; else npm ci
   npm run build
   ```

5. Leave `PLAYBACK_IMPORT_LEGACY_TRACKER=false` unless intentionally migrating trackers once.
6. If source fingerprint changes, expect a **new clean playback cycle**; otherwise state restores from `data/`.
7. `pm2 start mm` (or `pm2 restart mm`)
8. Health checks (below). Keep `MMM-SynPhotoSlideshow.bak-*` until the next successful day of runtime.
9. Only then remove or archive the backup (still prefer `mv` to an archive disk over `rm -rf`).

## Health checks

- Catalog scan `complete` or offline restore with matching source fingerprint
- Cache hit path works with NAS temporarily unreachable (IR33)
- Diagnostics (if enabled) show real counters, not placeholders
- No credential material in logs
- `img_cache` size did not collapse to empty

## Immediate rollback

See [ROLLBACK.md](ROLLBACK.md) – directory swap only; no `rm -rf` of the live module.
