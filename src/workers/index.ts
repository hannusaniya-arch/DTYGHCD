import { env } from '../config/env';
import { logger } from '../utils/logger';
import { runEvmMonitorCycle } from './evmMonitor';
import { runTronMonitorCycle } from './tronMonitor';
import { runDistributionCycle, runExpiryCycle } from './distributionWorker';

// Each network/worker runs on its own interval so a slow or failing RPC on
// one chain never blocks payment processing on another (see architecture
// note in README: "separate workers/queues ... so temporary RPC/API
// failures do not corrupt orders").

function loop(name: string, fn: () => Promise<void>, intervalMs: number) {
  let running = false;
  setInterval(async () => {
    if (running) return; // skip overlapping runs if a cycle takes longer than the interval
    running = true;
    try {
      await fn();
    } catch (err) {
      logger.error({ worker: name, err }, 'worker cycle threw');
    } finally {
      running = false;
    }
  }, intervalMs);
  logger.info({ worker: name, intervalMs }, 'worker loop started');
}

/** Starts all background polling loops. Exported so the combined
 * single-process entrypoint (src/server.ts) can start these alongside the
 * bot/API in one Node process — running this file directly
 * (`node dist/workers/index.js`) still works standalone. */
export function startWorkers() {
  loop('bep20-monitor', () => runEvmMonitorCycle('BEP20', env.BSC_RPC_URL), env.MONITOR_POLL_INTERVAL_MS);
  loop('erc20-monitor', () => runEvmMonitorCycle('ERC20', env.ETH_RPC_URL), env.MONITOR_POLL_INTERVAL_MS);
  loop('trc20-monitor', () => runTronMonitorCycle(), env.MONITOR_POLL_INTERVAL_MS);
  loop('distribution', runDistributionCycle, env.MONITOR_POLL_INTERVAL_MS);
  loop('order-expiry', runExpiryCycle, 60_000);

  logger.info('all workers started');
}

if (require.main === module) {
  startWorkers();
}
