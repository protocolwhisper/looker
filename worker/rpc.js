import { readJson } from './json.js';

export const SPONSORED_RPC_PATH = '/api/rpc/sponsored';
export const PAID_RPC_PATH = '/call/rpc-paid';
export const RPC_DISCOVERY_PATH = '/api/rpc/routes';
const METHOD = 'eth_blockNumber';

function httpsUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.hash ? url : null;
  } catch {
    return null;
  }
}

function rpcError(id, code, message, status) {
  return Response.json({ jsonrpc: '2.0', id, error: { code, message } }, { status });
}

export function rpcDemoRoutes(env) {
  const custom = Boolean(httpsUrl(env.RPC_UPSTREAM_URL));
  return {
    network: custom ? env.RPC_NETWORK || 'Custom EVM RPC' : 'Ethereum Sepolia',
    upstream: custom ? 'custom' : 'public testnet',
    routes: [
      { mode: 'sponsored', path: SPONSORED_RPC_PATH, method: METHOD, available: Boolean(custom || httpsUrl(env.DEMO_RPC_PUBLIC_URL)) },
      { mode: 'paid', path: PAID_RPC_PATH, method: METHOD, available: Boolean(httpsUrl(env.RPC_PAID_GATEWAY_URL)) },
    ],
  };
}

export async function serveDemoRpc(request, path, env) {
  const mode = path === SPONSORED_RPC_PATH ? 'sponsored' : 'paid';
  const upstream = mode === 'sponsored'
    ? httpsUrl(env.RPC_UPSTREAM_URL) ?? httpsUrl(env.DEMO_RPC_PUBLIC_URL)
    : httpsUrl(env.RPC_PAID_GATEWAY_URL);
  if (!upstream) return rpcError(null, -32000, 'This RPC route is not configured.', 503);

  const incoming = await readJson(request, 2048, 'JSON-RPC request required', 'JSON-RPC request is too large');
  if (incoming instanceof Response) return rpcError(null, -32600, await incoming.text(), incoming.status);
  const id = incoming?.id;
  if (incoming?.jsonrpc !== '2.0' || !(typeof id === 'string' || Number.isSafeInteger(id) || id === null)) {
    return rpcError(null, -32600, 'Send a single JSON-RPC 2.0 request with an id.', 400);
  }
  if (incoming.method !== METHOD) return rpcError(id, -32601, 'This demo serves eth_blockNumber.', 400);
  if (Object.hasOwn(incoming, 'params') && (!Array.isArray(incoming.params) || incoming.params.length)) {
    return rpcError(id, -32602, 'eth_blockNumber takes no parameters.', 400);
  }
  if (Object.keys(incoming).some(key => !['jsonrpc', 'id', 'method', 'params'].includes(key))) {
    return rpcError(id, -32600, 'Unexpected JSON-RPC fields.', 400);
  }

  const headers = new Headers({ 'Content-Type': 'application/json' });
  if (mode === 'paid') {
    // The existing Rust importer uses a flat request schema for this route.
    if (!Number.isSafeInteger(id) || Object.hasOwn(incoming, 'params')) {
      return rpcError(id, -32602, 'The paid demo requires an integer id and omitted params.', 400);
    }
    const signature = request.headers.get('PAYMENT-SIGNATURE');
    if (signature) headers.set('PAYMENT-SIGNATURE', signature);
  }
  try {
    const response = await fetch(upstream.href, {
      method: 'POST', headers, redirect: 'manual', signal: AbortSignal.timeout(8000),
      body: JSON.stringify(incoming),
    });
    if (response.status >= 300 && response.status < 400) {
      return rpcError(id, -32000, 'The upstream RPC returned an unexpected redirect.', 502);
    }
    if (mode === 'paid') {
      const relayHeaders = new Headers({ 'Cache-Control': 'no-store' });
      for (const header of ['Content-Type', 'PAYMENT-REQUIRED', 'PAYMENT-RESPONSE']) {
        const value = response.headers.get(header);
        if (value) relayHeaders.set(header, value);
      }
      return new Response(response.body, { status: response.status, headers: relayHeaders });
    }
    if (!response.ok) return rpcError(id, -32000, 'The upstream RPC returned an error.', 502);
    const payload = await readJson(response, 4096, 'The upstream returned no response', 'The upstream response is too large');
    if (payload instanceof Response || payload?.jsonrpc !== '2.0' || payload.id !== id
      || typeof payload.result !== 'string' || !/^0x[0-9a-f]+$/i.test(payload.result)) {
      return rpcError(id, -32000, 'The upstream could not return a block height.', 502);
    }
    return Response.json({ jsonrpc: '2.0', id, result: payload.result }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return rpcError(id, -32000, 'The upstream RPC is unavailable.', 502);
  }
}
