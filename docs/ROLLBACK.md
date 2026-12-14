# Rollback (mm2)

**Only after an approved deploy.** Gate 3 does not deploy.

## Fast rollback

1. `pm2 stop mm`
2. Restore the backup directory created during deploy:
   - `rm -rf MMM-SynPhotoSlideshow` (careful: do **not** delete shared cache if it lives outside the backup strategy)
   - Prefer: swap directories so `img_cache`, `.env`, and `photo_metadata.json` remain untouched
3. Example safe pattern:
   - Keep `img_cache` and `.env` in place
   - Replace only built JS / `node_modules` / source from `MMM-SynPhotoSlideshow.bak-*`
4. `pm2 start mm`
5. Confirm slideshow resumes; if new `data/playback-*.json` is incompatible, remove only those state files (not the image cache) to force a fresh cycle

## Do not

- Delete `img_cache` during rollback
- Commit or copy production `.env` into git
- `git push --force` from the development PC as a rollback mechanism
