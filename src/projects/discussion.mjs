import { lstat, mkdir, open, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const digest = text => createHash('sha256').update(text).digest('hex').slice(0, 12);
const marker = (offset, headerHash) => `<!-- recorder-offset:${offset};header:${headerHash} -->\n`;

async function savedOffset(file) {
  let handle;
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    const size = (await handle.stat()).size;
    const bytes = Buffer.alloc(Math.min(128, size));
    await handle.read(bytes, 0, bytes.length, size - bytes.length);
    const found = /<!-- recorder-offset:(\d+);header:([a-f0-9]{12}) -->\s*$/.exec(bytes.toString('utf8'));
    return found ? { offset: Number(found[1]), headerHash: found[2] } : null;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  } finally { await handle?.close(); }
}

export function createDiscussionSync({ root, recorder }) {
  const queues = new Map();
  const update = async (project, { header, visible }) => {
    if (!/^[a-zA-Z0-9-]{1,80}$/.test(project.id)) throw Error('项目编号无效');
    const directory = path.join(root, 'workspace', project.id, 'context');
    const file = path.join(directory, 'discussion.md');
    await mkdir(directory, { recursive: true });
    const workspace = await realpath(path.join(root, 'workspace'));
    const projectDir = await realpath(path.join(workspace, project.id));
    if (projectDir !== path.join(workspace, project.id) ||
      (await lstat(directory)).isSymbolicLink() ||
      await realpath(directory) !== path.join(projectDir, 'context'))
      throw Error('项目讨论目录不能经软链接越界');
    const existing = await lstat(file).catch(error => error.code === 'ENOENT' ? null : Promise.reject(error));
    if (existing && (!existing.isFile() || existing.isSymbolicLink()))
      throw Error('项目讨论文件必须是普通文件');
    const saved = await savedOffset(file);
    const headerHash = digest(header);
    const rebuild = !saved || saved.headerHash !== headerHash;
    const previous = rebuild ? 0 : saved.offset;
    const change = recorder?.scan
      ? await recorder.scan(project.chatId, previous)
      : { rows: [], offset: 0, reset: previous !== 0 };
    if (!rebuild && !change.reset && change.offset === previous) return;
    const lines = change.rows
      .filter(row => !row.projectId || row.projectId === project.id)
      .map(row => visible(row)).filter(Boolean)
      .map(line => `${line}\n`).join('');
    if (rebuild || change.reset) {
      const temp = `${file}.${randomUUID()}.tmp`;
      try {
        await writeFile(temp, `${header.trimEnd()}\n\n${lines}${marker(change.offset, headerHash)}`,
          { flag: 'wx', mode: 0o600 });
        await rename(temp, file);
      } finally { await rm(temp, { force: true }); }
    } else {
      // Replace the previous cursor in place. Appending a new cursor after it
      // would leak one internal marker into the discussion on every update.
      const handle = await open(file, constants.O_RDWR | constants.O_NOFOLLOW);
      try {
        const oldMarker = Buffer.from(marker(previous, headerHash));
        const start = (await handle.stat()).size - oldMarker.length;
        const tail = Buffer.alloc(oldMarker.length);
        if (start < 0 || (await handle.read(tail, 0, tail.length, start)).bytesRead !== tail.length ||
          !tail.equals(oldMarker)) throw Error('项目讨论游标已变化，请重试同步');
        await handle.truncate(start);
        const bytes = Buffer.from(lines + marker(change.offset, headerHash));
        for (let written = 0; written < bytes.length;) {
          const result = await handle.write(bytes, written, bytes.length - written, start + written);
          if (!result.bytesWritten) throw Error('项目讨论写入中断');
          written += result.bytesWritten;
        }
      }
      finally { await handle.close(); }
    }
  };
  return (project, options) => {
    const task = (queues.get(project.id) || Promise.resolve()).catch(() => {})
      .then(() => update(project, options));
    queues.set(project.id, task);
    void task.finally(() => {
      if (queues.get(project.id) === task) queues.delete(project.id);
    }).catch(() => {});
    return task;
  };
}
