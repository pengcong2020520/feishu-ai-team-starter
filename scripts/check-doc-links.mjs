// Check repository-local Markdown links and GitHub-style heading anchors.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { encoding: 'utf8' }).split('\0');
const withoutFences = text => text.replace(/^(```|~~~)[\s\S]*?^\1[^\n]*$/gm, '');
const anchors = file => {
  const text = withoutFences(readFileSync(file, 'utf8'));
  const result = new Set(), counts = new Map();
  for (const match of text.matchAll(/^#{1,6}\s+(.+?)\s*#*$/gm)) {
    const slug = match[1].replace(/<[^>]*>/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').toLowerCase()
      .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '').replace(/\s/g, '-');
    const n = counts.get(slug) || 0;
    result.add(n ? `${slug}-${n}` : slug); counts.set(slug, n + 1);
  }
  for (const match of text.matchAll(/(?:id|name)=["']([^"']+)["']/g)) result.add(match[1]);
  return result;
};
const errors = [];
for (const file of new Set(files.filter(f => f.endsWith('.md') && existsSync(f)))) {
  const text = withoutFences(readFileSync(file, 'utf8')).replace(/`[^`\n]+`/g, '');
  for (const match of text.matchAll(/\]\(([^\s)]+)(?:\s+"[^"]*")?\)/g)) {
    const url = match[1];
    if (/^[a-z][a-z\d+.-]*:/i.test(url) || url.startsWith('/')) continue;
    const [target, fragment] = decodeURIComponent(url).split('#');
    const dest = target ? path.resolve(path.dirname(file), target) : path.resolve(file);
    if (!existsSync(dest)) errors.push(`${file}: missing file ${url}`);
    else if (fragment && dest.endsWith('.md') && !anchors(dest).has(fragment)) errors.push(`${file}: missing anchor ${url}`);
  }
}
if (readFileSync('README.md', 'utf8').trimEnd().split('\n').length > 120) errors.push('README.md: exceeds 120 lines');
if (errors.length) { console.error(errors.join('\n')); process.exitCode = 1; }
else console.log('Markdown files, heading anchors and README length pass.');
