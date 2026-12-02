import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, stat, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { applicationConfig, applicationEnv, changeApplicationConfig } from '../src/packages/app-config.mjs';

const id = '12345678-1234-1234-1234-123456789abc';

test('项目应用配置只公开变量名，密钥文件限本机用户读取并传给容器文件入口', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'app-config-'));
  try {
    const workspace = path.join(root, 'workspace', id);
    await mkdir(workspace, { recursive: true });
    await changeApplicationConfig(root, id, 'APPROVER_SECRET', 'test-secret-123');
    const file = path.join(root, 'data/app-env', `${id}.env`);
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.equal((await stat(path.dirname(file))).mode & 0o777, 0o700);
    assert.equal((await readFile(file, 'utf8')), 'APPROVER_SECRET=test-secret-123\n');
    assert.deepEqual(await applicationConfig(root, id), { keys: ['APPROVER_SECRET'] });
    const env = await applicationEnv(workspace);
    assert.deepEqual(env.args, ['--env-file', file]);
    assert.ok(!JSON.stringify(await applicationConfig(root, id)).includes('test-secret-123'));
    await changeApplicationConfig(root, id, 'APPROVER_SECRET', null);
    assert.deepEqual((await applicationEnv(workspace)).args, []);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('项目应用配置拒绝平台保留变量、换行和软链接', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'app-config-'));
  try {
    for (const key of ['MODEL_API_KEY', 'FEISHU_APP_ID', 'APP_DB_PATH', 'PORT', 'lowercase']) {
      await assert.rejects(changeApplicationConfig(root, id, key, 'value'), /保留项|无效/);
    }
    await assert.rejects(changeApplicationConfig(root, id, 'APPROVER_SECRET', 'one\ntwo'), /无效/);
    await mkdir(path.join(root, 'data/app-env'), { recursive: true });
    await symlink('/etc/passwd', path.join(root, 'data/app-env', `${id}.env`));
    await assert.rejects(applicationConfig(root, id), /权限或大小/);
    await rm(path.join(root, 'data/app-env'), { recursive: true, force: true });
    await symlink(os.tmpdir(), path.join(root, 'data/app-env'));
    await assert.rejects(changeApplicationConfig(root, id, 'APPROVER_SECRET', 'test-value'), /软链接/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
