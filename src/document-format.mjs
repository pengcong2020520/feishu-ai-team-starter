import { readFile } from 'node:fs/promises';

// 只补充飞书发布外观；文档结构与文风由本任务 Skill 的参考资料决定。
export const documentInstructions = `
## 飞书文档发布补充要求
先实际加载本任务指定的 Skill，查找与每个交付文件对应的参考文档；文档类型、读者、行文脉络、各节内容、标题风格和篇幅均以该 Skill、本次任务和用户要求为准。若 Skill 没有对应写作参考，不能套一个通用文章/报告大纲：应在团队包制作或更新时从可信的一手来源研究这种文档，保存有出处和版本的专属参考。当前任务若缺参考又无获授权的检索能力，应说明缺口，不假称研究过模板。
飞书发布的共同规则仅限：一个准确、简短的主标题；正文有实际内容；事实、推断、建议及来源分清；图和表确实帮助读者理解；成品、过程记录和工具日志各归其位；修订现有内容而非堆积补丁。不得伪造作者、审核人、日期、来源或验收状态，不删除专业 Skill 要求的章节、编号、代码、证据与限制。原始 frontmatter 按 Skill 保存在项目文件，飞书副本仅展示适合读者的字段。交付前核对标题与正文、章节与依据，避免占位和重复内容。
`;

export async function documentReferenceInstructions(definition, taskSkills = [], taskOutputs = []) {
  const markdownOutputs = taskOutputs.filter(file => /\.(?:md|markdown)$/i.test(file));
  if (!markdownOutputs.length) return '';
  const refs = taskSkills.flatMap(skill => (definition?.skillResources?.[skill] || [])
    .filter(item => item.name.endsWith('/references/document-profile.md'))
    .filter(() => (definition?.skillOutputs?.[skill] || []).some(file => markdownOutputs.includes(file)))
    .map(item => ({ skill, path: item.path })));
  if (!refs.length) return '';
  const sections = await Promise.all(refs.map(async ({ skill, path }) => {
    const content = await readFile(path, 'utf8');
    if (content.length > 8000) throw Error(`文档参考过长：team:${skill}`);
    return `### team:${skill}\n${content.trim()}`;
  }));
  return `\n本步专属写作参考（平台仅载入当前任务 Skill 的资源）：\n${sections.join('\n\n')}`;
}

export const documentVisualInstructions = `
团队包声明的正式 Markdown 可使用语言名为 team-figure 的代码围栏，内容为 JSON；飞书文档同步会将其生成真实配图并上传为原生图片块，本地源文件保留定义。本机项目不自动发布配图。共同字段：title（≤36字）、caption（≤140字，解释读者应看到什么）、source（≤100字，实际来源与口径）；必须非空单行。顺序流程格式：{"kind":"flow","title":"从资料到交付","steps":[{"name":"确认问题","note":"明确读者与范围"},{"name":"组织成果","note":"保留证据与必要的人工确认"}],"caption":"确认问题后再形成成果。","source":"本项目工作流"}，2–6步，name≤24字、note≤52字。比较图格式：{"kind":"bar","title":"同口径比较","unit":"实际单位","data":[{"label":"对象一","value":1},{"label":"对象二","value":2}],"caption":"解释差异与边界。","source":"填写实际材料和时期"}，2–8项、同一口径的有限非负数，例子数字不是研究资料，禁止照抄为事实。复杂分支、负值、区间或不齐数据使用表格，不为凑图改造事实；专业 Skill 不允许的附图不添加。单份文档最多8张图；没有图形价值就只用正文和表格。图中信息也要有文字解释，不能只靠颜色。同步权限、生成或上传失败时不得声称图片已经发布。
`;

const frontmatter = source => {
  const candidate = source.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  return candidate && /^[a-zA-Z_][\w-]*:/m.test(candidate[1]) ? candidate : null;
};

const plainTitle = value => String(value).replace(/!?\[([^\]]+)\]\([^\n)]+\)/g, '$1')
  .replace(/<[^>]+>/g, '').replace(/[`*_~]/g, '').replace(/[\r\n\t]/g, ' ').trim();

function markdownStructure(body) {
  const prose = [], readable = [], headings = [];
  let fence = null;
  for (const line of body.split(/\r?\n/)) {
    const opening = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (new RegExp(`^ {0,3}${fence.char}{${fence.length},}\\s*$`).test(line)) fence = null;
      else readable.push(line);
      continue;
    }
    if (opening) { fence = { char: opening[1][0], length: opening[1].length }; prose.push(''); continue; }
    const preceding = prose.at(-1)?.trim();
    if (/^ {0,3}=+[ \t]*$/.test(line) && preceding && !/^ {0,3}#{1,6}[ \t]+/.test(preceding)) {
      headings.push(preceding);
      if (readable.at(-1) === prose.at(-1)) readable.pop();
      prose.push(line);
      continue;
    }
    const h1 = /^ {0,3}#[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/.exec(line);
    if (h1) headings.push(h1[1].trim());
    prose.push(line);
    if (!/^ {0,3}#{1,6}[ \t]+/.test(line) && !/^\s*(?:[-*_]\s*){3,}$/.test(line)) readable.push(line);
  }
  return { prose: prose.join('\n'), readable: readable.join('\n'), headings };
}

// A publication gate can check structure reliably; it cannot judge whether a
// professional argument, source or headline is persuasive. Never rewrite the
// Skill's sections or source text to make a document pass.
export function validatePublishedDocument(markdown) {
  const source = String(markdown ?? '').replace(/^\uFEFF/, '');
  const meta = frontmatter(source);
  const body = meta ? source.slice(meta[0].length) : source;
  const { prose, readable, headings } = markdownStructure(body);
  const issues = [];
  if (headings.length !== 1) issues.push(headings.length ? '正文只能有一个主标题' : '正文缺少主标题');
  if (headings.length) {
    const title = plainTitle(headings[0]);
    if ([...title].length < 2 || [...title].length > 80) issues.push('主标题应为 2～80 字符');
  }
  const content = readable.replace(/<!--[\s\S]*?-->/g, '').trim();
  if (!content) issues.push('正文没有可阅读内容');
  const paragraphs = prose.split(/\n\s*\n/).map(part => part.replace(/\s/g, '')).filter(part => part.length >= 80);
  if (new Set(paragraphs).size !== paragraphs.length) issues.push('正文包含重复段落');
  if (/^\s*(?:TODO|TBD|待补充正文|此处插入正文|\[待填写\])/mi.test(prose)) issues.push('正文保留未完成占位内容');
  return issues;
}

export function formatDocument(markdown, { fallback = '项目文档', status = '', updatedAt = '' } = {}) {
  const source = String(markdown).replace(/^\uFEFF/, '');
  // frontmatter 仍保存在本地；飞书只显式展示适合读者的标量字段，不解析/执行 YAML。
  const match = frontmatter(source);
  const body = match ? source.slice(match[0].length) : source;
  const heading = markdownStructure(body).headings[0];
  const clean = s => String(s).replace(/[\r\n\t]/g, ' ').replace(/[*`]/g, '').trim();
  const title = plainTitle(heading || fallback).slice(0, 100) || '项目文档';
  const metadata = [];
  for (const line of (match?.[1] || '').split('\n')) {
    const field = line.match(/^(tags|description):\s*(.+)$/);
    if (field && !/[<>`]|(?:workspace|context)\//.test(field[2])) metadata.push(`${field[1] === 'tags' ? '标签' : '说明'}：${clean(field[2]).slice(0,200)}`);
  }
  const note = [status && `同步状态：${clean(status)}`, updatedAt && `更新时间：${clean(updatedAt)}`, ...metadata].filter(Boolean).join('；');
  return { title, markdown: `${note ? note + '\n\n' : ''}${body.trim()}\n` };
}
