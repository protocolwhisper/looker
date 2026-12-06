import { readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { accountFromPem, privateKeyFromPem } from './test-identity.mjs';
import { signChallenge } from './sign-hedera.mjs';

const mirror = 'https://testnet.mirrornode.hedera.com/api/v1';
const [command, gateway, paymentFile = 'state/hedera-live-payment.json'] = process.argv.slice(2);
if (command === 'verify') {
  const { payment } = JSON.parse(readFileSync(gateway || 'state/live-demo/payment.json', 'utf8'));
  const facilitator = new URL(process.env.LOOKER_FACILITATOR || 'https://api.testnet.blocky402.com');
  if (facilitator.protocol !== 'https:') throw new Error('Use an HTTPS facilitator for live verification');
  const response = await fetch(new URL('/verify', facilitator), {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ x402Version: 2, paymentPayload: payment, paymentRequirements: payment.accepted }),
    redirect: 'error', signal: AbortSignal.timeout(20000),
  });
  const result = await response.json();
  console.log(JSON.stringify({
    httpStatus: response.status, isValid: result.isValid,
    invalidReason: result.invalidReason, invalidMessage: result.invalidMessage,
  }));
  process.exitCode = response.ok && result.isValid ? 0 : 1;
} else {
  await run();
}

async function run() {
  const buyerKey = process.env.LOOKER_PAYER_KEY_FILE || 'state/hedera-buyer.pem';
  const sellerKey = 'state/hedera-seller.pem';
  const maximum = '100000';

  async function resolveAccount(address) {
    const response = await fetch(`${mirror}/accounts/${address}`, { signal: AbortSignal.timeout(10000) });
    if (response.status === 404) throw new Error(`Fund this Testnet account using its public address first: ${address}`);
    if (!response.ok) throw new Error(`Mirror Node account lookup returned HTTP ${response.status}`);
    const data = await response.json();
    if (!/^\d+\.\d+\.\d+$/.test(data.account ?? '')) throw new Error('Missing Hedera account ID');
    return data;
  }

  const buyerAddress = accountFromPem(buyerKey).address;
  const recipient = process.env.LOOKER_RECIPIENT || accountFromPem(sellerKey).address;
  const [buyer, seller] = await Promise.all([resolveAccount(buyerAddress), resolveAccount(recipient)]);
  if (buyer.account === seller.account) throw new Error('The buyer and seller must be distinct accounts');
  if (command === 'accounts') {
    console.log(JSON.stringify({ buyer: buyer.account, buyerTinybars: buyer.balance?.balance, seller: seller.account }));
  } else if (command === 'pay' && gateway) {
    const endpoint = new URL('/call/transfer-summary', gateway);
    const body = JSON.stringify({
      account: '0.0.100', token: '0.0.300', start_second: 1700000000, end_second: 1700000005,
    });
    const send = (headers = {}) => fetch(endpoint, {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers },
      body, redirect: 'error', signal: AbortSignal.timeout(45000),
    });
    let saved;
    try {
      saved = JSON.parse(readFileSync(paymentFile, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (!saved) {
      if (buyer.balance?.balance < Number(maximum)) throw new Error('Buyer requires more Testnet HBAR');
      const quote = await send();
      const header = quote.headers.get('payment-required');
      if (quote.status !== 402 || !header) throw new Error(`Expected an x402 quote, got HTTP ${quote.status}`);
      const challenge = JSON.parse(Buffer.from(header, 'base64').toString());
      if (challenge.resource?.url !== endpoint.href) throw new Error('Quote does not name this gateway route');
      const payment = await signChallenge(challenge, {
        account: buyer.account, privateKey: privateKeyFromPem(buyerKey),
        expectedRecipient: seller.account, expectedAsset: '0.0.0', maximum,
      });
      saved = { endpoint: endpoint.href, body, buyer: buyer.account, seller: seller.account, payment };
      writeFileSync(paymentFile, JSON.stringify(saved), { mode: 0o600, flag: 'wx', flush: true });
    }
    if (saved.endpoint !== endpoint.href || saved.body !== body ||
        saved.buyer !== buyer.account || saved.seller !== seller.account) {
      throw new Error('Saved payment belongs to a different route, request, or account');
    }
    const { payment } = saved;
    if (payment.x402Version !== 2 || payment.accepted?.network !== 'hedera:testnet' ||
        payment.accepted.payTo !== seller.account || payment.accepted.asset !== '0.0.0' ||
        !/^\d+$/.test(payment.accepted.amount) || BigInt(payment.accepted.amount) <= 0n ||
        BigInt(payment.accepted.amount) > BigInt(maximum)) {
      throw new Error('Saved payment does not match the test payment policy');
    }
    const signature = Buffer.from(JSON.stringify(payment)).toString('base64');
    const response = await send({ 'payment-signature': signature });
    const settlementHeader = response.headers.get('payment-response');
    if (!response.ok || !settlementHeader) {
      const details = await response.json().catch(() => null);
      const reason = [details?.error, details?.reason, details?.message].filter(Boolean).join(' | ');
      throw new Error(`Paid delivery failed with HTTP ${response.status}${reason ? ': ' + reason : ''}`);
    }
    const settlement = JSON.parse(Buffer.from(settlementHeader, 'base64').toString());
    const transaction = /^(\d+\.\d+\.\d+)@(\d+)\.(\d+)$/.exec(settlement.transaction);
    if (!settlement.success || settlement.network !== 'hedera:testnet' || !transaction) {
      throw new Error('Invalid Hedera settlement receipt');
    }
    const id = transaction.slice(1).join('-');
    console.log(JSON.stringify({ transaction: id, hashscan: `https://hashscan.io/testnet/transaction/${id}` }));
    let confirmed = false;
    for (let attempt = 0; attempt < 12; attempt++) {
      const record = await fetch(`${mirror}/transactions/${id}`, { signal: AbortSignal.timeout(10000) });
      if (record.ok) {
        const { transactions } = await record.json();
        confirmed = transactions.some((tx) => tx.result === 'SUCCESS' &&
          tx.transfers.some((transfer) => transfer.account === seller.account && transfer.amount === Number(payment.accepted.amount)) &&
          tx.transfers.some((transfer) => transfer.account === buyer.account && transfer.amount === -Number(payment.accepted.amount)));
        if (confirmed) break;
      }
      await sleep(2500);
    }
    if (!confirmed) throw new Error('Mirror Node has not confirmed the expected transfer; do not make a new payment');
    console.log(JSON.stringify({ confirmed: true, result: await response.json() }));
  } else {
    throw new Error('Use accounts, verify [payment-state-file], or pay <gateway-origin> [payment-state-file]');
  }
}
