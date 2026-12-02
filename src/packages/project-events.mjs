// Small, durable facts for orchestration. Original messages and artifacts stay in
// their own stores; an event contains only the reference needed to find them.
// Project history, attempts and decisions are append-only. Compare positions
// so a repaired task with the same node key still produces a new event.
const appended = (before, after, key) =>
  (after[key] || []).slice((before?.[key] || []).length);

export function transitionEvents(before, after) {
  const events = [];
  if (!before) {
    events.push({ type: 'project.created', ref: after.id,
      data: { stage: after.stage, package: after.package?.id || null } });
  } else if (before.stage !== after.stage) {
    events.push({ type: 'stage.changed', ref: after.stage,
      data: { from: before.stage, to: after.stage } });
  }
  for (const task of appended(before, after, 'history')) {
    events.push({ type: 'task.completed', ref: task.task || task.node,
      actor: task.role, data: { node: task.node, outputs: task.outputs || [] } });
  }
  for (const attempt of appended(before, after, 'attempts')) {
    events.push({ type: attempt.status === 'stopped' ? 'task.stopped' : 'task.failed',
      ref: attempt.task || attempt.node, actor: attempt.role,
      data: { node: attempt.node, summary: String(attempt.summary || '').slice(0, 300) } });
  }
  for (const decision of appended(before, after, 'approvals')) {
    events.push({ type: 'decision.recorded', ref: decision.id,
      actor: decision.actor, source: decision.source,
      data: { stage: decision.stage, action: decision.action } });
  }
  for (const input of appended(before, after, 'confirmedInputs')) {
    events.push({ type: 'input.confirmed', ref: input.messageId || input.id,
      actor: input.confirmedBy, source: input.source,
      data: { role: input.role, inputId: input.id } });
  }
  if (after.error && before?.error !== after.error) {
    events.push({ type: 'project.error', ref: after.stage,
      data: { stage: after.stage, error: after.error.slice(0, 500) } });
  }
  return events;
}
