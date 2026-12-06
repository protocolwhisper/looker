export async function readJson(request, maxBytes, missingMessage, tooLongMessage) {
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
