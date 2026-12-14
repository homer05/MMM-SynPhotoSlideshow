# Deployment Guide (mm2) – Gate 3 prep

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
3. Confirm `img_cache` and `photo_metadata.json` will be preserved.
4. Note both legacy tracker paths if present:
   - `/home/pi/MagicMirror/filesShownTracker.txt`
   - `/home/pi/MagicMirror/modules/MMM-SynPhotoSlideshow/filesShownTracker.txt`

## Suggested install sequence (after Gate 4 approval)

1. `pm2 stop mm`
2. Backup module directory (code only; keep cache):
   - `cp -a MMM-SynPhotoSlideshow MMM-SynPhotoSlideshow.bak-$(date +%Y%m%d)`
3. Deploy new code **without** deleting `img_cache`, `.env`, `photo_metadata.json`, or `data/`.
4. Install native ARM64 deps: `npm ci` (or approved install) on device.
5. Build: `npm run build` (rollup).
6. Leave `PLAYBACK_IMPORT_LEGACY_TRACKER=false` unless intentionally migrating trackers once.
7. Start with a **new clean playback cycle** if source fingerprint changes; otherwise restore from `data/playback-state.json`.
8. `pm2 start mm` (or `pm2 restart mm`)
9. Health checks: logs show catalog load, first DISPLAY_IMAGE, ACK, no auth loops.

## Health checks

- Catalog scan `complete` or offline restore with matching source fingerprint
- Cache hit path works with NAS temporarily unreachable (IR33)
- Diagnostics (if enabled) show real counters, not placeholders
- No credential material in logs

## Immediate rollback

See [ROLLBACK.md](ROLLBACK.md).
