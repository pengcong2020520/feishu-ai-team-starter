// Check repository-local Markdown links without contacting external services.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { encoding: 'utf8' }).split('\0');
const errors = [];
for (const file of new Set(files.filter(f => f.endsWith('.md') && existsSync(f)))) {
  const text = readFileSync(file, 'utf8').replace(/^(```|~~~)[\s\S]*?^\1[^\n]*$/gm, '').replace(/`[^`\n]+`/g, '');
  for (const match of text.matchAll(/\]\(([^\s)]+)(?:\s+"[^"]*")?\)/g)) {
    const url = match[1];
    if (/^[a-z][a-z\d+.-]*:/i.test(url) || url.startsWith('#')) continue;
    const target = decodeURIComponent(url.split('#')[0]);
    if (!target || target.startsWith('/')) continue;
    if (!existsSync(path.resolve(path.dirname(file), target))) errors.push(`${file}: ${url}`);
  }
}
if (errors.length) { console.error(errors.join('\n')); process.exitCode = 1; }
else console.log('Repository-local Markdown links resolve.');
