/** `npm run loadtest -- --url=…`: the smoke load test's command (tools/loadtest/smoke.ts). */
import { CORE_COMMIT } from '../../src/shared/coreCommit';
import { BUDGET, runLoad, signIn, summarise } from './smoke';

const arg = (name: string, fallback: string): string =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;

async function main(): Promise<number> {
  const url = arg('url', '').replace(/\/+$/, '');
  if (url === '') {
    process.stderr.write('usage: npm run loadtest -- --url=https://api.staging.example.com [--rps=200] [--seconds=60] [--readers=50]\n');
    return 2;
  }
  const core = arg('core', CORE_COMMIT);
  const tokens = await signIn(url, Number(arg('readers', '50')), core);
  const summary = summarise(await runLoad({ url, tokens, rps: Number(arg('rps', '200')), seconds: Number(arg('seconds', '60')), core }));
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  process.stdout.write(
    summary.withinBudget
      ? `within budget: p95 ${summary.p95} ms <= ${BUDGET.p95}, p99 ${summary.p99} ms <= ${BUDGET.p99}\n`
      : `OVER BUDGET: p95 ${summary.p95} ms (budget ${BUDGET.p95}), p99 ${summary.p99} ms (budget ${BUDGET.p99}), ${summary.failed} failed\n`,
  );
  return summary.withinBudget ? 0 : 1;
}

void main().then((code) => process.exit(code));
