import { randomUUID } from 'node:crypto';

// Keep only the original inbound fields, never a cached authorization or action.
export function groupIntake(event, explicit, stageStamp, project = {}) {
  const {
    chatId, chatType, messageId, text, actor, identity, mentionCount, attachments,
    replyToMessageId, threadRootMessageId,
  } = event;
  return {
    event: {
      chatId, chatType, messageId, text, actor, identity, mentionCount, attachments,
      replyToMessageId, threadRootMessageId, source: 'feishu', senderType: 'user',
    },
    stageStamp, explicit, uuid: randomUUID(), cardId: project.cardId,
    waitingFeedback: !!project.waitingFeedback,
  };
}

// A single consumer per project, with SQLite as the source of truth.
// A delayed retry never holds the queue or a model slot.
export function createGroupInbox(store, processItem, onFailure) {
  const running = new Map(), fresh = new Set(), timers = new Map();
  const backoff = [2000, 30000];

  function start(projectId) {
    if (running.has(projectId)) return;
    clearTimeout(timers.get(projectId));
    timers.delete(projectId);
    const run = async () => {
      let after = 0, wake = Infinity;
      try {
        for (;;) {
          // A busy group may never drain. Revisit deferred rows once one is due.
          if (wake <= Date.now()) {
            after = 0;
            wake = Infinity;
          }
          const row = store.nextGroup(projectId, after);
          if (!row) return;
          const { seq, item } = row;
          after = seq;
          if (item.retryAt > Date.now()) {
            wake = Math.min(wake, item.retryAt);
            continue;
          }
          const resumed = !fresh.delete(item.uuid);
          const save = patch => {
            Object.assign(item, patch);
            store.updateGroup(projectId, seq, item);
          };
          try {
            await processItem(projectId, { item, resumed, save });
          } catch (error) {
            const retries = item.retries || 0;
            if (retries < backoff.length && !error.denied) {
              save({ retries: retries + 1, retryAt: Date.now() + backoff[retries] });
              wake = Math.min(wake, item.retryAt);
              continue;
            }
            await onFailure(projectId, item, error);
          }
          store.updateGroup(projectId, seq, null);
        }
      } finally {
        running.delete(projectId);
        if (wake < Infinity) {
          const timer = setTimeout(() => start(projectId), Math.max(0, wake - Date.now()));
          timers.set(projectId, timer.unref());
        }
      }
    };
    const task = Promise.resolve().then(run);
    running.set(projectId, task);
    void task.catch(error => console.error('群消息队列未完成', projectId, error.code || error.name));
  }

  return {
    running,
    resume() { for (const id of store.pendingGroups()) start(id); },
    add(projectId, key, item) {
      const added = store.enqueueGroup(projectId, key, item);
      if (added) fresh.add(item.uuid);
      start(projectId);
      return added;
    },
  };
}
