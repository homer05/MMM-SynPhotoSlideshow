import {fileURLToPath, pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

/*
 * Capture tooling loaded by scripts/capture-playback-state.mjs.
 * Babel resolves the presets from the control worktree root.
 */
const PACKAGES = ['@babel/core', '@babel/preset-typescript', '@babel/preset-env'];

const fail = (message) => {
  process.stderr.write(`deployment tooling preflight: ${message}\n`);
  process.exit(1);
};

const escapes = (relative) => {
  if (relative === '..') {
    return true;
  }
  return relative.startsWith(`..${path.sep}`);
};

const isInside = (candidate, root) => {
  const relative = path.relative(root, candidate);
  if (relative === '') {
    return true;
  }
  if (escapes(relative)) {
    return false;
  }
  return !path.isAbsolute(relative);
};

const withRoot = (options, value) => ({
  ...options,
  controlRoot: path.resolve(value)
});

const withLive = (options, value) => ({
  ...options,
  live: path.resolve(value)
});

const withStaging = (options, value) => ({
  ...options,
  staging: path.resolve(value)
});

const assignOption = (options, token, value) => {
  if (!value) {
    fail(`missing value for ${token}`);
  }
  if (token === '--control-root') {
    return withRoot(options, value);
  }
  if (token === '--live') {
    return withLive(options, value);
  }
  if (token === '--staging') {
    return withStaging(options, value);
  }
  fail(`unknown argument: ${token}`);
  return options;
};

const readOptions = (argv) => {
  const options = {
    controlRoot: '',
    live: '',
    staging: ''
  };
  let index = 0;
  let current = options;
  while (index < argv.length) {
    current = assignOption(current, argv[index], argv[index + 1]);
    index += 2;
  }
  if (current.controlRoot) {
    return current;
  }
  return withRoot(current, fileURLToPath(new URL('..', import.meta.url)));
};

const existingReal = (dir) => {
  if (!dir || !fs.existsSync(dir)) {
    return '';
  }
  try {
    return fs.realpathSync(dir);
  } catch {
    return '';
  }
};

const rejectForeign = (real, options, label) => {
  const live = existingReal(options.live);
  const staging = existingReal(options.staging);
  if (live && isInside(real, live)) {
    fail(`${label} resolved inside the live tree`);
  }
  if (staging && isInside(real, staging)) {
    fail(`${label} resolved inside the staging tree`);
  }
};

const assertInside = (resolvedPath, context, label) => {
  const real = fs.realpathSync(resolvedPath);
  if (!isInside(real, context.modulesReal)) {
    fail(`${label} resolved outside the control worktree node_modules`);
  }
  rejectForeign(real, context.options, label);
  return real;
};

const missingPackage = (name, how) => {
  fail(`missing deployment tooling dependency ${name} (${how}). Install with npm ci in the control worktree. Do not symlink node_modules to staging or live.`);
};

const resolveEsm = (parent, name) => {
  try {
    return fileURLToPath(import.meta.resolve(name, parent));
  } catch {
    missingPackage(name, 'ESM resolution from scripts/capture-playback-state.mjs');
  }
  return '';
};

const resolveRequire = (requireFromPackage, name) => {
  try {
    return requireFromPackage.resolve(name);
  } catch {
    missingPackage(name, 'package resolution from the control worktree');
  }
  return '';
};

const checkPackage = (context, name) => {
  const esmReal = assertInside(resolveEsm(context.parent, name), context, name);
  const requiredReal = assertInside(
    resolveRequire(context.requireFromPackage, name),
    context,
    name
  );
  if (esmReal !== requiredReal) {
    fail(`${name} ESM and package resolution disagree`);
  }
};

const readNodeModules = (controlRoot) => {
  const nodeModules = path.join(controlRoot, 'node_modules');
  let stat = null;
  try {
    stat = fs.lstatSync(nodeModules);
  } catch {
    fail(`node_modules is missing in the control worktree (${controlRoot}). Install with npm ci in that worktree. Do not symlink node_modules to staging or live.`);
  }
  if (stat.isSymbolicLink()) {
    fail('control worktree node_modules is a symlink. Install with npm ci in the control worktree. Do not symlink node_modules to staging or live.');
  }
  if (!stat.isDirectory()) {
    fail('control worktree node_modules is not a directory');
  }
  return nodeModules;
};

const loadRequire = (controlRoot) => {
  const packageJson = path.join(controlRoot, 'package.json');
  if (!fs.existsSync(packageJson) || !fs.lstatSync(packageJson).isFile()) {
    fail('control worktree package.json is missing');
  }
  return createRequire(packageJson);
};

const main = () => {
  const options = readOptions(process.argv.slice(2));
  const nodeModules = readNodeModules(options.controlRoot);
  const context = {
    modulesReal: fs.realpathSync(nodeModules),
    options,
    parent: pathToFileURL(path.join(
      options.controlRoot,
      'scripts',
      'capture-playback-state.mjs'
    )),
    requireFromPackage: loadRequire(options.controlRoot)
  };
  for (const name of PACKAGES) {
    checkPackage(context, name);
  }
};

main();
