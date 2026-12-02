import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationPreflight } from '../src/packages/app-runner.mjs';

test('应用安装预检只读取 Docker 状态与本机镜像，不在安装阶段下载', async () => {
  const calls = [];
  const pack = { manifest: { application: { entry: 'app/server.mjs' } } };
  const check = await applicationPreflight(pack, {
    run: async args => {
      calls.push(args);
      return { ok: args[0] === 'version' };
    },
  });
  assert.equal(check.dockerReady, true);
  assert.equal(check.imageReady, false);
  assert.deepEqual(calls.map(args => args.slice(0, 2)), [['version', '--format'], ['image', 'inspect']]);
  assert.equal((await applicationPreflight({ manifest: {} })).required, false);
});
