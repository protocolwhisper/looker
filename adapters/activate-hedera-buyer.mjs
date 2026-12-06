import { Client, Hbar, PrivateKey, TopicCreateTransaction } from '@hiero-ledger/sdk';
import { setTimeout as sleep } from 'node:timers/promises';
import { accountFromPem, privateKeyFromPem } from './test-identity.mjs';

const keyFile = process.env.LOOKER_PAYER_KEY_FILE || 'state/hedera-faucet-buyer.pem';
const address = accountFromPem(keyFile).address;
const url = `https://testnet.mirrornode.hedera.com/api/v1/accounts/${address}`;
async function accountInfo() {
  const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`Hedera Testnet account lookup failed for ${address}: HTTP ${response.status}`);
  const info = await response.json();
  if (!/^\d+\.\d+\.\d+$/.test(info.account ?? '')) throw new Error('Missing Hedera account ID');
  return info;
}

const account = await accountInfo();
if (account.key?.key) {
  console.log(JSON.stringify({ account: account.account, publicKeyRegistered: true, submitted: false }));
} else {
  const key = PrivateKey.fromStringECDSA(privateKeyFromPem(keyFile));
  const client = Client.forTestnet().setOperator(account.account, key);
  try {
    // The hollow buyer must be the native transaction fee payer to register its key.
    const response = await new TopicCreateTransaction()
      .setAdminKey(key.publicKey)
      .setTopicMemo('Looker test buyer activation')
      .setMaxTransactionFee(new Hbar(1))
      .execute(client);
    const receipt = await response.getReceipt(client);
    console.log(JSON.stringify({
      account: account.account, activationTransaction: response.transactionId.toString(),
      status: receipt.status.toString(), topic: receipt.topicId?.toString(),
    }));
  } finally {
    client.close();
  }
  for (let attempt = 0; attempt < 15; attempt++) {
    if ((await accountInfo()).key?.key) {
      console.log(JSON.stringify({ account: account.account, publicKeyRegistered: true }));
      process.exit(0);
    }
    await sleep(2000);
  }
  throw new Error('Activation receipt succeeded; wait for Mirror Node indexing before trying x402');
}
