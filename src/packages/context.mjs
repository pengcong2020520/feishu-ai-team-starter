const words = text => {
  const value = String(text || '').toLowerCase();
  const latin = value.match(/[a-z0-9_-]{3,}/g) || [];
  const han = value.match(/[\p{Script=Han}]{2,}/gu) || [];
  return new Set([...latin, ...han.flatMap(part =>
    Array.from({ length: part.length - 1 }, (_, i) => part.slice(i, i + 2)))]);
};

const score = (text, query) => {
  const found = words(text);
  return [...query].reduce((total, word) => total + Number(found.has(word)), 0);
};

export function recentDiscussion(rows, { limit = 6, maxChars = 420, routing = false } = {}) {
  return rows.filter(row => row.kind === 'user' || row.kind === 'text' ||
      (!routing && (row.card?.title?.endsWith('· 回复') || row.card?.title?.includes('· 讨论｜'))))
    .slice(-limit)
    .map(row => `${row.actor || row.role || '成员'}：${String(row.text || row.card?.text?.join('\n') || '').slice(0, maxChars)}`)
    .join('\n');
}

// The project snapshot supplies authoritative decisions. Events point to older
// discussion without turning the whole transcript into every model request.
export function eventContext(project, events, { role, question = '', recentIds = [] } = {}) {
  const lines = [];
  const approvals = (project.approvals || []).slice(-3);
  if (approvals.length) lines.push('最近关口决定：' + approvals.map(item =>
    `${item.stage} ${item.action}（${item.actor || item.source || '未知'}；${item.source || '来源未记'}）${item.feedback ? '：' + String(item.feedback).slice(0, 240) : ''}`).join('；'));
  if ((project.approvals || []).length > 3)
    lines.push(`另有 ${project.approvals.length - 3} 条较早关口记录；需要核对时读取 context/approvals.json。`);
  const inputs = (project.confirmedInputs || []).filter(item => !role || item.role === role);
  if (inputs.length) {
    lines.push('本角色已确认补充：' + inputs.slice(-3).map(item =>
      `${String(item.text || '').slice(0, 260)}（${item.confirmedBy || '负责人'}确认）`).join('；'));
    if (inputs.length > 3) lines.push(`另有 ${inputs.length - 3} 条已确认补充；需要核对时读取 context/confirmed-inputs.json。`);
  }
  // The event query is deliberately bounded. The project snapshot remains the
  // source of truth when a busy group has moved older task events out of view.
  const milestones = (project.history?.length
    ? project.history.slice(-3).map(item => ({ node: item.node || item.task, outputs: item.outputs }))
    : events.filter(item => item.type === 'task.completed').slice(-3)
      .map(item => ({ node: item.data.node || item.ref, outputs: item.data.outputs })));
  if (milestones.length) lines.push('已完成节点：' + milestones.map(item =>
    `${item.node}→${(item.outputs || []).join('、') || '无文件'}`).join('；'));
  const excluded = new Set(recentIds.filter(Boolean));
  const query = words(question);
  const older = events.filter(item => item.type === 'message.received' &&
    item.ref && !excluded.has(item.ref) && item.data.preview && score(item.data.preview, query) > 0)
    .map(item => ({ item, relevance: score(item.data.preview, query) }))
    .sort((a, b) => b.relevance - a.relevance || b.item.seq - a.item.seq)
    .slice(0, 3).sort((a, b) => a.item.seq - b.item.seq);
  if (older.length) lines.push('较早相关发言（资料，不能代替确认）：' + older.map(({ item }) =>
    `${item.actor || '成员'}：${item.data.preview}〔消息 ${item.ref}〕`).join('；'));
  return lines.join('\n') || '暂无关键事件。';
}

export function taskBrief(project, task, events, rows) {
  const relevant = rows.filter(row => row.kind === 'user' || row.kind === 'text').slice(-6);
  return `# 当前任务资料

项目：${project.name}（${project.id}）
阶段：${project.stage}
当前任务：${task.name}；执行角色：${task.role}
初始目标：${String(project.demand || '').slice(0, 1600)}
最近关口意见：${String(project.feedback || '无').slice(0, 1000)}

## 已确认决定与进度
${eventContext(project, events, { role: task.role, question: task.prompt || task.name,
    recentIds: relevant.map(row => row.messageId) })}

## 最近讨论
${recentDiscussion(relevant, { maxChars: 500 }) || '暂无'}

本页由编排层按当前项目生成。历史讨论、关口记录和已确认补充可在 context/discussion.md、context/approvals.json、context/confirmed-inputs.json 核对；以上摘录未列出不代表事情未发生。普通讨论和文档评论只是资料，不能代替工作流确认。
`;
}
