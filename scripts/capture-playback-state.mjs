import {fileURLToPath, pathToFileURL} from 'node:url';
import {isolateAndLoad, withCycleEvents} from './capture-isolation.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {transformSync} from '@babel/core';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const SOURCE_FILES = [
  'src/backend/Logger.ts',
  'src/backend/playback/types.ts',
  'src/backend/playback/DataDirectory.ts',
  'src/backend/playback/PlaybackStateStore.ts',
  'src/backend/catalog/CatalogStore.ts'
];

const babelOptions = (sourcePath) => ({
  filename: sourcePath,
  cwd: repoRoot,
  babelrc: false,
  configFile: false,
  presets: [
    ['@babel/preset-typescript', {onlyRemoveTypeImports: true}],
    ['@babel/preset-env', {modules: 'commonjs', targets: {node: '22'}}]
  ]
});

const compileOne = (outDir, rel) => {
  const sourcePath = path.join(repoRoot, rel);
  const source = fs.readFileSync(sourcePath, 'utf8');
  const result = transformSync(source, babelOptions(sourcePath));
  if (!result || !result.code) {
    throw new Error(`compile failed: ${rel}`);
  }
  const dest = path.join(outDir, rel.replace(/\.ts$/u, '.js'));
  fs.mkdirSync(path.dirname(dest), {recursive: true});
  fs.writeFileSync(dest, result.code);
};

const compileSources = () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ir53-capture-'));
  for (const rel of SOURCE_FILES) {
    compileOne(outDir, rel);
  }
  return outDir;
};

const readSchemaVersion = (file) => {
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (parsed && typeof parsed.schemaVersion === 'number') {
    return parsed.schemaVersion;
  }
  return null;
};

const strings = (value) => {
  if (Array.isArray(value)) {
    return value;
  }
  return [];
};

const completedCyclesOf = (state) => {
  if (typeof state.completedCycles === 'number') {
    return state.completedCycles;
  }
  return null;
};

const summarizeState = (state) => ({
  schemaVersion: state.schemaVersion,
  schemaStatus: 'ok',
  sourceFingerprint: state.sourceFingerprint || '',
  catalogFingerprint: state.fingerprint || '',
  cycleId: state.cycleId,
  completedCycles: completedCyclesOf(state),
  journalWatermark: state.journalWatermark || 0,
  displayedCount: strings(state.displayed).length,
  displayedKeys: strings(state.displayed),
  pendingCount: strings(state.pending).length,
  pendingKeys: strings(state.pending),
  newcomerCount: strings(state.newcomerKeys).length,
  newcomerKeys: strings(state.newcomerKeys),
  unexpectedRepeats: state.unexpectedRepeats || 0,
  quarantineKeys: Object.keys(state.quarantined || {}),
  retryCount: Object.keys(state.retries || {}).length
});

const missingSummary = (instanceKey) => ({
  instanceKey,
  schemaStatus: 'missing',
  schemaVersion: null
});

const incompatibleSummary = (instanceKey, schemaVersion) => ({
  instanceKey,
  schemaStatus: 'incompatible',
  schemaVersion
});

const withCatalog = (summary, snap) => {
  if (!snap || !snap.fingerprint) {
    return summary;
  }
  return {
    ...summary,
    catalogFingerprint: snap.fingerprint
  };
};

const unreadable = (context) => ({
  instanceKey: context.instanceKey,
  schemaStatus: 'unreadable',
  schemaVersion: context.schemaVersion
});

const loadState = async (context) => {
  const store = new context.Store(context.moduleRoot, context.dataDir, {
    instanceKey: context.instanceKey
  });
  const state = await store.load();
  if (!state) {
    return unreadable(context);
  }
  const catalog = new context.Catalog(context.moduleRoot, context.dataDir, {
    instanceKey: context.instanceKey
  });
  const snap = await catalog.load(state.sourceFingerprint);
  const summary = summarizeState(state);
  return withCatalog({
    ...summary,
    instanceKey: context.instanceKey
  }, snap);
};

const instanceDir = (context) => {
  if (context.instanceKey) {
    return path.join(context.dataDir, 'instances', context.instanceKey);
  }
  return context.dataDir;
};

const captureInstance = (context) => {
  const isolated = instanceDir(context);
  if (!fs.existsSync(isolated)) {
    return missingSummary(context.instanceKey);
  }
  const stateFile = path.join(isolated, 'playback-state.json');
  if (!fs.existsSync(stateFile)) {
    return missingSummary(context.instanceKey);
  }
  const schemaVersion = readSchemaVersion(stateFile);
  if (schemaVersion !== 1) {
    return incompatibleSummary(context.instanceKey, schemaVersion);
  }
  return isolateAndLoad({
    ...context,
    schemaVersion
  }, isolated, loadState).then((summary) => withCycleEvents(summary, isolated));
};

const loadConstructor = (mod) => {
  let candidate = mod;
  if (mod && mod.default) {
    candidate = mod.default;
  }
  if (typeof candidate === 'function') {
    return candidate;
  }
  if (candidate && typeof candidate.default === 'function') {
    return candidate.default;
  }
  throw new Error('compiled module has no constructor');
};

const listInstanceKeys = (dataDir) => {
  const root = path.join(dataDir, 'instances');
  if (!fs.existsSync(root)) {
    return [];
  }
  return fs.readdirSync(root, {withFileTypes: true})
    .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
    .map((entry) => entry.name);
};

const withField = (args, field, value) => {
  if (!value) {
    throw new Error(`missing value for ${field}`);
  }
  return {
    ...args,
    [field]: value
  };
};

const readArg = (args, argv, index) => {
  const token = argv[index];
  const value = argv[index + 1];
  if (token === '--module-root') {
    return {
      args: withField(args, 'moduleRoot', value),
      index: index + 2
    };
  }
  if (token === '--data-dir') {
    return {
      args: withField(args, 'dataDir', value),
      index: index + 2
    };
  }
  if (token === '--instance-key') {
    return {
      args: withField(args, 'instanceKey', value),
      index: index + 2
    };
  }
  throw new Error(`unknown argument: ${token}`);
};

const assignArgs = (argv) => {
  let args = {
    moduleRoot: '',
    dataDir: '',
    instanceKey: ''
  };
  let index = 0;
  while (index < argv.length) {
    const step = readArg(args, argv, index);
    ({args, index} = step);
  }
  return args;
};

const parseArgs = (argv) => {
  const args = assignArgs(argv);
  if (!args.moduleRoot || !args.dataDir) {
    throw new Error('usage: capture-playback-state.mjs --module-root DIR --data-dir DIR [--instance-key KEY]');
  }
  return args;
};

const compiledUrl = (outDir, rel) => pathToFileURL(path.join(outDir, rel)).href;

const selectedKeys = (args) => {
  if (args.instanceKey) {
    return [args.instanceKey];
  }
  return listInstanceKeys(args.dataDir);
};

const captureAll = async (args) => {
  const outDir = compileSources();
  const Store = loadConstructor(await import(compiledUrl(
    outDir,
    'src/backend/playback/PlaybackStateStore.js'
  )));
  const Catalog = loadConstructor(await import(compiledUrl(
    outDir,
    'src/backend/catalog/CatalogStore.js'
  )));
  const keys = selectedKeys(args);
  return Promise.all(keys.map((key) => captureInstance({
    Store,
    Catalog,
    moduleRoot: args.moduleRoot,
    dataDir: args.dataDir,
    instanceKey: key
  })));
};

const listing = (dataDir) => {
  if (!fs.existsSync(dataDir)) {
    return [];
  }
  return fs.readdirSync(dataDir);
};

const main = async () => {
  const args = parseArgs(process.argv.slice(2));
  const before = listing(args.dataDir);
  const instances = await captureAll(args);
  const after = listing(args.dataDir);
  if (before.join('\n') !== after.join('\n')) {
    throw new Error('capture changed the data directory listing');
  }
  process.stdout.write(`${JSON.stringify({instances})}\n`);
};

if (process.argv[1] && process.argv[1].endsWith('capture-playback-state.mjs')) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  });
}
