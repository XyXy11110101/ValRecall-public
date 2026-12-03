import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const vectors = JSON.parse(readFileSync(join(here, 'birthday-vectors.json'), 'utf8')) as {
  version: unknown;
};
const kotlinRules = readFileSync(
  join(here, '../../native/android/app/src/main/java/app/valrecall/mobile/BirthdayRules.kt'),
  'utf8',
);

describe("the phone's Kotlin birthday rules", () => {
  it('declare the version of the shared vectors they replay', () => {
    // A vectors change without the Kotlin mirror, or the other way round, fails here.
    const declared = [...kotlinRules.matchAll(/^\s*const val VECTORS_VERSION = (\d+)\s*$/gm)].map(
      (match) => Number(match[1]),
    );
    expect(declared).toEqual([vectors.version]);
  });
});
