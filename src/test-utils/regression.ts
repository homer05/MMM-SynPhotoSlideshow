/**
 * regression.ts
 *
 * `regressionTest` documents a confirmed defect before it is fixed.
 *
 * - Default: behaves like `test.failing` – the test asserts the CORRECT target
 *   behaviour, therefore it currently fails and Jest reports it as passing
 *   ("expected failure"). Once the defect is fixed Jest reports it as failing,
 *   which forces converting it into a regular `test`.
 * - REGRESSION_EXPECT_FIXED=1: behaves like a regular `test`, exposing the real
 *   assertion failures (used by QA to verify each test fails for the right
 *   reason, and in Gate 2 to track which findings are fixed).
 *
 * Every regressionTest must be paired with an `[EVIDENCE]` test that shares the
 * same setup and passes against the current code, proving the setup is valid.
 */

type TestFn = (
  name: string,
  fn: jest.ProvidesCallback,
  timeout?: number
) => void;

export const expectFixedMode = process.env.REGRESSION_EXPECT_FIXED === '1';

export const regressionTest: TestFn = expectFixedMode
  ? (name, fn, timeout) => test(name, fn, timeout)
  : (name, fn, timeout) => test.failing(name, fn, timeout);
