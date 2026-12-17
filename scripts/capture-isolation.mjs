import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const persistenceNames = () => [
  'playback-state.json',
  'playback-state.json.bak',
  'playback-journal.log',
  'catalog.json',
  'catalog.json.bak',
  'legacy-tracker-migration.done',
  'legacy-flat-data.migrated'
];

const sha256File = (file) => {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(file));
  return hash.digest('hex');
};

const hashPersistence = (dir) => {
  const hashes = {};
  for (const name of persistenceNames()) {
    const file = path.join(dir, name);
    if (fs.existsSync(file) && fs.lstatSync(file).isFile()) {
      hashes[name] = sha256File(file);
    }
  }
  return hashes;
};

const copyOne = (src, dest, name) => {
  const from = path.join(src, name);
  if (!fs.existsSync(from) || fs.lstatSync(from).isSymbolicLink()) {
    return;
  }
  if (!fs.lstatSync(from).isFile()) {
    return;
  }
  fs.copyFileSync(from, path.join(dest, name));
};

const copyPersistence = (src, dest) => {
  fs.mkdirSync(dest, {recursive: true});
  for (const name of persistenceNames()) {
    copyOne(src, dest, name);
  }
};

const stageCopy = (context, isolated) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ir53-state-'));
  if (!context.instanceKey) {
    copyPersistence(isolated, tempRoot);
    return tempRoot;
  }
  const tempData = path.join(tempRoot, 'data');
  copyPersistence(isolated, path.join(tempData, 'instances', context.instanceKey));
  return tempData;
};

export const withCycleEvents = (summary, dir) => {
  const journal = path.join(dir, 'playback-journal.log');
  if (!fs.existsSync(journal) || !fs.lstatSync(journal).isFile()) {
    return {
      ...summary,
      cycleEvents: []
    };
  }
  const cycleEvents = fs.readFileSync(journal, 'utf8').split('\n').flatMap((line) => {
    if (!line) {
      return [];
    }
    try {
      const parsed = JSON.parse(line);
      if (parsed.kind !== 'cycle') {
        return [];
      }
      return [{
        seq: parsed.seq,
        cycleId: parsed.cycleId,
        sourceFingerprint: parsed.sourceFingerprint || ''
      }];
    } catch {
      return [];
    }
  });
  return {
    ...summary,
    cycleEvents
  };
};

export const isolateAndLoad = async (context, isolated, loadState) => {
  const before = hashPersistence(isolated);
  const tempData = stageCopy(context, isolated);
  const summary = await loadState({
    ...context,
    dataDir: tempData
  });
  const after = hashPersistence(isolated);
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    throw new Error('capture changed persistence bytes');
  }
  return summary;
};
