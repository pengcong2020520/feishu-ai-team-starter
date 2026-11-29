import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const names = [
  'src/flow/cards.mjs',
  'src/flow/chat.mjs',
  'src/flow/guide.mjs',
  'src/flow/index.mjs',
  'src/flow/stages.mjs',
  'src/flow/validate.mjs',
  'web/app.css',
  'web/app.js',
  'web/index.html',
];
const manifestPath = path.join(root, 'docs/changelog/legacy-freeze.json');
const actual = Object.fromEntries(await Promise.all(names.map(async name => [
  name, createHash('sha256').update(await readFile(path.join(root, name))).digest('hex'),
])));

if (process.argv.includes('--refresh')) {
  await writeFile(manifestPath, `${JSON.stringify({ files: actual }, null, 2)}\n`);
  console.log('Updated legacy freeze manifest. Review this diff before committing.');
} else {
  const expected = JSON.parse(await readFile(manifestPath, 'utf8')).files;
  const changed = [...new Set([...Object.keys(expected), ...Object.keys(actual)])]
    .filter(name => expected[name] !== actual[name]);
  if (changed.length) {
    console.error('Read-only legacy source changed. Review it and run node scripts/check-legacy-freeze.mjs --refresh if intentional:');
    for (const name of changed) console.error(`  ${name}`);
    process.exitCode = 1;
  } else {
    console.log('Legacy source matches the read-only archive manifest.');
  }
}
