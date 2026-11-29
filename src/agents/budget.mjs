import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const money = (name, env, required = false) => {
  const raw = env[name];
  if (raw === undefined || raw === '') {
    if (required) throw Error(`预算已启用，请配置 ${name}`);
    return null;
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw Error(`${name} 必须是正数`);
  return value;
};

export function budgetRates(env = process.env) {
  const limit = money('AGENT_PROJECT_BUDGET_USD', env);
  if (limit === null) return null;
  const input = money('MODEL_INPUT_USD_PER_MTOK', env, true);
  const output = money('MODEL_OUTPUT_USD_PER_MTOK', env, true);
  return { limit, input, output,
    cacheRead: money('MODEL_CACHE_READ_USD_PER_MTOK', env) ?? input,
    cacheWrite: money('MODEL_CACHE_WRITE_USD_PER_MTOK', env) ?? input };
}

export function estimatedCost(stats = {}, rates) {
  if (!rates) return 0;
  const estimate = ((stats.inputTokens || 0) * rates.input + (stats.outputTokens || 0) * rates.output +
    (stats.cacheReadInputTokens || 0) * rates.cacheRead + (stats.cacheCreationInputTokens || 0) * rates.cacheWrite) / 1_000_000;
  return Math.max(estimate, Number(stats.costUsd) || 0);
}

export function createProjectBudget(root, env = process.env) {
  const rates = budgetRates(env);
  if (!rates) return null;
  const dir = path.join(root, 'data/agent-budget');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const file = path.join(dir, 'usage.sqlite');
  const db = new DatabaseSync(file);
  chmodSync(file, 0o600);
  db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS usage (project TEXT PRIMARY KEY, usd REAL NOT NULL DEFAULT 0, input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0);');
  const key = projectDir => createHash('sha256').update(path.resolve(projectDir)).digest('hex');
  return {
    rates,
    remaining(projectDir) {
      const spent = db.prepare('SELECT usd FROM usage WHERE project=?').get(key(projectDir))?.usd || 0;
      return Math.max(0, rates.limit - spent);
    },
    record(projectDir, stats) {
      const usd = estimatedCost(stats, rates);
      if (!Number.isFinite(usd) || usd < 0) throw Error('模型用量无效');
      db.prepare(`INSERT INTO usage(project,usd,input_tokens,output_tokens) VALUES(?,?,?,?)
        ON CONFLICT(project) DO UPDATE SET usd=usd+excluded.usd,input_tokens=input_tokens+excluded.input_tokens,output_tokens=output_tokens+excluded.output_tokens`)
        .run(key(projectDir), usd, stats.inputTokens || 0, stats.outputTokens || 0);
      return usd;
    },
    close() { db.close(); },
  };
}
