/* eslint-disable no-console, no-ternary, no-plusplus, capitalized-comments */
/**
 * Runs the Jest suite once and classifies every result:
 *
 * - known legacy failure      listed in scripts/known-test-failures.json
 * - open finding              [REGRESSION] test (expected failure via regressionTest)
 * - evidence                  [EVIDENCE] test documenting current defective behaviour
 * - unexpected failure        anything else that fails  -> exit code 1
 *
 * Usage:
 *   node scripts/test-report.mjs                 default mode (regressionTest = test.failing)
 *   node scripts/test-report.mjs --expect-fixed  REGRESSION_EXPECT_FIXED=1 (shows which findings are fixed)
 *   node scripts/test-report.mjs [jest path filters...]
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(?<drive>[A-Za-z]:)/u, '$<drive>')), '..');
const args = process.argv.slice(2);
const expectFixed = args.includes('--expect-fixed');
const filters = args.filter((arg) => !arg.startsWith('--'));
const outDir = path.join(root, 'output', 'test-report');
const outFile = path.join(outDir, expectFixed ? 'jest-expect-fixed.json' : 'jest.json');

mkdirSync(outDir, { recursive: true });

const jestBin = require.resolve('jest/bin/jest');
const env = { ...process.env };
if (expectFixed) {
  env.REGRESSION_EXPECT_FIXED = '1';
} else {
  delete env.REGRESSION_EXPECT_FIXED;
}

spawnSync(process.execPath, [jestBin, '--ci', '--silent', '--json', `--outputFile=${outFile}`, ...filters], {
  cwd: root,
  env,
  stdio: ['ignore', 'ignore', 'inherit']
});

const results = JSON.parse(readFileSync(outFile, 'utf8'));
const known = JSON.parse(readFileSync(path.join(root, 'scripts', 'known-test-failures.json'), 'utf8'));
const knownSet = new Set(known.failures.map((failure) => `${failure.file}::${failure.test}`));

const summary = {
  mode: expectFixed ? 'expect-fixed' : 'default',
  totals: {
    suites: results.numTotalTestSuites,
    tests: results.numTotalTests,
    passed: results.numPassedTests,
    failed: results.numFailedTests
  },
  knownLegacyFailures: [],
  knownLegacyNowPassing: [],
  openFindings: [],
  fixedFindings: [],
  evidence: { passed: 0, failed: [] },
  unexpectedFailures: [],
  suiteErrors: []
};

const seenKnown = new Set();
for (const suite of results.testResults) {
  const file = `src/${suite.name.split(/[\\/]src[\\/]/u)[1].replace(/\\/gu, '/')}`;
  if (suite.assertionResults.length === 0 && suite.status === 'failed') {
    summary.suiteErrors.push({ file, message: (suite.message || '').split('\n').slice(0, 5).join(' ') });
  }
  for (const test of suite.assertionResults) {
    const key = `${file}::${test.fullName}`;
    const isRegression = test.fullName.includes('[REGRESSION]');
    const isEvidence = test.fullName.includes('[EVIDENCE]');
    const failed = test.status === 'failed';
    const firstLine = (test.failureMessages[0] || '').split('\n').find((line) => line.trim()) || '';

    if (knownSet.has(key)) {
      seenKnown.add(key);
      if (failed) {
        summary.knownLegacyFailures.push(key);
      } else {
        summary.knownLegacyNowPassing.push(key);
      }
    } else if (isRegression) {
      /*
       * default mode: passed == still failing internally == finding open
       * expect-fixed mode: failed == finding open, passed == fixed
       */
      const open = expectFixed ? failed : !failed;
      if (open) {
        summary.openFindings.push({ key, reason: expectFixed ? firstLine.trim().slice(0, 200) : 'expected failure' });
      } else if (expectFixed) {
        summary.fixedFindings.push(key);
      } else {
        summary.unexpectedFailures.push({ key, reason: 'regressionTest passed its assertion: finding fixed? convert to test()' });
      }
    } else if (isEvidence) {
      if (failed) {
        summary.evidence.failed.push({ key, reason: firstLine.trim().slice(0, 200) });
      } else {
        summary.evidence.passed++;
      }
    } else if (failed) {
      summary.unexpectedFailures.push({ key, reason: firstLine.trim().slice(0, 200) });
    }
  }
}

const notExecutedKnown = [...knownSet].filter((key) => !seenKnown.has(key));
writeFileSync(path.join(outDir, `summary-${summary.mode}.json`), `${JSON.stringify(summary, null, 2)}\n`);

console.log(`\n=== Test report (${summary.mode}) ===`);
console.log(`Suites: ${summary.totals.suites}  Tests: ${summary.totals.tests}  Jest passed: ${summary.totals.passed}  Jest failed: ${summary.totals.failed}`);
console.log(`Known legacy failures:        ${summary.knownLegacyFailures.length} (of ${known.count} listed${filters.length ? ', filtered run' : ''})`);
console.log(`Known legacy now passing:     ${summary.knownLegacyNowPassing.length}`);
console.log(`Open findings ([REGRESSION]): ${summary.openFindings.length}`);
if (expectFixed) console.log(`Fixed findings:               ${summary.fixedFindings.length}`);
console.log(`Evidence tests passed:        ${summary.evidence.passed}  failed: ${summary.evidence.failed.length}`);
console.log(`Suite errors:                 ${summary.suiteErrors.length}`);
console.log(`UNEXPECTED failures:          ${summary.unexpectedFailures.length}`);
for (const item of summary.unexpectedFailures) console.log(`  ! ${item.key}\n    ${item.reason}`);
for (const item of summary.evidence.failed) console.log(`  ! evidence failed: ${item.key}\n    ${item.reason}`);
for (const item of summary.suiteErrors) console.log(`  ! suite error: ${item.file}: ${item.message}`);
if (!filters.length && notExecutedKnown.length) console.log(`Known failures not executed (renamed/removed?): ${notExecutedKnown.length}`);
console.log(`Details: ${path.relative(root, path.join(outDir, `summary-${summary.mode}.json`))}`);

// In expect-fixed mode open findings fail by design; only unexpected problems count
const problems =
  summary.unexpectedFailures.length + summary.suiteErrors.length + (expectFixed ? 0 : summary.evidence.failed.length);
process.exit(problems > 0 ? 1 : 0);
