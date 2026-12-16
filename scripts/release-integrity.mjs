import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const fail = (message) => {
  process.stderr.write(`${message}\n`);
  process.exit(1);
};

const sha256File = (target) => {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(target, 'r');
  const buffer = Buffer.alloc(1024 * 64);
  try {
    let count = fs.readSync(fd, buffer, 0, buffer.length, null);
    while (count > 0) {
      hash.update(buffer.subarray(0, count));
      count = fs.readSync(fd, buffer, 0, buffer.length, null);
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
};

const modeOf = (target) => {
  const mode = fs.lstatSync(target).mode % 512;
  return mode.toString(8);
};

const inside = (root, target) => {
  const relative = path.relative(root, target);
  if (relative === '') {
    return true;
  }
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    return false;
  }
  return true;
};

const recordLink = (root, abs, rel) => {
  const target = fs.readlinkSync(abs);
  const resolved = path.resolve(path.dirname(abs), target);
  if (!inside(root, resolved)) {
    fail(`symlink escapes release tree: ${rel}`);
  }
  return {
    path: rel,
    type: 'symlink',
    target,
    mode: modeOf(abs)
  };
};

const recordFile = (abs, rel) => ({
  path: rel,
  type: 'file',
  sha256: sha256File(abs),
  mode: modeOf(abs)
});

const recordEntry = (root, abs) => {
  const rel = path.relative(root, abs).replaceAll('\\', '/');
  const stat = fs.lstatSync(abs);
  if (stat.isSymbolicLink()) {
    return recordLink(root, abs, rel);
  }
  if (stat.isFile()) {
    return recordFile(abs, rel);
  }
  return null;
};

const walk = (root, dir, entries) => {
  for (const name of fs.readdirSync(dir)) {
    const abs = path.join(dir, name);
    const stat = fs.lstatSync(abs);
    const recorded = recordEntry(root, abs);
    if (recorded) {
      entries.push(recorded);
    }
    if (stat.isDirectory() && !stat.isSymbolicLink()) {
      walk(root, abs, entries);
    }
  }
};

const describeTree = (root) => {
  const entries = [];
  walk(root, root, entries);
  entries.sort((left, right) => left.path.localeCompare(right.path));
  return {
    trust: 'sha256 detects modification; it is not a signature',
    entries
  };
};

const verifyTree = (root, integrityFile) => {
  const expected = JSON.parse(fs.readFileSync(integrityFile, 'utf8'));
  const actual = describeTree(root);
  if (JSON.stringify(expected.entries) !== JSON.stringify(actual.entries)) {
    fail('prepared release tree does not match its integrity description');
  }
};

const run = () => {
  const args = process.argv.slice(2);
  if (args[0] === '--sha256' && args[1]) {
    process.stdout.write(`${sha256File(args[1])}\n`);
    return;
  }
  if (args[0] === '--verify' && args[1] && args[2]) {
    verifyTree(args[1], args[2]);
    return;
  }
  if (!args[0]) {
    fail('usage: release-integrity.mjs <tree> | --sha256 <file> | --verify <tree> <integrity.json>');
  }
  process.stdout.write(`${JSON.stringify(describeTree(args[0]))}\n`);
};

run();
