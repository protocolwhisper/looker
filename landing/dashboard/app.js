const rpcStatus = document.getElementById('rpc-network');
const sponsored = document.getElementById('sponsored-run');
const paid = document.getElementById('paid-run');
const metricsStatus = document.getElementById('metrics-status');
const panel = document.getElementById('metrics-panel');
const signIn = document.getElementById('metrics-sign-in');
const refresh = document.getElementById('metrics-refresh');
const metricRows = document.getElementById('metrics-endpoints');
const chart = document.getElementById('traffic-chart');
const format = new Intl.NumberFormat();
const hourFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });

async function runRpc(button, route, output, isPaid) {
  button.disabled = true;
  output.textContent = 'Requesting…';
  try {
    const response = await fetch(route.path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: route.method }),
    });
    if (isPaid && response.status === 402 && response.headers.has('PAYMENT-REQUIRED')) {
      const challenge = await response.json();
      const quote = challenge.accepts?.[0];
      output.textContent = quote
        ? `Payment required: ${quote.amount} tinybars to ${quote.payTo}.`
        : 'Payment challenge received. Use an x402-capable agent to continue.';
    } else {
      const body = await response.json();
      if (!response.ok || body.error) throw new Error(body.error?.message || 'The RPC call failed.');
      output.textContent = `Block ${format.format(BigInt(body.result))}`;
    }
  } catch (error) {
    output.textContent = error.message || 'The RPC call failed.';
  } finally {
    button.disabled = false;
    if (!panel.hidden) void loadMetrics();
  }
}

async function loadRoutes() {
  try {
    const response = await fetch('/api/rpc/routes');
    if (!response.ok) throw new Error();
    const { network, upstream, routes } = await response.json();
    rpcStatus.textContent = `${network} · ${upstream === 'custom' ? 'Custom upstream' : 'Public testnet upstream'}`;
    const sponsoredRoute = routes.find(route => route.mode === 'sponsored');
    const paidRoute = routes.find(route => route.mode === 'paid');
    sponsored.disabled = !sponsoredRoute?.available;
    paid.disabled = !paidRoute?.available;
    document.getElementById('paid-summary').textContent = paidRoute?.available
      ? 'Hedera Testnet x402. Request a quote before signing a payment.'
      : 'Awaiting the Hedera Testnet payment gateway.';
    sponsored.addEventListener('click', () => runRpc(sponsored, sponsoredRoute, document.getElementById('sponsored-result'), false));
    paid.addEventListener('click', () => runRpc(paid, paidRoute, document.getElementById('paid-result'), true));
  } catch {
    rpcStatus.textContent = 'Could not load RPC routes. Refresh the page to retry.';
  }
}

function renderMetrics({ hourly, endpoints }) {
  const requests = hourly.reduce((sum, item) => sum + item.requests, 0);
  const failures = hourly.reduce((sum, item) => sum + item.failures, 0);
  const elapsed = endpoints.reduce((sum, item) => sum + item.total_ms, 0);
  document.getElementById('total-requests').textContent = format.format(requests);
  document.getElementById('total-failures').textContent = format.format(failures);
  document.getElementById('total-latency').textContent = requests ? `${Math.round(elapsed / requests)} ms` : '—';
  const peak = Math.max(1, ...hourly.map(item => item.requests));
  const hours = hourly.map(({ hour, requests }) => ({
    label: `${hourFormat.format(hour * 1000)} UTC · ${requests} requests`,
    height: requests * 100 / peak,
  }));
  chart.setAttribute('aria-label', hours.map(item => item.label).join('. '));
  chart.replaceChildren(...hours.map(item => {
    const bar = document.createElement('span');
    bar.style.height = item.height + '%';
    bar.title = item.label;
    return bar;
  }));
  document.getElementById('metrics-window').textContent =
    `From ${hourFormat.format(hourly[0].hour * 1000)} to ${hourFormat.format(hourly.at(-1).hour * 1000)} UTC`;
  metricRows.replaceChildren(...endpoints.map(endpoint => {
    const row = document.createElement('tr');
    for (const value of [endpoint.endpoint, endpoint.requests, endpoint.failures, endpoint.average_ms + ' ms']) {
      const cell = row.insertCell();
      cell.textContent = value;
    }
    return row;
  }));
  return requests;
}

async function loadMetrics() {
  refresh.disabled = true;
  try {
    const response = await fetch('/api/provider/metrics');
    if (response.status === 401) {
      panel.hidden = true;
      refresh.hidden = true;
      signIn.hidden = false;
      metricsStatus.textContent = 'Sign in to view API traffic.';
      return;
    }
    if (!response.ok) throw new Error();
    const requests = renderMetrics(await response.json());
    signIn.hidden = true;
    metricsStatus.textContent = requests ? '' : 'No API traffic recorded in this window yet.';
    panel.hidden = false;
    refresh.hidden = false;
  } catch {
    metricsStatus.textContent = 'Could not load API traffic. Try again.';
    refresh.hidden = false;
  } finally {
    refresh.disabled = false;
  }
}

refresh.addEventListener('click', loadMetrics);
await Promise.all([loadRoutes(), loadMetrics()]);
