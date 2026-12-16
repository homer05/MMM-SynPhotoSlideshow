import fs from 'node:fs';

const fail = (message) => {
  process.stderr.write(`${message}\n`);
  process.exit(1);
};

const readJson = () => {
  const body = fs.readFileSync(0, 'utf8').trim();
  if (!body) {
    fail('pm2 jlist returned no process list');
  }
  return JSON.parse(body);
};

const pick = (list, name) => {
  const match = list.find((entry) => {
    if (!entry || typeof entry !== 'object') {
      return false;
    }
    return entry.name === name;
  });
  if (!match) {
    fail(`pm2 process not found: ${name}`);
  }
  return match;
};

const scriptOf = (entry) => {
  const pathValue = entry.pm2_env?.pm_exec_path || entry.pm2_env?.script || entry.script;
  if (typeof pathValue !== 'string' || pathValue.length === 0) {
    fail('pm2 process has no script path');
  }
  return pathValue;
};

const gpuOf = (entry) => {
  const value = entry.pm2_env?.env?.ELECTRON_ENABLE_GPU;
  if (value === 1 || value === '1') {
    return '1';
  }
  return '0';
};

const main = () => {
  const [, , field, name] = process.argv;
  if ((field !== 'script' && field !== 'gpu') || !name) {
    fail('usage: pm2-process.mjs <script|gpu> <name>');
  }
  const entry = pick(readJson(), name);
  if (field === 'script') {
    process.stdout.write(`${scriptOf(entry)}\n`);
    return;
  }
  process.stdout.write(`${gpuOf(entry)}\n`);
};

main();
