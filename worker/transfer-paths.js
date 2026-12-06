import { readJson } from './json.js';

export const TRANSFER_PATHS_PATH = '/api/hedera/transfer-paths';

const ROOT = '0.0.100';
// Synthetic outgoing HBAR transfers, ordered by consensus time.
const TRANSFERS = [
  { from: ROOT, to: '0.0.201', amount_tinybars: '100000000', consensus_second: 1700000000 },
  { from: ROOT, to: '0.0.202', amount_tinybars: '50000000', consensus_second: 1700000001 },
  { from: '0.0.201', to: '0.0.301', amount_tinybars: '75000000', consensus_second: 1700000002 },
  { from: '0.0.301', to: ROOT, amount_tinybars: '10000000', consensus_second: 1700000003 },
  { from: '0.0.301', to: '0.0.401', amount_tinybars: '25000000', consensus_second: 1700000004 },
];

export async function serveTransferPaths(request) {
  const input = await readJson(request, 1024, 'Enter an account and hop count', 'Request is too large');
  if (input instanceof Response) return input;
  const { account, hops } = input ?? {};
  if (typeof account !== 'string' || !/^\d+\.\d+\.\d+$/.test(account)
    || !Number.isInteger(hops) || hops < 1 || hops > 3
    || Object.keys(input).some(field => field !== 'account' && field !== 'hops')) {
    return Response.json({ error: 'Enter a Hedera account ID and an integer hop count from 1 to 3' }, { status: 400 });
  }
  if (account !== ROOT) {
    return Response.json({ error: 'This demo has fixture data for account 0.0.100', source: 'fixture' }, { status: 404 });
  }

  const results = [];
  function visit(from, previousSecond, depth, visited) {
    if (depth > hops) return;
    for (const transfer of TRANSFERS) {
      if (transfer.from !== from || transfer.consensus_second < previousSecond || visited.has(transfer.to)) continue;
      results.push({ hop: depth, ...transfer });
      visit(transfer.to, transfer.consensus_second, depth + 1, new Set([...visited, transfer.to]));
    }
  }
  visit(account, 0, 1, new Set([account]));
  results.sort((a, b) => a.hop - b.hop || a.consensus_second - b.consensus_second);
  return Response.json({ source: 'fixture', asset: 'HBAR', account, hops, transfers: results }, {
    headers: { 'Cache-Control': 'no-store' },
  });
}
