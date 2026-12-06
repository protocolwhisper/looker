const SAMPLE_PROMPT = 'Summarize public Hedera token transfers for account 0.0.789.';
const RETENTION_SECONDS = 7 * 24 * 60 * 60;
const MAX_KEYWORDS = 6;
const GENERIC_URL_TERMS = new Set(['api', 'apis', 'www', 'docs', 'openapi', 'swagger', 'json', 'rest', 'graphql', 'co', 'com', 'net', 'org']);

async function readJson(request, maxBytes, missingMessage, tooLongMessage) {
  const mediaType = request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
  if (mediaType !== 'application/json') {
    return new Response('Expected application/json', { status: 415 });
  }

  const reader = request.body?.getReader();
  if (!reader) return new Response(missingMessage, { status: 400 });

  const decoder = new TextDecoder();
  let body = '';
  let bytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > maxBytes) {
      await reader.cancel();
      return new Response(tooLongMessage, { status: 413 });
    }
    body += decoder.decode(value, { stream: true });
  }

  try {
    return JSON.parse(body + decoder.decode());
  } catch {
    return new Response('Invalid JSON', { status: 400 });
  }
}

async function savePrompt(request, db) {
  const submission = await readJson(request, 2500, 'Enter a prompt', 'Prompt is too long');
  if (submission instanceof Response) return submission;
  const prompt = typeof submission?.prompt === 'string' ? submission.prompt.trim() : '';
  const result = submission?.result;
  if (!prompt || prompt.length > 400) {
    return new Response('Enter a prompt of 1–400 characters', { status: 400 });
  }
  if (result !== 'transfer-summary' && result !== 'no-match') {
    return new Response('Invalid discovery result', { status: 400 });
  }
  if (prompt !== SAMPLE_PROMPT) {
    await db.prepare('INSERT INTO custom_prompts (prompt, result) VALUES (?, ?)')
      .bind(prompt, result).run();
  }
  return new Response(null, { status: 204 });
}

function parseApiUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || !url.hostname.includes('.') || url.username || url.password || url.search || url.hash) {
    return null;
  }
  return url;
}

function inferKeywords(url) {
  const hostnameLabels = url.hostname.split('.').slice(0, -1).reverse();
  const terms = [url.pathname, ...hostnameLabels].join(' ').toLowerCase().match(/[a-z][a-z0-9]{2,31}/g) ?? [];
  return [...new Set(terms.filter(term => !GENERIC_URL_TERMS.has(term) && !/^v\d+$/.test(term)))].slice(0, MAX_KEYWORDS);
}

async function valueApi(request, db) {
  const submission = await readJson(request, 4096, 'Enter an API URL', 'Valuation request is too large');
  if (submission instanceof Response) return submission;
  const apiUrl = parseApiUrl(submission?.url);
  if (!apiUrl) return new Response('Enter an HTTPS API URL without credentials, query parameters, or a fragment', { status: 400 });

  const provided = submission?.keywords ?? [];
  if (!Array.isArray(provided) || provided.length > MAX_KEYWORDS || provided.some(keyword =>
    typeof keyword !== 'string' || !/^[a-z0-9][a-z0-9 -]{1,39}$/i.test(keyword.trim())
  )) {
    return new Response('Enter up to six keywords or phrases of 2–40 letters, numbers, spaces, or hyphens', { status: 400 });
  }
  const keywords = provided.length
    ? [...new Set(provided.map(keyword => keyword.trim().toLowerCase().replace(/ +/g, ' ')))]
    : inferKeywords(apiUrl);

  let signal = 'unavailable';
  if (keywords.length) {
    const matches = keywords.map(() => 'instr(lower(prompt), ?) > 0').join(' OR ');
    const cutoff = Math.floor(Date.now() / 1000) - RETENTION_SECONDS;
    const row = await db.prepare(`
      SELECT COUNT(*) AS matches FROM (
        SELECT 1 FROM custom_prompts WHERE created_at > ? AND (${matches}) LIMIT 25
      )
    `).bind(cutoff, ...keywords).first();
    signal = row.matches >= 25 ? 'high' : row.matches >= 5 ? 'some' : 'limited';
  }

  return Response.json({ url: apiUrl.href, keywords, demand: { signal, window_days: 7 } }, {
    headers: { 'Cache-Control': 'no-store' },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const isValuation = url.pathname === '/api/valuation';
    if (!isValuation && url.pathname !== '/api/prompts') return new Response('Not found', { status: 404 });
    if (request.method !== 'POST') {
      return new Response(null, { status: 405, headers: { Allow: 'POST' } });
    }
    const origin = request.headers.get('Origin');
    if ((!isValuation || origin !== null) && origin !== url.origin) {
      return new Response('Expected a same-origin request', { status: 403 });
    }
    return isValuation ? valueApi(request, env.PROMPTS) : savePrompt(request, env.PROMPTS);
  },

  async scheduled(controller, env) {
    const cutoff = Math.floor(controller.scheduledTime / 1000) - RETENTION_SECONDS;
    await env.PROMPTS.prepare('DELETE FROM custom_prompts WHERE created_at <= ?').bind(cutoff).run();
  },
};
