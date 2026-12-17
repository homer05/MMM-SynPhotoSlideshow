import fs from 'node:fs';
import path from 'node:path';

const fail = (message) => {
  process.stderr.write(`${message}\n`);
  process.exit(1);
};

const knownKinds = new Set(['ack', 'fail', 'cycle', 'compact']);

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

const parseLine = (line) => {
  try {
    return JSON.parse(line);
  } catch {
    return fail('journal line is not json');
  }
};

const assertKind = (entry) => {
  if (!knownKinds.has(entry.kind)) {
    fail('journal kind is unknown');
  }
};

const assertSource = (entry, source) => {
  if (source && entry.sourceFingerprint && entry.sourceFingerprint !== source) {
    fail('journal source does not match the playback state');
  }
};

const checkLine = (line, source) => {
  if (!line) {
    return;
  }
  const entry = parseLine(line);
  assertKind(entry);
  assertSource(entry, source);
};

const checkJournal = (file, source) => {
  if (!fs.existsSync(file)) {
    return;
  }
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  lines.forEach((line) => {
    checkLine(line, source);
  });
};

const sourcesDisagree = (state, catalog) => {
  if (!state.sourceFingerprint || !catalog.sourceFingerprint) {
    return false;
  }
  return state.sourceFingerprint !== catalog.sourceFingerprint;
};

const checkCatalog = (dir, state) => {
  const catalogFile = path.join(dir, 'catalog.json');
  if (!fs.existsSync(catalogFile)) {
    return;
  }
  const catalog = readJson(catalogFile);
  if (catalog.schemaVersion !== 1) {
    fail('catalog schema is not 1');
  }
  if (sourcesDisagree(state, catalog)) {
    fail('source identity does not match the catalog');
  }
};

const checkInstance = (dir) => {
  const stateFile = path.join(dir, 'playback-state.json');
  if (!fs.existsSync(stateFile)) {
    return;
  }
  const state = readJson(stateFile);
  if (state.schemaVersion !== 1) {
    fail('playback schema is not 1');
  }
  checkCatalog(dir, state);
  checkJournal(path.join(dir, 'playback-journal.log'), state.sourceFingerprint || '');
};

const schemaConstant = (text) => {
  const match = text.match(/PLAYBACK_STATE_SCHEMA = (?<schema>\d+)/u);
  if (!match || !match.groups) {
    return '';
  }
  return match.groups.schema;
};

const schemaCandidates = (previous) => [
  path.join(previous, 'src/backend/playback/types.ts'),
  path.join(previous, 'src/backend/playback/types.js'),
  path.join(previous, 'MMM-SynPhotoSlideshow.js')
];

const readSchema = (previous) => {
  const found = schemaCandidates(previous).find((file) => fs.existsSync(file) && fs.statSync(file).isFile());
  if (!found) {
    return '';
  }
  return schemaConstant(fs.readFileSync(found, 'utf8'));
};

const checkPreviousTree = (previous) => {
  if (!previous || !fs.existsSync(previous)) {
    return;
  }
  if (readSchema(previous) !== '1') {
    fail('previous release schema is incompatible');
  }
};

const checkOne = (instances, name) => {
  const dir = path.join(instances, name);
  if (fs.statSync(dir).isDirectory()) {
    checkInstance(dir);
  }
};

const checkInstances = (root) => {
  const instances = path.join(root, 'instances');
  if (!fs.existsSync(instances)) {
    return;
  }
  fs.readdirSync(instances).forEach((name) => {
    checkOne(instances, name);
  });
};

const main = () => {
  const [root, previous] = process.argv.slice(2);
  if (!root) {
    fail('usage: rollback-compat.mjs <data-dir> [previous-tree]');
  }
  checkInstances(root);
  checkPreviousTree(previous || '');
};

main();
