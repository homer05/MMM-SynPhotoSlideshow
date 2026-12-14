# Rollback (mm2) – IR50 directory swap

**Only after an approved deploy.** This release does not deploy and does not run anything on `mm2`.

Rollback is a rename plus moving runtime data back. There is no `rm -rf`, no `cp -a` of `img_cache`, and no `rsync` onto a live tree.

`mm` stays stopped for the whole swap so the previous tree and the failed tree are never both writers of `img_cache`, `photo_metadata.json`, or `data/`.

## Layout after a failed activate

```text
/home/pi/MagicMirror/modules/MMM-SynPhotoSlideshow
    the new code, currently holding .env, img_cache, metadata and data/
/home/pi/MagicMirror/modules/MMM-SynPhotoSlideshow.prev-<STAMP>
    the previous code and its node_modules, without those runtime directories
```

The previous tree must receive the runtime data before it is renamed back to the live path. Starting the old code against an empty module directory would miss the cache.

## Steps

```bash
cd /home/pi/MagicMirror/modules
pm2 stop mm
pm2 status mm

STAMP=<the stamp used at deploy>
PREV="MMM-SynPhotoSlideshow.prev-${STAMP}"
LIVE="MMM-SynPhotoSlideshow"
FAIL="MMM-SynPhotoSlideshow.failed-$(date +%Y%m%d%H%M)"

# Runtime data moves back onto the previous tree. mv is a rename on the same filesystem.
test -f "$LIVE/.env" && mv "$LIVE/.env" "$PREV/.env"
test -d "$LIVE/img_cache" && mv "$LIVE/img_cache" "$PREV/img_cache"
test -f "$LIVE/photo_metadata.json" && mv "$LIVE/photo_metadata.json" "$PREV/photo_metadata.json"
test -f "$LIVE/photo_metadata.json.backup" && \
  mv "$LIVE/photo_metadata.json.backup" "$PREV/photo_metadata.json.backup"
test -d "$LIVE/data" && mv "$LIVE/data" "$PREV/data"
test -f "$LIVE/filesShownTracker.txt" && \
  mv "$LIVE/filesShownTracker.txt" "$PREV/filesShownTracker.txt"

# Park the failed code. Do not delete it.
mv "$LIVE" "$FAIL"
mv "$PREV" "$LIVE"

pm2 start mm
```

`/home/pi/MagicMirror/filesShownTracker.txt` was never moved during deploy and needs no restore.

Keep `MMM-SynPhotoSlideshow.failed-*` until the restored process has displayed an image. It still contains the new code and its `node_modules`. It should no longer contain `img_cache` or `.env`.

## If a runtime path is already on the previous tree

Do not `mv` over an existing destination. Inspect both trees first (`ls`, `du -sh img_cache`). Two copies of the cache mean a deploy step was repeated. Stop and choose the directory whose size is still ~22 GB. Do not delete either copy as part of this document.

## Health checks after rollback

- `pm2 logs mm` shows the module loading, without an authentication loop
- one image displays
- `du -sh /home/pi/MagicMirror/modules/MMM-SynPhotoSlideshow/img_cache` is still ~22 GB
- `.env` is present

## Playback progress only

A source-fingerprint change can start a fresh cycle while the cache remains. Do not delete `img_cache` to fix playback progress. Inspect `data/instances/` before removing any playback file, and only remove a playback file when that reset is intentional. This rollback procedure does not delete those files.

## Do not

- `rm -rf` the live module, `img_cache`, `.env`, metadata, or `data/`
- `cp -a` the module as a backup (that duplicates the cache)
- `rsync` a new tree onto the directory `mm` is serving
- start `mm` while runtime data is still only on the failed tree
- commit production `.env`
- use `git push` from the development PC as a rollback
- roll back without Gate 4 / operator approval
