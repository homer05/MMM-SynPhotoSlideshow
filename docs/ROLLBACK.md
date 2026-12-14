# Rollback (mm2) – IR50 safe procedure

**Only after an approved deploy.** Gate 3 / Release Closure does **not** deploy.

**IR50:** Never use `rm -rf` on the live module directory. That can destroy `img_cache`, `.env`, `photo_metadata.json`, and `data/` if the backup strategy was incomplete.

## Safe fast rollback (directory swap)

Assumes deploy created `MMM-SynPhotoSlideshow.bak-YYYYMMDD` **beside** the live module (same parent).

```bash
cd /home/pi/MagicMirror/modules
pm2 stop mm

# 1) Park the failing tree without deleting it
mv MMM-SynPhotoSlideshow MMM-SynPhotoSlideshow.failed-$(date +%Y%m%d%H%M)

# 2) Restore the known-good backup name
mv MMM-SynPhotoSlideshow.bak-YYYYMMDD MMM-SynPhotoSlideshow

# 3) If the failed tree held a larger/newer cache you must keep, copy it back
#    ONLY after verifying paths (example – adjust after inspection):
# rsync -a --ignore-existing MMM-SynPhotoSlideshow.failed-*/img_cache/ MMM-SynPhotoSlideshow/img_cache/

pm2 start mm
```

## If backup omitted runtime data

Prefer **copy into** the restored tree; do not delete the failed tree until health checks pass:

```bash
# Examples – run only after confirming source paths exist
cp -a MMM-SynPhotoSlideshow.failed-*/.env MMM-SynPhotoSlideshow/.env
cp -a MMM-SynPhotoSlideshow.failed-*/photo_metadata.json MMM-SynPhotoSlideshow/
rsync -a MMM-SynPhotoSlideshow.failed-*/img_cache/ MMM-SynPhotoSlideshow/img_cache/
rsync -a MMM-SynPhotoSlideshow.failed-*/data/ MMM-SynPhotoSlideshow/data/
```

## Playback state only (optional)

If slideshow resumes but progress is wrong after a fingerprint change, remove **only** playback state files (not the image cache):

```bash
# Inspect first
ls -la /home/pi/MagicMirror/modules/MMM-SynPhotoSlideshow/data/
# Then, if intentional:
# rm -f /home/pi/MagicMirror/modules/MMM-SynPhotoSlideshow/data/playback-*.json
```

## Do not

- `rm -rf MMM-SynPhotoSlideshow` while it still holds `img_cache` / `.env` / metadata
- Delete `img_cache` during rollback
- Commit or copy production `.env` into git
- Use `git push --force` from the development PC as a rollback mechanism
- Deploy or rollback without Gate 4 / operator approval

## After rollback health checks

- `pm2 logs mm` – module loads, no auth loops
- First image displays; ACK path healthy
- Cache size roughly unchanged
- `.env` still present and untracked
