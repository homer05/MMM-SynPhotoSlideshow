# Release process (homer05)

**Canonical repository:** https://github.com/homer05/MMM-SynPhotoSlideshow  
There is no upstream sync with the original Spydersoft project. Do not add an `upstream` remote for routine work.

**Do not** run `git pull` inside the live MagicMirror module directory.  
**Do not** push from the development PC without an explicit operator approval.

## Flow

```text
Windows / Cursor
  → commit on feature or main
  → push to github.com/homer05/MMM-SynPhotoSlideshow   (only with approval)
  → create / publish a release tag
  → on the Raspberry Pi: git clone the tag into a staging directory
  → ARM64 npm ci + build + tests in staging
  → controlled directory swap (DEPLOYMENT.md)
  → health checks
  → rollback via directory swap if needed (ROLLBACK.md)
```

## Preserve across every update

These must survive every release. Prefer `mv` on the same filesystem over copying large trees:

| Asset                               | Notes                                                           |
| ----------------------------------- | --------------------------------------------------------------- |
| `.env`                              | Never commit. Move from the previous tree.                      |
| `img_cache/`                        | Large. Rename/move, never `cp -a` the whole module as a backup. |
| `photo_metadata.json` (+ `.backup`) | Move with the previous tree.                                    |
| `data/`                             | Catalog, playback state, journal / instance dirs.               |
| Legacy tracker files                | Module-local and MagicMirror-root trackers if present.          |
| Previous code + `node_modules`      | Keep as `MMM-SynPhotoSlideshow.prev-<stamp>` until healthy.     |

## Staging rules

1. Clone or unpack the tagged release **outside** the live module path.
2. Install and build on the Pi (`npm ci`, `npm run build`).  
   Do **not** use `npm ci --omit=dev` as the install: `postinstall` needs Rollup. After a successful build and any tests, `npm prune --omit=dev` is allowed.
3. Stop the MagicMirror process (`pm2 stop mm`) before moving runtime data.
4. Rename the live module, move runtime data onto the new tree, then start `mm`.
5. On failure, move runtime data back and restore the previous directory name.

Full command sequence: [DEPLOYMENT.md](DEPLOYMENT.md).  
Rollback: [ROLLBACK.md](ROLLBACK.md).

## First start after instance isolation

If playback files still live in flat `data/` (not under `data/instances/<instanceKey>/`), set `PLAYBACK_MIGRATE_LEGACY_DATA=true` for **one** start only. That copies catalog / state / journal once and does not touch `img_cache`. Then set the flag back to `false`.

## Tagging (development PC)

After an approved release candidate:

```bash
# example – run only with operator approval
git tag -a vX.Y.Z -m "Release vX.Y.Z"
# git push origin vX.Y.Z    # only with explicit push approval
```

Clone on the Pi by tag into staging, never into the live module path:

```bash
git clone --branch vX.Y.Z --depth 1 \
  https://github.com/homer05/MMM-SynPhotoSlideshow.git \
  /home/pi/staging/MMM-SynPhotoSlideshow-vX.Y.Z
```

Adjust the staging path to the operator’s layout. Keep staging and the live module on the same filesystem so `img_cache` moves are renames.
