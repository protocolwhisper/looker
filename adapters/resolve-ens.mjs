import { createPublicClient, http } from 'viem';
import { mainnet } from 'viem/chains';
import { normalize } from 'viem/ens';

const [name, key = 'com.looker.openapi'] = process.argv.slice(2);
if (!name || !['com.looker.openapi', 'url'].includes(key)) {
  throw new Error('Usage: node adapters/resolve-ens.mjs <ENS name> [com.looker.openapi|url]');
}

const client = createPublicClient({
  chain: mainnet,
  transport: http(process.env.LOOKER_ENS_RPC, { timeout: 8000, retryCount: 1 }),
});
const record = await client.getEnsText({ name: normalize(name), key, strict: true });
if (!record) throw new Error(`No ${key} text record for ${name}`);

const url = new URL(record);
if (url.protocol !== 'https:' || url.username || url.password) {
  throw new Error('Expected an HTTPS URL without credentials');
}
console.log(url.href);
