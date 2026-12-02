import { spawn } from 'node:child_process';
import { mkdtemp, rm, mkdir, writeFile, chmod, readFile, readdir, lstat, cp } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync, backup } from 'node:sqlite';
import { safeFile } from './store.mjs';
import { applicationEnv } from './app-config.mjs';

const image = 'node@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54';
const maxOutput = 16_000;
// The container uses the owner of the local release files. This works on macOS and Linux
// bind mounts without granting every host user write access to the database.
export function containerUser(uid = process.getuid?.(), gid = process.getgid?.()) {
  if (!Number.isInteger(uid) || !Number.isInteger(gid) || uid < 1 || gid < 1) throw Error('应用容器需要固定的非 root 本机 UID/GID');
  return `${uid}:${gid}`;
}
const migrateScript = "import{DatabaseSync}from'node:sqlite';import{readFileSync,readdirSync}from'node:fs';import path from'node:path';const d=new DatabaseSync(process.env.APP_DB_PATH);const dir=path.dirname(process.env.MIGRATION_PATH);d.exec('CREATE TABLE IF NOT EXISTS __migrations (name TEXT PRIMARY KEY)');for(const name of readdirSync(dir).filter(x=>/^\\d{3}\\.sql$/.test(x)).sort()){if(d.prepare('SELECT 1 FROM __migrations WHERE name=?').get(name))continue;d.exec('BEGIN');try{d.exec(readFileSync(path.join(dir,name),'utf8'));d.prepare('INSERT INTO __migrations(name) VALUES (?)').run(name);d.exec('COMMIT')}catch(e){d.exec('ROLLBACK');throw e}}d.close()";
const smokeScript = `import { spawn } from 'node:child_process';
const child = spawn(process.execPath, [process.env.APP_ENTRY], { stdio: ['ignore', 'ignore', 'pipe'] });
let output = '', exited = false;
child.stderr.on('data', data => { output = (output + data.toString()).slice(-2000); });
child.on('exit', () => { exited = true; });
try {
  let healthy = false, lastFailure = '服务未启动';
  for (let attempt = 0; attempt < 20 && !exited; attempt++) {
    try {
      const response = await fetch('http://127.0.0.1:' + process.env.PORT + process.env.HEALTH_PATH,
        { signal: AbortSignal.timeout(1000) });
      if (response.ok) { healthy = true; break; }
      lastFailure = '健康检查返回 HTTP ' + response.status;
    } catch (error) { lastFailure = error.cause?.code || error.message; }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  if (!healthy) throw Error('应用启动或健康检查失败：' + lastFailure + (output ? '；' + output : ''));
  console.log('生产模式启动与健康检查通过');
} finally { child.kill('SIGTERM'); }
`;
export async function docker(args, timeoutMs = 120_000) {
  return await new Promise((resolve, reject) => {
    const child = spawn('docker', args, { env: { PATH: process.env.PATH || '', HOME: process.env.HOME || '' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '', timedOut = false;
    const append = chunk => { output = (output + chunk.toString()).slice(-maxOutput); };
    child.stdout.on('data', append); child.stderr.on('data', append);
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => { clearTimeout(timer); resolve({ ok: code === 0 && !timedOut, code, timedOut, output }); });
  });
}
export async function applicationPreflight(pack, { run = docker } = {}) {
  if (!pack.manifest.application) return { required: false };
  try {
    const server = await run(['version', '--format', '{{.Server.Version}}'], 5_000);
    if (!server.ok) return { required: true, dockerReady: false, imageReady: false };
    const localImage = await run(['image', 'inspect', image], 5_000);
    return { required: true, dockerReady: true, imageReady: localImage.ok, image };
  } catch {
    return { required: true, dockerReady: false, imageReady: false };
  }
}
let imageReady;
async function ensureImage() {
  imageReady ||= (async () => {
    if ((await docker(['image', 'inspect', image], 15_000)).ok) return;
    const pulled = await docker(['pull', image], 240_000);
    if (!pulled.ok) throw Error('无法获取应用运行镜像：' + pulled.output);
  })().catch(error => { imageReady = null; throw error; });
  await imageReady;
}

export async function verifyApplication(pack, directory) {
  const app = pack.manifest.application;
  if (!app) throw Error('团队包没有声明应用运行契约');
  for (const file of [app.entry, app.test, app.migration]) await safeFile(directory, file);
  await ensureImage();
  const appRoot = app.entry.split('/')[0], appDir = path.resolve(directory, appRoot);
  const sourceHashBefore = await sourceHash(appDir);
  const appEnv = await applicationEnv(directory);
  const scrub = value => appEnv.secrets.reduce((text, secret) => text.replaceAll(secret, '[已隐藏]'), value || '');
  const temp = await mkdtemp(path.join(path.resolve(directory), '.app-check-'));
  await chmod(temp, 0o700);
  const sandbox = ['--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--pids-limit', '64', '--memory', '512m', '--cpus', '1', '--user', containerUser(),
    '--mount', `type=bind,src=${appDir},dst=/workspace/${appRoot},readonly`, '--mount', `type=bind,src=${temp},dst=/data`, '--tmpfs', '/tmp:rw,noexec,nosuid,size=64m', ...appEnv.args, '-e', 'APP_DB_PATH=/data/app.sqlite', '-e', `MIGRATION_PATH=/workspace/${app.migration}`, '-e', `PORT=${app.port}`, '--workdir', '/workspace', image];
  const common = ['run', '--rm', '--network', 'none', ...sandbox];
  let migration, tests, smoke;
  try {
    await mkdir(path.join(directory, 'qa'), { recursive: true });
    migration = await docker([...common, 'node', '--input-type=module', '-e', migrateScript], 60_000);
    if (migration.ok) tests = await docker([...common, 'node', '--test', `/workspace/${app.test}`], 120_000);
    if (migration.ok && tests?.ok) smoke = await docker([
      'run', '--rm', '--network', 'none', '-e', 'NODE_ENV=production',
      '-e', `APP_ENTRY=/workspace/${app.entry}`, '-e', `HEALTH_PATH=${app.healthPath}`,
      ...sandbox, 'node', '--input-type=module', '-e', smokeScript,
    ], 30_000);
    const sourceHashAfter = await sourceHash(appDir);
    const report = { status: migration.ok && tests?.ok && smoke?.ok && sourceHashBefore === sourceHashAfter ? 'pass' : 'revise', source: 'platform-docker', sourceHash: sourceHashAfter, configHash: appEnv.hash, checkedAt: new Date().toISOString(), migration: { ok: migration.ok, output: scrub(migration.output) }, tests: tests ? { ok: tests.ok, output: scrub(tests.output) } : { ok: false, output: '迁移失败，测试未运行' }, smoke: smoke ? { ok: smoke.ok, output: scrub(smoke.output) } : { ok: false, output: '迁移或自动测试失败，启动检查未运行' } };
    await writeFile(path.join(directory, 'qa/verification.json'), JSON.stringify(report, null, 2) + '\n');
    return report;
  } finally { await rm(temp, { recursive: true, force: true }); }
}

async function sourceHash(source) {
  const hash = createHash('sha256'); let total = 0;
  async function walk(dir, prefix = '') {
    for (const item of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (item.name.startsWith('.') || item.name === 'node_modules') throw Error('应用源码不能含隐藏文件或 node_modules');
      const file = path.join(dir, item.name), rel = path.join(prefix, item.name), info = await lstat(file);
      if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile())) throw Error('应用源码含软链接或特殊文件');
      if (info.isDirectory()) await walk(file, rel);
      else { total += info.size; if (total > 20 * 1024 * 1024) throw Error('应用源码超过 20 MB'); hash.update(JSON.stringify([rel, info.size])).update('\0').update(await readFile(file)); }
    }
  }
  await walk(source); return hash.digest('hex');
}

async function containerStatus(name) { const r = await docker(['inspect', '-f', '{{.State.Running}}', name], 15_000); return r.ok && r.output.trim() === 'true'; }
async function containerPort(name, internal) {
  const mapped = await docker(['port', name, String(internal)], 15_000);
  const port = Number(mapped.output.match(/127\.0\.0\.1:(\d+)/)?.[1]);
  if (!mapped.ok || !port) throw Error('无法读取本机应用端口');
  return port;
}
async function waitHealthy(url, healthPath) {
  for (let i = 0; i < 20; i++) {
    try { const response = await fetch(url + healthPath, { signal: AbortSignal.timeout(1500) }); if (response.ok) return true; } catch {}
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  return false;
}

export async function deployApplication(pack, directory, { verification, retestSupported = false } = {}) {
  const app = pack.manifest.application;
  if (!app) throw Error('团队包没有声明应用运行契约');
  const appRoot = app.entry.split('/')[0], source = path.resolve(directory, appRoot);
  const before = await sourceHash(source);
  const appEnv = await applicationEnv(directory);
  const scrub = value => appEnv.secrets.reduce((text, secret) => text.replaceAll(secret, '[已隐藏]'), value || '');
  const test = verification || await verifyApplication(pack, directory);
  if (test.status !== 'pass' || test.source !== 'platform-docker' || test.sourceHash !== before) throw Error('应用源码与已通过的迁移和测试回执不一致，请重新验证');
  if ((test.configHash || createHash('sha256').update('').digest('hex')) !== appEnv.hash) {
    const report = { status: retestSupported ? 'retest' : 'revise', source: 'platform-docker', hash: before, checkedAt: new Date().toISOString(), error: '应用配置已变化，需要重新测试并确认部署' };
    await mkdir(path.join(directory, 'release'), { recursive: true });
    await writeFile(path.join(directory, 'release/deployment.json'), JSON.stringify(report, null, 2) + '\n');
    return report;
  }
  const hash = before;
  const base = path.resolve(directory, '.app-releases');
  const currentFile = path.join(base, 'current.json');
  applicationViews.delete(path.resolve(directory));
  let previous = null; try { previous = JSON.parse(await readFile(currentFile, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (previous?.hash === hash && previous.configHash === appEnv.hash && await containerStatus(previous.container)) {
    previous.url = `http://127.0.0.1:${await containerPort(previous.container, app.port)}`;
    if (!await waitHealthy(previous.url, app.healthPath)) throw Error('当前应用未通过健康检查');
    await writeFile(path.join(directory, 'release/deployment.json'), JSON.stringify(previous, null, 2) + '\n');
    await writeFile(currentFile, JSON.stringify(previous, null, 2) + '\n');
    return previous;
  }
  const id = randomUUID().slice(0, 12), release = path.join(base, id), snapshot = path.join(release, 'app'), data = path.join(release, 'data');
  await mkdir(release, { recursive: true }); await cp(source, snapshot, { recursive: true }); await chmod(snapshot, 0o755);
  if (await sourceHash(snapshot) !== hash) { await rm(release, { recursive: true, force: true }); throw Error('发布快照与通过测试的源码不一致'); }
  await mkdir(data, { mode: 0o700 }); await chmod(data, 0o700);
  const name = `feishu-app-${createHash('sha256').update(path.resolve(directory)).digest('hex').slice(0, 10)}-${id}`;
  let stoppedOld = false, startedNew = false, applicationFailure = false;
  try {
    if (previous?.container && await containerStatus(previous.container)) {
      const stop = await docker(['stop', previous.container], 30_000); if (!stop.ok) throw Error('旧版应用未能停止：' + stop.output);
      stoppedOld = true;
    }
    if (previous?.data) {
      const database = path.join(previous.data, 'app.sqlite');
      if (!(await lstat(database)).isFile()) throw Error('上一版数据库文件无效');
      const db = new DatabaseSync(database);
      try { await backup(db, path.join(data, 'app.sqlite')); } finally { db.close(); }
      await chmod(path.join(data, 'app.sqlite'), 0o600);
    }
    const common = ['--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--pids-limit', '64', '--memory', '512m', '--cpus', '1', '--user', containerUser(),
      '--mount', `type=bind,src=${snapshot},dst=/workspace/${appRoot},readonly`, '--mount', `type=bind,src=${data},dst=/data`, '--tmpfs', '/tmp:rw,noexec,nosuid,size=64m', ...appEnv.args, '-e', 'APP_DB_PATH=/data/app.sqlite', '-e', `MIGRATION_PATH=/workspace/${app.migration}`, '-e', `PORT=${app.port}`, '--workdir', '/workspace'];
    const migrate = await docker(['run', '--rm', '--network', 'none', ...common, image, 'node', '--input-type=module', '-e', migrateScript], 60_000);
    if (!migrate.ok) { applicationFailure = migrate.code === 1 && !migrate.timedOut; throw Error('部署迁移失败：' + migrate.output); }
    const hostPort = previous?.url ? Number(new URL(previous.url).port) : null;
    const start = await docker(['run', '-d', '--restart', 'unless-stopped', '--name', name, '--network', 'bridge', '-p', `127.0.0.1:${hostPort || ''}:${app.port}`, '-e', 'NODE_ENV=production', ...common, image, 'node', `/workspace/${app.entry}`], 30_000);
    if (!start.ok) throw Error('启动应用失败：' + start.output);
    startedNew = true;
    const port = await containerPort(name, app.port);
    const url = `http://127.0.0.1:${port}`;
    if (!await waitHealthy(url, app.healthPath)) { applicationFailure = true; throw Error('新版本健康检查未通过'); }
    const report = { status: 'pass', source: 'platform-docker', hash, configHash: appEnv.hash, container: name, data, url, checkedAt: new Date().toISOString() };
    await mkdir(path.join(directory, 'release'), { recursive: true });
    await writeFile(path.join(directory, 'release/deployment.json'), JSON.stringify(report, null, 2) + '\n');
    await writeFile(currentFile, JSON.stringify(report, null, 2) + '\n');
    if (stoppedOld) await docker(['rm', previous.container], 15_000);
    return report;
  } catch (error) {
    if (startedNew) await docker(['rm', '-f', name], 15_000);
    if (stoppedOld) {
      const restarted = await docker(['start', previous.container], 30_000);
      if (restarted.ok) {
        previous.url = `http://127.0.0.1:${await containerPort(previous.container, app.port)}`;
        if (!await waitHealthy(previous.url, app.healthPath)) throw Error('发布失败，旧版也未恢复健康：' + error.message);
        await writeFile(currentFile, JSON.stringify(previous, null, 2) + '\n');
        await writeFile(path.join(directory, 'release/deployment.json'), JSON.stringify(previous, null, 2) + '\n');
      }
    }
    await rm(release, { recursive: true, force: true });
    if (!applicationFailure) throw error;
    const report = { status: 'revise', source: 'platform-docker', hash, checkedAt: new Date().toISOString(), error: scrub(error.message).slice(0, 2000) };
    await mkdir(path.join(directory, 'release'), { recursive: true });
    await writeFile(path.join(directory, 'release/deployment.json'), JSON.stringify(report, null, 2) + '\n');
    return report;
  }
}

export async function reconfigureApplication(pack, directory) {
  let current;
  try { current = JSON.parse(await readFile(path.join(directory, '.app-releases/current.json'), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return { applied: false }; throw error; }
  const appRoot = pack.manifest.application.entry.split('/')[0];
  if (current.hash !== await sourceHash(path.resolve(directory, appRoot))) throw Error('应用源码已变化，请先回到工作流完成测试和发布');
  const result = await deployApplication(pack, directory);
  return { applied: result.status === 'pass', status: result.status, error: result.error };
}

const applicationViews = new Map();
const applicationViewTtlMs = 7_000;

export async function applicationView(directory, { inspect = containerStatus, now = Date.now } = {}) {
  try {
    const current = JSON.parse(await readFile(path.join(directory, '.app-releases/current.json'), 'utf8'));
    const key = path.resolve(directory);
    if (current.status !== 'pass' || !/^http:\/\/127\.0\.0\.1:\d+$/.test(current.url || '')) {
      applicationViews.delete(key);
      return null;
    }
    const stamp = [current.container, current.url, current.checkedAt].join('\0');
    const cached = applicationViews.get(key);
    if (cached?.stamp === stamp && cached.expires > now()) return { ...await cached.value };
    const value = Promise.resolve().then(async () => ({ url: current.url, checkedAt: current.checkedAt, status: await inspect(current.container) ? 'running' : 'stopped' }));
    applicationViews.set(key, { stamp, expires: now() + applicationViewTtlMs, value });
    if (applicationViews.size > 128) applicationViews.delete(applicationViews.keys().next().value);
    try { return { ...await value }; }
    catch (error) { if (applicationViews.get(key)?.value === value) applicationViews.delete(key); throw error; }
  } catch (error) { if (error.code === 'ENOENT') return null; return null; }
}
