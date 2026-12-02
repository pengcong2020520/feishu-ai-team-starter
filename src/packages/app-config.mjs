import { createHash, randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const projectId = id => {
  if (!/^[a-f0-9-]{36}$/.test(id || '')) throw Error('项目编号无效');
  return id;
};
const keyPattern = /^[A-Z][A-Z0-9_]{0,63}$/;
const reserved = /^(?:FEISHU_|MODEL_|ANTHROPIC_|ADMIN_|TEAM_|PI_|AGENT_|FAST_|PUBLIC_|PREVIEW_|NODE_)/;
const internal = new Set(['APP_DB_PATH', 'MIGRATION_PATH', 'PORT', 'PATH', 'HOME', 'NODE_ENV']);
const configPath = (root, id) => path.join(root, 'data/app-env', projectId(id) + '.env');

async function guardDirectory(root) {
  const base = await realpath(root);
  for (const name of ['data', 'data/app-env']) {
    const target = path.join(root, name);
    let info;
    try { info = await lstat(target); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    if (!info.isDirectory() || info.isSymbolicLink() || !(await realpath(target)).startsWith(base + path.sep)) {
      throw Error('应用配置目录不能是软链接或越出项目');
    }
  }
}

function validKey(key) {
  if (!keyPattern.test(key || '') || reserved.test(key) || internal.has(key)) throw Error('变量名无效或属于平台保留项');
}
function parse(text) {
  const values = {};
  for (const line of text.split('\n').filter(Boolean)) {
    const equal = line.indexOf('=');
    const key = line.slice(0, equal);
    validKey(key);
    if (equal < 1 || Object.hasOwn(values, key)) throw Error('应用配置文件格式错误');
    const value = line.slice(equal + 1);
    if (value.length > 4096 || /[\r\0]/.test(value)) throw Error('应用配置文件格式错误');
    values[key] = value;
  }
  if (Object.keys(values).length > 20) throw Error('应用配置文件项数过多');
  return values;
}
async function read(root, id) {
  const file = configPath(root, id);
  let info;
  try { info = await lstat(file); } catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
  await guardDirectory(root);
  if (!info.isFile() || info.isSymbolicLink() || info.mode & 0o077 || info.size > 8192) throw Error('应用配置文件权限或大小不正确');
  return parse(await readFile(file, 'utf8'));
}
export async function applicationConfig(root, id) {
  const values = await read(root, id);
  return { keys: Object.keys(values).sort() };
}
export async function changeApplicationConfig(root, id, key, value) {
  validKey(key);
  if (value !== null && (typeof value !== 'string' || value.length > 4096 || /[\r\n\0]/.test(value))) throw Error('应用配置值无效');
  const values = await read(root, id);
  if (value === null) delete values[key]; else values[key] = value;
  if (Object.keys(values).length > 20) throw Error('应用配置最多 20 项');
  const text = Object.keys(values).sort().map(name => `${name}=${values[name]}\n`).join('');
  if (Buffer.byteLength(text) > 8192) throw Error('应用配置总大小超过 8 KB');
  const file = configPath(root, id), parent = path.dirname(file);
  await guardDirectory(root);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  await guardDirectory(root);
  await chmod(parent, 0o700);
  const temp = `${file}.${randomUUID()}.tmp`;
  try { await writeFile(temp, text, { mode: 0o600 }); await rename(temp, file); }
  finally { await rm(temp, { force: true }); }
  return { keys: Object.keys(values).sort() };
}
export async function applicationEnv(directory) {
  const resolved = path.resolve(directory);
  if (path.basename(path.dirname(resolved)) !== 'workspace' || !/^[a-f0-9-]{36}$/.test(path.basename(resolved))) {
    return { args: [], hash: createHash('sha256').update('').digest('hex'), secrets: [] };
  }
  const root = path.dirname(path.dirname(resolved)), id = path.basename(resolved);
  const values = await read(root, id);
  const text = Object.keys(values).sort().map(name => `${name}=${values[name]}\n`).join('');
  return { args: text ? ['--env-file', configPath(root, id)] : [], hash: createHash('sha256').update(text).digest('hex'), secrets: Object.values(values).filter(Boolean) };
}
