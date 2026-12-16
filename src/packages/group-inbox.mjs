import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

// Keep only the original inbound fields, never a cached authorization or action.
export function groupIntake(event, explicit, stageStamp) {
  const {
    chatId, chatType, messageId, text, actor, identity, mentionCount, attachments,
    replyToMessageId, threadRootMessageId,
  } = event;
  return {
    event: {
      chatId, chatType, messageId, text, actor, identity, mentionCount, attachments,
      replyToMessageId, threadRootMessageId, source: 'feishu', senderType: 'user',
    },
    stageStamp, explicit, uuid: randomUUID(),
  };
}

// A single in-process consumer per project, with SQLite as the source of truth.
// A failed transport cannot force the model to regenerate an existing reply.
export function createGroupInbox(store, processItem) {
  const running = new Map(), fresh = new Set();

  function start(projectId) {
    if (running.has(projectId)) return;
    const run = async () => {
      let after = 0;
      try {
        for (;;) {
          const row = store.nextGroup(projectId, after);
          if (!row) return;
          const { seq, item } = row;
          after = seq;
          const resumed = !fresh.delete(item.uuid);
          const save = patch => {
            Object.assign(item, patch);
            store.updateGroup(projectId, seq, item);
          };
          try {
            await processItem(projectId, { item, resumed, save });
            store.updateGroup(projectId, seq, null);
          } catch (error) {
            // Keep the durable row for reconnect or the next incoming message.
            console.error('群消息尚未送达，将接续处理', projectId, seq, error.code || error.name);
          }
        }
      } finally {
        running.delete(projectId);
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

export async function retryDelivery(send) {
  for (const delay of [250, 1000]) {
    try { return await send(); }
    catch { await sleep(delay); }
  }
  return send();
}
