// Small, durable facts for orchestration. Original messages and artifacts stay in
// their own stores; an event contains only the reference needed to find them.
const added = (before, after, key) => {
  const old = new Set((before?.[key] || []).map((item) => item.id || item.task));
  return (after[key] || []).filter((item) => !old.has(item.id || item.task));
};

export function transitionEvents(before, after) {
  const events = [];
  if (!before) {
    events.push({ type: 'project.created', ref: after.id,
      data: { stage: after.stage, package: after.package?.id || null } });
  } else if (before.stage !== after.stage) {
    events.push({ type: 'stage.changed', ref: after.stage,
      data: { from: before.stage, to: after.stage } });
  }
  for (const task of added(before, after, 'history')) {
    events.push({ type: 'task.completed', ref: task.task || task.node,
      actor: task.role, data: { node: task.node, outputs: task.outputs || [] } });
  }
  for (const decision of added(before, after, 'approvals')) {
    events.push({ type: 'decision.recorded', ref: decision.id,
      actor: decision.actor, source: decision.source,
      data: { stage: decision.stage, action: decision.action } });
  }
  for (const input of added(before, after, 'confirmedInputs')) {
    events.push({ type: 'input.confirmed', ref: input.messageId || input.id,
      actor: input.confirmedBy, source: input.source,
      data: { role: input.role, inputId: input.id } });
  }
  if (after.error && before?.error !== after.error) {
    events.push({ type: 'task.failed', ref: after.stage,
      data: { stage: after.stage, error: after.error.slice(0, 500) } });
  }
  return events;
}
