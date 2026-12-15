/**
 * @jest-environment node
 *
 * F28 – .gitignore / .cursorignore coverage for persistent module data.
 * Fixed as Gate 1 hygiene (no application-code change).
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { isGitIgnored } from './helpers';

const ROOT = path.resolve(__dirname, '../../..');

describe('[F28] gitignore / cursorignore coverage', () => {
  const gitignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');

  test('[FIXED][F28] photo_metadata.json and image_display_debug.log are gitignored', () => {
    expect(isGitIgnored(gitignore, 'photo_metadata.json')).toBe(true);
    expect(isGitIgnored(gitignore, 'photo_metadata.json.backup')).toBe(true);
    expect(isGitIgnored(gitignore, 'photo_metadata.json.tmp')).toBe(true);
    expect(isGitIgnored(gitignore, 'image_display_debug.log')).toBe(true);
  });

  test('[FIXED][F28] .cursorignore exists and mentions photo_metadata.json', () => {
    const cursorignorePath = path.join(ROOT, '.cursorignore');
    expect(fs.existsSync(cursorignorePath)).toBe(true);
    expect(fs.readFileSync(cursorignorePath, 'utf8')).toMatch(
      /photo_metadata\.json/u
    );
  });
});
