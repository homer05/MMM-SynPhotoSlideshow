import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const fail = (message) => {
  process.stderr.write(`${message}\n`);
  process.exit(1);
};

const openWritable = (target) => {
  try {
    return fs.openSync(target, 'r+');
  } catch {
    return fs.openSync(target, 'r');
  }
};

const testMode = () => process.env.IR53_TEST_MODE === '1';

const durabilityStrict = () => {
  if (process.platform === 'linux') {
    return true;
  }
  return process.env.IR53_DURABILITY === 'strict';
};

const fsyncPath = (target) => {
  if (testMode() && process.env.IR53_INJECT_IO === 'fsync-file') {
    fail('injected file fsync failure');
  }
  const fd = openWritable(target);
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
};

const parentFailed = (error) => {
  if (durabilityStrict()) {
    fail(`directory fsync failed: ${error.message}`);
  }
  process.stderr.write('directory fsync not supported on this platform\n');
  return false;
};

const fsyncParent = (target) => {
  if (testMode() && process.env.IR53_INJECT_IO === 'fsync-dir') {
    fail('injected directory fsync failure');
  }
  const parent = path.dirname(target);
  try {
    fsyncPath(parent);
    return true;
  } catch (error) {
    return parentFailed(error);
  }
};

const readStdin = () => fs.readFileSync(0);

const writeTemp = (tmp, body) => {
  const fd = fs.openSync(tmp, 'w', 0o600);
  try {
    fs.writeFileSync(fd, body);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
};

const atomicWrite = (dest) => {
  if (testMode() && process.env.IR53_INJECT_IO === 'fail') {
    fail('injected io failure');
  }
  const body = readStdin();
  const dir = path.dirname(dest);
  fs.mkdirSync(dir, {recursive: true});
  const tmp = `${dest}.tmp-${process.pid}`;
  writeTemp(tmp, body);
  fs.renameSync(tmp, dest);
  fs.chmodSync(dest, 0o600);
  fsyncParent(dest);
};

const assertNewline = (body) => {
  if (body.toString('utf8').endsWith('\n')) {
    return;
  }
  fail('append requires a trailing newline');
};

const appendBody = (dest, body) => {
  const fd = fs.openSync(dest, 'a', 0o600);
  try {
    fs.writeFileSync(fd, body);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
};

const appendLine = (dest) => {
  if (testMode() && process.env.IR53_INJECT_IO === 'fail') {
    fail('injected io failure');
  }
  const body = readStdin();
  const dir = path.dirname(dest);
  fs.mkdirSync(dir, {recursive: true});
  assertNewline(body);
  appendBody(dest, body);
  fs.chmodSync(dest, 0o600);
  fsyncParent(dest);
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

const printSha256 = (target) => {
  process.stdout.write(`${sha256File(target)}\n`);
};

const fsyncSourceParent = (src, dst) => {
  const sourceParent = path.dirname(src);
  const destinationParent = path.dirname(dst);
  if (path.resolve(sourceParent) === path.resolve(destinationParent)) {
    return;
  }
  if (testMode() && process.env.IR53_INJECT_IO === 'fsync-src-dir') {
    fail('injected source directory fsync failure');
  }
  try {
    fsyncPath(sourceParent);
  } catch (error) {
    parentFailed(error);
  }
};

const fsyncMoved = (dst, src) => {
  fsyncPath(dst);
  if (testMode() && process.env.IR53_INJECT_IO === 'fsync-dir') {
    fail('injected directory fsync failure');
  }
  fsyncParent(dst);
  if (!src) {
    return;
  }
  fsyncSourceParent(src, dst);
};

const commands = {
  fsync(target) {
    fsyncPath(target);
    fsyncParent(target);
  },
  'fsync-moved': fsyncMoved,
  'atomic-write': atomicWrite,
  'append-line': appendLine,
  sha256: printSha256
};

const run = () => {
  const [, , command, target, extra] = process.argv;
  if (!command || !target) {
    fail('usage: durable-io.mjs <fsync|fsync-moved|atomic-write|append-line|sha256> <path> [src]');
  }
  const action = commands[command];
  if (!action) {
    fail(`unknown command: ${command}`);
  }
  if (command === 'fsync-moved') {
    action(target, extra);
    return;
  }
  action(target);
};

run();
