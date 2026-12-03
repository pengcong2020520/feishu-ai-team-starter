import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {formatDocument,documentInstructions,documentReferenceInstructions,validatePublishedDocument} from '../src/document-format.mjs';
test('发布保留专业章节、编号、代码和来源，不增加重复主标题',()=>{
 const md='# 报名页\n章节改编自 github/spec-kit（MIT）\n## 功能需求\nFR-001 保存\n## 成功标准\nSC-001 可验证\n```js\nconst a = 1;\n```';
 const r=formatDocument(md,{fallback:'很长的角色职责',status:'阶段交付'});
 assert.equal(r.title,'报名页');assert.ok(r.markdown.endsWith(md+'\n'));assert.equal((r.markdown.match(/^# /gm)||[]).length,1);
});
test('frontmatter 仅影响发布副本，内部来源路径不展示，正文表格与标题保留',()=>{
 const md='---\ntags: [研究, 草稿]\nsource: context/source-ledger.jsonl\n---\n# 研究结论\n| 项 | 值 |\n|---|---|\n| A | 2 |';
 const r=formatDocument(md);assert.equal(r.title,'研究结论');assert.match(r.markdown,/标签/);assert.doesNotMatch(r.markdown,/source-ledger/);assert.ok(r.markdown.includes('| A | 2 |'));assert.ok(md.startsWith('---'));
});
test('无主标题用产物名，普通分隔线不误删正文，文档结构按本任务 Skill',()=>{
 const r=formatDocument('正文\n---\n后文',{fallback:'操作说明'});assert.equal(r.title,'操作说明');assert.match(r.markdown,/后文/);assert.match(documentInstructions,/文档类型、读者、行文脉络.*以该 Skill/);
 assert.doesNotMatch(documentInstructions,/文章按场景\/主张|研究报告按问题与口径/);
});

test('仅把当前任务 Skill 的专属文档参考放入 Markdown 提示', async () => {
  const spec = 'skills/specify/references/document-profile.md';
  const arch = 'skills/architecture/references/document-profile.md';
  const base = path.resolve('team-packages/app-studio');
  const definition = { skillOutputs: { specify: ['spec/spec.md'], architecture: ['architecture/plan.md'] }, skillResources: {
    specify: [{ name: spec, path: path.join(base, spec) }],
    architecture: [{ name: arch, path: path.join(base, arch) }],
  } };
  const selected = await documentReferenceInstructions(definition, ['specify', 'architecture'], ['spec/spec.md']);
  assert.match(selected, /需求规格写作参考/);
  assert.doesNotMatch(selected, /应用架构方案写作参考/);
  assert.equal(await documentReferenceInstructions(definition, ['specify'], ['spec/spec.json']), '');
});

test('开头普通分隔段不能被当成元数据丢弃',()=>{const text='---\n重要结论\n---\n# 标题';assert.ok(formatDocument(text).markdown.includes('重要结论'));});

test('统一发布规则检查主标题、正文与重复段落，保留专业结构和代码示例', () => {
  const paragraph = '这段分析包含对象、证据、推导和适用条件。'.repeat(8);
  const professional = `---\ntags: [研究]\n---\n# 中国神华研究\n\n## 1.1 研究口径\n${paragraph}\n\n\`\`\`md\n# 示例标题\nTODO\n\`\`\`\n\n来源：公开年报。`;
  assert.deepEqual(validatePublishedDocument(professional), []);
  assert.match(validatePublishedDocument(`# 标题\n\n${paragraph}\n\n${paragraph}`).join('；'), /重复段落/);
  assert.match(validatePublishedDocument('# 标题\n# 第二个主标题\n正文').join('；'), /只能有一个主标题/);
  assert.match(validatePublishedDocument('# 标题').join('；'), /没有可阅读内容/);
  assert.match(validatePublishedDocument('# 标题\n\n```js\n```').join('；'), /没有可阅读内容/);
  assert.match(validatePublishedDocument(`# ${'题'.repeat(81)}\n正文`).join('；'), /2～80/);
  assert.match(validatePublishedDocument('# 标题\nTODO 以后再写').join('；'), /占位/);
  for (const md of ['  # 缩进标题\n\n正文', '下划线标题\n====\n\n正文']) {
    assert.deepEqual(validatePublishedDocument(md), []);
    assert.match(formatDocument(md).title, /标题/);
  }
  const linked = '# [产品说明](https://example.com/' + 'a'.repeat(90) + ')\n\n正文';
  assert.deepEqual(validatePublishedDocument(linked), []);
  assert.equal(formatDocument(linked).title, '产品说明');
  assert.equal(formatDocument('# 带尾标记的标题 ###\n\n正文').title, '带尾标记的标题');
  const codeFirst = '```md\n# 示例标题\n```\n\n# 实际文档标题\n\n正文';
  assert.deepEqual(validatePublishedDocument(codeFirst), []);
  assert.equal(formatDocument(codeFirst).title, '实际文档标题');
});
