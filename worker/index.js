const SAMPLE_PROMPT = 'Summarize public Hedera token transfers for account 0.0.789.';
const RETENTION_SECONDS = 7 * 24 * 60 * 60;

async function savePrompt(request, db) {
  const mediaType = request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
  if (mediaType !== 'application/json') {
    return new Response('Expected application/json', { status: 415 });
  }

  const reader = request.body?.getReader();
  if (!reader) return new Response('Enter a prompt', { status: 400 });

  const decoder = new TextDecoder();
  let body = '';
  let bytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > 2500) {
      await reader.cancel();
      return new Response('Prompt is too long', { status: 413 });
    }
    body += decoder.decode(value, { stream: true });
  }

  let submission;
  try {
    submission = JSON.parse(body + decoder.decode());
  } catch {
    return new Response('Invalid JSON', { status: 400 });
  }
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

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== '/api/prompts') return new Response('Not found', { status: 404 });
    if (request.method !== 'POST') {
      return new Response(null, { status: 405, headers: { Allow: 'POST' } });
    }
    if (request.headers.get('Origin') !== url.origin) {
      return new Response('Expected a same-origin request', { status: 403 });
    }
    return savePrompt(request, env.PROMPTS);
  },

  async scheduled(controller, env) {
    const cutoff = Math.floor(controller.scheduledTime / 1000) - RETENTION_SECONDS;
    await env.PROMPTS.prepare('DELETE FROM custom_prompts WHERE created_at <= ?').bind(cutoff).run();
  },
};
