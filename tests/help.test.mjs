import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const KIT = join(dirname(fileURLToPath(import.meta.url)), '..');
const help = await readFile(join(KIT, 'skills/adlc-help/SKILL.md'), 'utf8');

test('every kit skill has a row in adlc-help', async () => {
  const skills = (await readdir(join(KIT, 'skills'), { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
  const missing = skills.filter((s) => !help.includes('| \`' + s + '\` |'));
  assert.deepEqual(missing, []);
});

test('every lc command has a row in adlc-help', async () => {
  const commands = (await readdir(join(KIT, 'bin'))).filter((f) => f.startsWith('lc-') && f !== 'lc-lib.sh');
  const missing = commands.filter((c) => !new RegExp('\\| `' + c + '[ `]').test(help));
  assert.deepEqual(missing, []);
});
