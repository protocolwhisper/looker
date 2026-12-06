import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createPrivateKey } from 'node:crypto';
import { privateKeyToAccount } from 'viem/accounts';

export function privateKeyFromPem(path) {
  const key = createPrivateKey(readFileSync(path)).export({ format: 'jwk' });
  if (key.crv !== 'secp256k1' || !key.d) throw new Error('Expected a secp256k1 PEM key');
  return '0x' + Buffer.from(key.d, 'base64url').toString('hex');
}

export function accountFromPem(path) {
  return privateKeyToAccount(privateKeyFromPem(path));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const paths = process.argv.slice(2);
  if (!paths.length) throw new Error('Provide one or more local secp256k1 PEM paths');
  for (const path of paths) console.log(path, accountFromPem(path).address);
}
