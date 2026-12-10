import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { taskFor } from '../src/flow/stages.mjs';

const skillRoots = ['team-skills/skills', 'team-packages/web-studio/skills'];
const readSkill = (root, name) => readFile(new URL(`../${root}/${name}/SKILL.md`, import.meta.url), 'utf8');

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
