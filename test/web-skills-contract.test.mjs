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

test('网页走查示例区分首轮、缺失直达和回归轮次', async () => {
  const fixture = JSON.parse(await readFile(new URL('./fixtures/web-eval-regex-excludes.json', import.meta.url), 'utf8'));
  const sourceLeakPatterns = fixture.regexExclude.find(check => check.id === 'no-source-leak')?.patterns;
  assert.ok(sourceLeakPatterns?.length, '缺少走查 note 排除断言');
  for (const root of skillRoots) {
    const skill = await readSkill(root, 'flow-walkthrough');
    const reproduceRule = skill.split('\n').find(line => line.startsWith('- `reproduce`'));
    assert.ok(reproduceRule, `${root}: 缺少 reproduce 规则`);
    assert.match(reproduceRule, /若状态缺少地址直达.*真实操作步骤.*末尾写「缺失直达地址 #state=<该屏 state>」/, root);
    assert.match(reproduceRule, /换成该屏 `state` 字段的实际 id.*不能原样输出/, root);
    assert.match(reproduceRule, /#state=\.\.\.` 是用户可复制的地址片段，不是函数或选择器/, root);
    assert.match(skill, /note 写用户实际看到的结果，例如"直接打开后仍显示默认页面，没有出现目标状态"/, root);
    assert.doesNotMatch(skill, /网页不支持 #state=<id> 直达/, root);

    const examples = [...skill.matchAll(/^```json\n([\s\S]*?)\n```$/gm)].map(match => JSON.parse(match[1]));
    assert.equal(examples.length, 3, `${root}: 应有首轮、缺失直达和回归三个独立 JSON 示例`);
    const [main, missingLink, regression] = examples;
    const mainScreens = main.groups.flatMap(group => group.screens);
    assert.ok(mainScreens.length > 0, `${root}: 首轮示例缺少页面`);
    assert.ok(mainScreens.every(screen => screen.mark === '可以'), `${root}: 首轮示例应全部可以`);
    assert.ok(mainScreens.every(screen => !screen.previous), `${root}: 首轮示例不应有上轮反馈`);
    assert.equal(main.round, 1, root);
    assert.equal(main.conclusion, '通过', root);

    assert.match(missingLink.state, /^[a-z][a-z0-9-]*$/, root);
    const fragment = `#state=${missingLink.state}`;
    assert.ok(missingLink.reproduce.endsWith(`缺失直达地址 ${fragment}`), `${root}: 缺失直达示例的 reproduce 未以本屏地址结尾`);
    assert.equal(missingLink.mark, '待改', root);
    assert.match(missingLink.note, /直接打开.*仍显示.*没有出现/, root);
    for (const pattern of sourceLeakPatterns) assert.doesNotMatch(missingLink.note, new RegExp(pattern), root);
    assert.ok(!('round' in missingLink) && !('conclusion' in missingLink), `${root}: 缺失直达示例必须只示意一屏`);
    const missingSection = skill.match(/#### 缺少地址直达的局部示例\n([\s\S]*?)(?=#### 回归轮次的局部示例\n)/)?.[1];
    assert.ok(missingSection, `${root}: 缺少独立的直达问题示例`);
    const summaryExample = missingSection.match(/- 同一轮的 `summary` 示例：`([^`]+)`/)?.[1];
    const replyExample = missingSection.match(/- 最后的回复示例：`([^`]+)`/)?.[1];
    assert.ok(summaryExample?.includes(fragment), `${root}: summary 示例未写实际地址`);
    assert.ok(replyExample?.includes(fragment), `${root}: 最后回复示例未写实际地址`);

    assert.ok(regression.round >= 2, `${root}: 回归示例轮次应大于首轮`);
    const regressionScreens = regression.groups.flatMap(group => group.screens);
    assert.ok(regressionScreens.some(screen => screen.previous?.mark && screen.previous?.note), `${root}: 回归示例未保留上轮标记与原话`);
    assert.ok(!('conclusion' in regression), `${root}: 回归局部示例不能预填结论`);
    assert.ok(regressionScreens.every(screen => !('mark' in screen)), `${root}: 回归局部示例不能预填本轮标记`);
    assert.match(skill, /示例只说明格式：每屏的 `state` 和 `mark`、总体 `conclusion` 与 `round` 必须依据[^\n]*不得照抄示例值/, root);
    assert.match(skill, /`summary`[^\n]*实际地址片段 `#state=<该屏 state>`[^\n]*不能只把地址留在 `reproduce`/, root);
    assert.match(skill, /最后的回复：[^\n]*直达失败[^\n]*逐一写出缺失的 `#state=<实际状态 id>`[^\n]*允许超出 60 字以列全/, root);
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
