import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { taskFor } from '../src/flow/stages.mjs';

const skillRoots = ['team-skills/skills', 'team-packages/web-studio/skills'];
const readSkill = (root, name) => readFile(new URL(`../${root}/${name}/SKILL.md`, import.meta.url), 'utf8');
const repoRoot = fileURLToPath(new URL('../', import.meta.url));

async function sourceFiles(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await sourceFiles(file));
    else if (/\.(?:md|json|txt|html|ya?ml)$/i.test(entry.name)) files.push(file);
  }
  return files;
}

function regexExcludes(cases) {
  return cases.flatMap(item => (item.l1Assertions?.checks ?? [])
    .filter(check => check.type === 'regexExclude')
    .map(({ id, pattern, patterns, flags }) => ({
      caseId: item.id, id,
      ...(pattern ? { pattern } : {}),
      ...(patterns ? { patterns } : {}),
      ...(flags ? { flags } : {}),
    })));
}

test('网页走查的逐屏 note 与阶段提示保持用户可读的同一口径', async () => {
  assert.match(taskFor('walkthrough'), /每屏的说明写用户在页面上看到了什么，不写函数名和代码/);
  for (const root of skillRoots) {
    const skill = await readSkill(root, 'flow-walkthrough');
    const noteRule = skill.split('\n').find(line => line.startsWith('note 写一句'));
    assert.ok(noteRule, `${root}: 缺少逐屏 note 规则`);
    assert.match(noteRule, /普通用户.*实际看到或没有看到什么/, root);
    assert.match(noteRule, /绝不在面向用户的 note 中引用/, root);
    for (const detail of ['JavaScript 函数名', 'CSS 选择器', 'DOM API', '代码片段']) {
      assert.ok(noteRule.includes(detail), `${root}: note 未排除 ${detail}`);
    }
    assert.doesNotMatch(skill, /note 写[^。\n]*(?:引用|列出|标注)[^。\n]*(?:源码|函数|代码|元素)/, root);
  }
});

test('网页走查在 reproduce 留下实际缺失的直达地址', async () => {
  for (const root of skillRoots) {
    const skill = await readSkill(root, 'flow-walkthrough');
    const reproduceRule = skill.split('\n').find(line => line.startsWith('- `reproduce`'));
    assert.ok(reproduceRule, `${root}: 缺少 reproduce 规则`);
    assert.match(reproduceRule, /若状态缺少地址直达.*真实操作步骤.*末尾写「缺失直达地址 #state=<状态 id>」/, root);
    assert.match(reproduceRule, /PRD\/主题里的实际 id.*full 屏的末尾必须是「缺失直达地址 #state=full」/, root);
    assert.match(reproduceRule, /#state=\.\.\.` 是用户可复制的地址片段，不是函数或选择器/, root);
    assert.match(skill, /note 写用户实际看到的结果，例如"直接打开后仍显示默认页面，没有出现目标状态"/, root);
    assert.doesNotMatch(skill, /网页不支持 #state=<id> 直达/, root);
  }
});

test('CHK014 用可验收条件表述，不向交付清单回显禁用词', async () => {
  for (const root of skillRoots) {
    const skill = await readSkill(root, 'spec-checklist');
    const rule = skill.match(/^- CHK014 (.+)$/m)?.[1];
    assert.ok(rule, `${root}: 缺少 CHK014`);
    assert.match(rule, /可观察或可度量.*可验收标准/, root);
    for (const word of ['好看', '简洁', '方便']) {
      assert.ok(!rule.includes(word), `${root}: CHK014 含有禁用词 ${word}`);
    }
  }
});

test('CHK003 不向 PRD 回显未完成文本', async () => {
  for (const root of skillRoots) {
    const skill = await readSkill(root, 'spec-checklist');
    assert.match(skill, /^- CHK003 必备章节都已写完，没有"待确认"，也没有留空的章节$/m, root);
  }
});

test('网页团队技能文本避开评测与运行校验器排除的词', async () => {
  // This fixture is generated from dataset-core-6.jsonl regexExclude checks.
  // Set EVAL_TRACE_DATASET locally to verify it against the upstream dataset.
  const fixture = JSON.parse(await readFile(new URL('./fixtures/web-eval-regex-excludes.json', import.meta.url), 'utf8'));
  if (process.env.EVAL_TRACE_DATASET) {
    const cases = (await readFile(process.env.EVAL_TRACE_DATASET, 'utf8')).trim().split('\n').map(JSON.parse);
    assert.deepEqual(fixture.regexExclude, regexExcludes(cases), '评测断言快照需要同步');
  }
  const validatorSource = await readFile(new URL('../src/flow/validate.mjs', import.meta.url), 'utf8');
  for (const name of ['validatePrd', 'validateDesign', 'validateSite', 'validateWalkthrough']) {
    assert.match(validatorSource, new RegExp(`export async function ${name}\\(`));
  }
  // Collect Han text from direct positive regex checks; these validators currently ban no words.
  const rejectedRuntimePatterns = [...validatorSource.matchAll(/\bif\s*\(\s*\/((?:\\.|[^/\n])+)\/[dgimsuvy]*\.test\(/g)]
    .map(match => match[1]);
  const excludedPatterns = fixture.regexExclude.flatMap(check => check.patterns ?? [check.pattern]);
  const forbiddenWords = new Set([...rejectedRuntimePatterns, ...excludedPatterns]
    .flatMap(pattern => pattern.match(/\p{Script=Han}+/gu) ?? []));
  assert.ok(forbiddenWords.size > 0, '未从真实断言提取到排除词');
  const roots = ['team-skills/skills', 'team-packages/web-studio'];
  for (const root of roots) {
    for (const file of await sourceFiles(path.join(repoRoot, root))) {
      const source = await readFile(file, 'utf8');
      for (const word of forbiddenWords) {
        assert.ok(!source.includes(word), `${path.relative(repoRoot, file)} 含评测排除词 ${word}`);
      }
    }
  }
});

test('网页技能双份文本保持一致，保留包内独有的写作参考链接', async () => {
  const names = (await readdir(path.join(repoRoot, 'team-skills/skills'), { withFileTypes: true }))
    .filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  const packageOnly = [];
  for (const name of names) {
    const legacy = await readSkill(skillRoots[0], name);
    const packaged = await readSkill(skillRoots[1], name);
    const links = packaged.match(/^本任务的[^\n]*\(references\/document-profile\.md\)[^\n]*\n/gm) ?? [];
    if (links.length) packageOnly.push(name);
    assert.equal(packaged.replace(/^本任务的[^\n]*\(references\/document-profile\.md\)[^\n]*\n/gm, ''), legacy, name);
  }
  assert.deepEqual(packageOnly, ['prd-spec', 'spec-checklist']);
});

test('网页技能要求状态互斥及真实记录的安全恢复', async () => {
  for (const root of skillRoots) {
    const skill = await readSkill(root, 'frontend-design');
    const stateRules = skill.split('## 状态直达\n')[1]?.split('\n## ')[0];
    assert.ok(stateRules, `${root}: 缺少状态直达规则`);
    assert.match(stateRules, /首次加载和 hashchange 都要处理/, root);
    assert.match(stateRules, /每次切换[^\n]*#state=[^\n]*重置并隐藏互斥的状态面板/, root);
    assert.match(stateRules, /直接打开[^\n]*#state=form-error[^\n]*不能同时显示成功确认/, root);
    assert.match(stateRules, /页面加载和快捷导航切换视图时[^\n]*localStorage[^\n]*还原用户已保存的记录和文字/, root);
    assert.match(stateRules, /示例数据[^\n]*不能覆盖已保存的真实内容/, root);
    assert.match(stateRules, /所有 localStorage 读写[^\n]*try\s*\{[^}]*\}\s*catch\s*\{[^}]*\}/, root);
  }
});
