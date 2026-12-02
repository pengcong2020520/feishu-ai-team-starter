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
  const offsets = new Map();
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
    const saved = offsets.has(project.id) ? offsets.get(project.id) : await savedOffset(file);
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
      const handle = await open(file, constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW);
      try { await handle.writeFile(lines + marker(change.offset, headerHash)); }
      finally { await handle.close(); }
    }
    offsets.set(project.id, { offset: change.offset, headerHash });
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
