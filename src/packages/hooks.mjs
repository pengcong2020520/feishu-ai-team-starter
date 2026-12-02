import { verifyApplication, deployApplication } from './app-runner.mjs';

const platformHooks = {
  'app-verification': verifyApplication,
  'app-deployment': deployApplication,
};

// The project state is outside the agent workspace. A completed visit is never
// replayed by validation, UI refreshes, or service recovery.
export async function runPlatformHook({ project, node, pack, directory, save, runners = platformHooks }) {
  const run = runners[node.validator];
  if (!run) return null;
  const key = `${node.id}:${project.visits[node.id] || 1}`;
  project.hooks ||= {};
  if (project.hooks[key]) return project.hooks[key];

  let options;
  if (node.validator === 'app-deployment') {
    const verification = Object.values(project.hooks)
      .filter(receipt => receipt.hook === 'app-verification' && receipt.status === 'pass')
      .at(-1);
    if (!verification) throw Error('缺少平台实际测试通过记录，不能发布');
    options = { verification, retestSupported: Boolean(node.route?.cases.retest) };
  }
  const receipt = await run(pack, directory, options);
  if (!receipt || !['pass', 'revise', ...(node.validator === 'app-deployment' ? ['retest'] : [])].includes(receipt.status) || receipt.source !== 'platform-docker') {
    throw Error('平台 Hook 没有返回有效回执');
  }
  project.hooks[key] = { ...receipt, hook: node.validator };
  try { await save(); } catch (error) { delete project.hooks[key]; throw error; }
  return receipt;
}
