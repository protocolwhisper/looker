const HOUR_SECONDS = 3600;

function startOfHour(seconds) {
  return Math.floor(seconds / HOUR_SECONDS) * HOUR_SECONDS;
}

export function recordApiMetric(ctx, db, endpoint, started, failed) {
  if (!ctx?.waitUntil) return;
  const hour = startOfHour(Math.floor(Date.now() / 1000));
  const duration = Math.max(0, Math.round(performance.now() - started));
  ctx.waitUntil(db.prepare(`
    INSERT INTO api_metrics_hourly (hour, endpoint, requests, failures, total_ms)
    VALUES (?, ?, 1, ?, ?)
    ON CONFLICT (hour, endpoint) DO UPDATE SET
      requests = requests + 1,
      failures = failures + excluded.failures,
      total_ms = total_ms + excluded.total_ms
  `).bind(hour, endpoint, Number(failed), duration).run().catch(error => {
    console.error('Could not record API metrics', error);
  }));
}

export async function readApiMetrics(db, rpcConfigured) {
  const end = startOfHour(Math.floor(Date.now() / 1000));
  const start = end - 23 * HOUR_SECONDS;
  const { results } = await db.prepare(`
    SELECT hour, endpoint, requests, failures, total_ms
    FROM api_metrics_hourly WHERE hour BETWEEN ? AND ? ORDER BY hour, endpoint
  `).bind(start, end).all();

  const hourly = Array.from({ length: 24 }, (_, i) => ({
    hour: start + i * HOUR_SECONDS, requests: 0, failures: 0,
  }));
  const endpoints = new Map();
  for (const row of results) {
    const hour = hourly[(row.hour - start) / HOUR_SECONDS];
    hour.requests += row.requests;
    hour.failures += row.failures;
    const endpoint = endpoints.get(row.endpoint) ?? {
      endpoint: row.endpoint, requests: 0, failures: 0, total_ms: 0,
    };
    endpoint.requests += row.requests;
    endpoint.failures += row.failures;
    endpoint.total_ms += row.total_ms;
    endpoints.set(row.endpoint, endpoint);
  }
  const metrics = [...endpoints.values()].map(endpoint => ({
    ...endpoint, average_ms: Math.round(endpoint.total_ms / endpoint.requests),
  })).sort((left, right) => right.requests - left.requests || left.endpoint.localeCompare(right.endpoint));
  return { hourly, endpoints: metrics, rpc_configured: rpcConfigured };
}

export function pruneApiMetrics(db, cutoff) {
  return db.prepare('DELETE FROM api_metrics_hourly WHERE hour < ?')
    .bind(startOfHour(cutoff - 30 * 24 * HOUR_SECONDS)).run();
}
