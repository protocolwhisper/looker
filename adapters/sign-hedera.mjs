import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';
import { ExactHederaScheme } from '@x402/hedera/exact/client';
import { createClientHederaSigner, PrivateKey } from '@x402/hedera';

import { privateKeyFromPem } from './test-identity.mjs';

export async function signChallenge(challenge, policy) {
  const { account, privateKey, expectedRecipient, expectedAsset, maximum } = policy;
  const accepted = challenge.accepts?.find(
    (option) => option.network === 'hedera:testnet' && option.scheme === 'exact',
  );
  if (
    challenge.x402Version !== 2 || !accepted || !account || !privateKey ||
    !expectedRecipient || !expectedAsset || !maximum ||
    accepted.payTo !== expectedRecipient || accepted.asset !== expectedAsset ||
    !/^\d+$/.test(accepted.amount) || !/^\d+$/.test(maximum) ||
    BigInt(accepted.amount) <= 0n || BigInt(accepted.amount) > BigInt(maximum)
  ) {
    throw new Error('Challenge exceeds the configured Hedera Testnet payment policy');
  }
  const signer = createClientHederaSigner(account, PrivateKey.fromStringECDSA(privateKey), {
    network: 'hedera:testnet',
  });
  const scheme = new ExactHederaScheme(signer);
  const signed = await scheme.createPaymentPayload(2, accepted);
  return { x402Version: 2, accepted, payload: signed.payload };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const keyPath = process.env.LOOKER_PAYER_KEY_FILE;
  const challenge = JSON.parse(readFileSync(0, 'utf8'));
  const payment = await signChallenge(challenge, {
    account: process.env.LOOKER_PAYER_ACCOUNT,
    privateKey: process.env.LOOKER_PAYER_PRIVATE_KEY || (keyPath && privateKeyFromPem(keyPath)),
    expectedRecipient: process.env.LOOKER_EXPECTED_RECIPIENT || process.env.LOOKER_RECIPIENT,
    expectedAsset: process.env.LOOKER_EXPECTED_ASSET || process.env.LOOKER_ASSET,
    maximum: process.env.LOOKER_MAX_AMOUNT || process.env.LOOKER_AMOUNT,
  });
  process.stdout.write(JSON.stringify(payment));
}
