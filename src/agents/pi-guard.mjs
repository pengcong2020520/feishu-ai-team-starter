import { estimatedCost, budgetRates } from './budget.mjs';

const limits = { route: 4, chat: 8, review: 24, archive: 24, work: 40, vision: 2 };

export function piTurnGuard(agent, stats, { mode, budgetUsd, env = process.env } = {}) {
  const configured = env[`PI_${mode.toUpperCase()}_MAX_TURNS`];
  const maxTurns = configured === undefined ? limits[mode] : Number(configured);
  if (!Number.isInteger(maxTurns) || maxTurns < 1 || maxTurns > 200) throw Error(`PI_${mode.toUpperCase()}_MAX_TURNS 必须在 1～200 之间`);
  const rates = budgetRates(env);
  const seen = new Set();
  let reason = '';
  const collect = () => {
    for (const message of agent?.state?.messages || []) {
      if (message.role !== 'assistant' || seen.has(message)) continue;
      seen.add(message);
      const usage = message.usage || {};
      stats.turns++;
      stats.inputTokens += usage.input || 0;
      stats.outputTokens += usage.output || 0;
      stats.cacheReadInputTokens += usage.cacheRead || 0;
      stats.cacheCreationInputTokens += usage.cacheWrite || 0;
      stats.costUsd = (stats.costUsd || 0) + (usage.cost?.total || 0);
    }
    if (budgetUsd != null && rates && estimatedCost(stats, rates) >= budgetUsd) {
      reason ||= 'Pi 本轮已达到项目剩余预算';
      agent?.abort?.();
    }
  };
  const unsubscribe = agent?.subscribe?.(event => {
    if (event.type === 'message_end') collect();
    if (event.type === 'turn_start' && stats.turns >= maxTurns) {
      reason ||= `Pi 已达到最大 ${maxTurns} 轮`;
      agent.abort();
    }
  });
  return { collect, close: () => unsubscribe?.(), get reason() { return reason; } };
}
