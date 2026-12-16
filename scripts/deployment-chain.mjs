import fs from 'node:fs';

const fail = (message) => {
  process.stderr.write(`${message}\n`);
  process.exit(1);
};
const emit = (chain) => {
  process.stdout.write(`${JSON.stringify(chain)}\n`);
};
const load = (file) => {
  if (!fs.existsSync(file)) {
    return null;
  }
  return JSON.parse(fs.readFileSync(file, 'utf8'));
};
const entryOf = (chain, id) => {
  if (!id || !Object.hasOwn(chain.entries, id)) {
    return null;
  }
  return chain.entries[id];
};

const assertShape = (chain) => {
  if (!chain || typeof chain.livePath !== 'string' || !chain.entries) {
    fail('ambiguous deployment chain');
  }
  if (chain.activeId && !entryOf(chain, chain.activeId)) {
    fail('ambiguous deployment chain');
  }
  if (chain.openId && !entryOf(chain, chain.openId)) {
    fail('ambiguous deployment chain');
  }
};

const requireLive = (chain, livePath) => {
  if (chain.livePath !== livePath) {
    fail('chain live path mismatch');
  }
};

const blank = (livePath) => ({
  livePath,
  activeId: '',
  openId: '',
  entries: {}
});

const sameOpen = (chain, id, transactionId) => {
  const entry = entryOf(chain, id);
  if (!entry || chain.openId !== id) {
    return false;
  }
  if (entry.transactionId !== transactionId) {
    fail('transaction id mismatch');
  }
  return true;
};

const alreadyActive = (chain, id, transactionId) => {
  const entry = entryOf(chain, id);
  if (!entry || chain.activeId !== id || entry.state !== 'COMMITTED') {
    return false;
  }
  if (entry.transactionId !== transactionId) {
    fail('transaction id mismatch');
  }
  return true;
};

const rejectStale = (chain, id) => {
  const entry = entryOf(chain, id);
  if (!entry) {
    return;
  }
  if (entry.state === 'SUPERSEDED' || entry.state === 'ROLLED_BACK') {
    fail('stale deployment');
  }
  if (chain.activeId && chain.activeId !== id && entry.state === 'COMMITTED') {
    fail('stale deployment');
  }
};

const recordOpen = (chain, request) => {
  chain.entries[request.id] = {
    transactionId: request.transactionId,
    previousId: chain.activeId,
    identity: request.identity,
    backup: request.backup,
    state: 'OPEN'
  };
  chain.openId = request.id;
  return chain;
};

const openTransaction = (chain, request) => {
  assertShape(chain);
  requireLive(chain, request.livePath);
  if (chain.openId && chain.openId !== request.id) {
    fail('another transaction is open');
  }
  if (sameOpen(chain, request.id, request.transactionId)) {
    return chain;
  }
  if (alreadyActive(chain, request.id, request.transactionId)) {
    return chain;
  }
  rejectStale(chain, request.id);
  return recordOpen(chain, request);
};

const supersedePrevious = (chain, entry) => {
  if (!entry.previousId) {
    return;
  }
  const previous = entryOf(chain, entry.previousId);
  if (previous && previous.state === 'COMMITTED') {
    previous.state = 'SUPERSEDED';
  }
};

const storeCommit = (chain, id, identity) => {
  const entry = entryOf(chain, id);
  entry.state = 'COMMITTED';
  entry.identity = identity;
  chain.activeId = id;
  chain.openId = '';
  return chain;
};

const commitTransaction = (chain, id, identity) => {
  assertShape(chain);
  const entry = entryOf(chain, id);
  if (!entry) {
    fail('deployment is not in the chain');
  }
  if (chain.openId && chain.openId !== id) {
    fail('another transaction is open');
  }
  if (entry.state === 'SUPERSEDED' || entry.state === 'ROLLED_BACK') {
    fail('stale deployment');
  }
  supersedePrevious(chain, entry);
  return storeCommit(chain, id, identity);
};

const identityMatches = (entry, installed) => {
  if (entry.state !== 'COMMITTED') {
    return true;
  }
  return entry.identity === installed;
};

const requireCurrent = (chain, id) => {
  if (chain.activeId !== id && chain.openId !== id) {
    fail('stale deployment');
  }
  if (chain.openId && chain.openId !== id) {
    fail('another transaction is open');
  }
};

const requireBackup = (entry, request) => {
  if (entry.backup !== request.backup) {
    fail('backup is not the chain backup');
  }
  if (!identityMatches(entry, request.installed)) {
    fail('identity does not match the chain');
  }
};

const assertRollback = (chain, request) => {
  assertShape(chain);
  requireLive(chain, request.livePath);
  const entry = entryOf(chain, request.id);
  if (!entry) {
    fail('deployment is not in the chain');
  }
  if (entry.state === 'SUPERSEDED' || entry.state === 'ROLLED_BACK') {
    fail('stale deployment');
  }
  requireCurrent(chain, request.id);
  requireBackup(entry, request);
};

const restorePrevious = (chain, previousId) => {
  if (!previousId) {
    chain.activeId = '';
    return chain;
  }
  const previous = entryOf(chain, previousId);
  if (!previous) {
    fail('ambiguous deployment chain');
  }
  previous.state = 'COMMITTED';
  chain.activeId = previousId;
  return chain;
};

const requireRollbackEntry = (chain, id) => {
  const entry = entryOf(chain, id);
  if (!entry) {
    fail('deployment is not in the chain');
  }
  if (entry.state === 'ROLLED_BACK') {
    return null;
  }
  if (chain.activeId !== id && chain.openId !== id) {
    fail('stale deployment');
  }
  return entry;
};

const markRolledBack = (chain, id) => {
  assertShape(chain);
  const entry = requireRollbackEntry(chain, id);
  if (!entry) {
    return chain;
  }
  const {previousId} = entry;
  entry.state = 'ROLLED_BACK';
  chain.openId = '';
  return restorePrevious(chain, previousId);
};

const requestOf = ([livePath, id, transactionId, identity, backup]) => ({
  livePath,
  id,
  transactionId,
  identity,
  backup
});

const rollbackRequest = ([livePath, id, installed, backup]) => ({
  livePath,
  id,
  installed,
  backup
});

const commandOpen = (argv) => {
  const [, , , , , file] = argv;
  const request = requestOf(argv);
  const loaded = load(file);
  const chain = loaded || blank(request.livePath);
  emit(openTransaction(chain, request));
};

const commandCommit = ([id, identity, file]) => {
  const loaded = load(file);
  if (!loaded) {
    fail('deployment chain is missing');
  }
  emit(commitTransaction(loaded, id, identity));
};

const commandAssert = (argv) => {
  const [, , , , file] = argv;
  const loaded = load(file);
  if (!loaded) {
    fail('deployment chain is missing');
  }
  assertRollback(loaded, rollbackRequest(argv));
};

const commandRolledBack = ([id, file]) => {
  const loaded = load(file);
  if (!loaded) {
    fail('deployment chain is missing');
  }
  emit(markRolledBack(loaded, id));
};

const commandShow = ([file]) => {
  const loaded = load(file);
  if (!loaded) {
    fail('deployment chain is missing');
  }
  assertShape(loaded);
  process.stdout.write(`${loaded.activeId}\n`);
};

const commands = {
  open: commandOpen,
  commit: commandCommit,
  assert: commandAssert,
  'mark-rolled-back': commandRolledBack,
  show: commandShow
};

const main = () => {
  const [command, ...argv] = process.argv.slice(2);
  const action = commands[command];
  if (!action) {
    fail('usage: deployment-chain.mjs <open|commit|assert|mark-rolled-back|show>');
  }
  action(argv);
};

main();
