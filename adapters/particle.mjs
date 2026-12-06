import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import official from '@bloxchain/contracts/official-deployed-addresses.json' with { type: 'json' };
import {
  BasicFactory, GuardController, RuntimeRBAC, MetaTransactionSigner, TxAction,
  EngineBlox, GUARD_CONTROLLER_FUNCTION_SELECTORS as guardSelectors,
  RUNTIME_RBAC_FUNCTION_SELECTORS as roleSelectors,
  GuardConfigActionType, RoleConfigActionType, GAS_ENVELOPE,
  encodeAddTargetToWhitelist, encodeAddFunctionToRole,
  guardConfigBatchExecutionParams, roleConfigBatchExecutionParams,
  createBitmapFromActions, getBitValue, resolveOfficialNetwork, assertNetworkIsOfficial,
  getOfficialBasicMint, basicFactorySendGasLimit, getOfficialAddress, assertOwnedAccount,
} from '@bloxchain/sdk';
import {
  createPublicClient, createWalletClient, encodeFunctionData, http, isAddress,
  keccak256, toFunctionSelector, toHex,
} from 'viem';
import { sepolia } from 'viem/chains';
import solc from 'solc';
import { accountFromPem } from './test-identity.mjs';

const [command, ...args] = process.argv.slice(2);
const rpc = process.env.LOOKER_SEPOLIA_RPC;
if (!rpc) throw new Error('Set LOOKER_SEPOLIA_RPC');
const publicClient = createPublicClient({ chain: sepolia, transport: http(rpc) });
if (await publicClient.getChainId() !== sepolia.id) throw new Error('Expected Sepolia RPC');
const network = resolveOfficialNetwork(official, sepolia.id);
assertNetworkIsOfficial(network);

const owner = accountFromPem('state/particle-owner.pem');
const broadcaster = accountFromPem('state/particle-broadcaster.pem');
const recovery = accountFromPem('state/particle-recovery.pem');
const ownerWallet = wallet(owner);
const broadcastWallet = wallet(broadcaster);
const selector = toFunctionSelector('approveRoute(bytes32)');
const handler = guardSelectors.REQUEST_AND_APPROVE_EXECUTION_SELECTOR;
const approvalAbi = [{
  type: 'function', name: 'approveRoute', stateMutability: 'nonpayable',
  inputs: [{ name: 'digest', type: 'bytes32' }], outputs: [],
}];

function wallet(account) {
  return createWalletClient({ account, chain: sepolia, transport: http(rpc) });
}

function address(value) {
  if (!value || !isAddress(value)) throw new Error('Expected an EVM address');
  return value;
}

function digest(value) {
  if (!/^0x[0-9a-f]{64}$/i.test(value ?? '')) throw new Error('Expected the output of looker route-digest');
  return value;
}

async function sign(account, handlerSelector, operation, target, executionSelector, executionParams, gasLimit) {
  const reader = new GuardController(publicClient, ownerWallet, account, sepolia);
  const params = await reader.createMetaTxParams(
    account, handlerSelector, TxAction.SIGN_META_REQUEST_AND_APPROVE, 3600n, 0n, owner.address,
  );
  const unsigned = await reader.generateUnsignedMetaTransactionForNew(
    owner.address, target, 0n, gasLimit, keccak256(toHex(operation)),
    executionSelector, executionParams, params,
  );
  return new MetaTransactionSigner(publicClient, ownerWallet, account, sepolia)
    .signMetaTransactionWithWallet(unsigned);
}

async function deploy() {
  const { factory: factoryAddress } = getOfficialBasicMint(network);
  const factory = new BasicFactory(
    publicClient, ownerWallet, factoryAddress, sepolia, basicFactorySendGasLimit(network),
  );
  const minted = await factory.cloneBlox({
    initialOwner: owner.address, broadcaster: broadcaster.address, recovery: recovery.address,
    timeLockPeriodSec: 86400n,
  }, { from: owner.address });
  const mintReceipt = await minted.wait();
  const account = factory.cloneAddressFromReceipt(mintReceipt);
  if (!account) throw new Error('Mint receipt did not contain a Bloxchain account');
  await assertOwnedAccount(publicClient, account, owner.address);
  console.log(JSON.stringify({ account, mintTransaction: mintReceipt.transactionHash }));

  const source = readFileSync(new URL('../contracts/RouteApproval.sol', import.meta.url), 'utf8');
  const compiled = JSON.parse(solc.compile(JSON.stringify({
    language: 'Solidity', sources: { 'RouteApproval.sol': { content: source } },
    settings: { evmVersion: 'cancun', outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } } },
  })));
  const errors = compiled.errors?.filter((item) => item.severity === 'error') ?? [];
  if (errors.length) throw new Error(errors.map((item) => item.formattedMessage).join('\n'));
  const artifact = compiled.contracts['RouteApproval.sol'].RouteApproval;
  const hash = await ownerWallet.deployContract({
    abi: artifact.abi, bytecode: '0x' + artifact.evm.bytecode.object, args: [account],
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success' || !receipt.contractAddress) throw new Error('Registry deployment failed');
  console.log(JSON.stringify({ registry: receipt.contractAddress, registryTransaction: hash }));
}

async function configure(account, registry) {
  const guard = new GuardController(publicClient, broadcastWallet, account, sepolia);
  const guardDefs = getOfficialAddress(network, 'GuardControllerDefinitions');
  const guardData = await guardConfigBatchExecutionParams(publicClient, guardDefs, [{
    actionType: GuardConfigActionType.ADD_TARGET_TO_WHITELIST,
    data: encodeAddTargetToWhitelist(publicClient, guardDefs, selector, registry),
  }]);
  const guardSigned = await sign(account, guardSelectors.GUARD_CONFIG_BATCH_META_SELECTOR,
    'CONTROLLER_CONFIG_BATCH', account, guardSelectors.GUARD_CONFIG_BATCH_EXECUTE_SELECTOR,
    guardData, GAS_ENVELOPE.guardConfigBatch);
  const guardResult = await guard.guardConfigBatchRequestAndApprove(guardSigned, {
    from: broadcaster.address, gas: GAS_ENVELOPE.guardConfigBatch,
  });
  const guardReceipt = await guard.waitForTransactionAndAssertInner(guardResult);

  const roleDefs = getOfficialAddress(network, 'RuntimeRBACDefinitions');
  const grant = (role, action) => ({
    actionType: RoleConfigActionType.ADD_FUNCTION_TO_ROLE,
    data: encodeAddFunctionToRole(publicClient, roleDefs, role, {
      functionSelector: selector,
      grantedActionsBitmap: getBitValue(createBitmapFromActions([action])),
      handlerForSelectors: [handler],
    }),
  });
  const roleData = await roleConfigBatchExecutionParams(publicClient, roleDefs, [
    grant(EngineBlox.OWNER_ROLE, TxAction.SIGN_META_REQUEST_AND_APPROVE),
    grant(EngineBlox.BROADCASTER_ROLE, TxAction.EXECUTE_META_REQUEST_AND_APPROVE),
  ]);
  const roleSigned = await sign(account, roleSelectors.ROLE_CONFIG_BATCH_META_SELECTOR,
    'ROLE_CONFIG_BATCH', account, roleSelectors.ROLE_CONFIG_BATCH_EXECUTE_SELECTOR,
    roleData, GAS_ENVELOPE.roleConfigBatch);
  const roles = new RuntimeRBAC(publicClient, broadcastWallet, account, sepolia);
  const roleResult = await roles.roleConfigBatchRequestAndApprove(roleSigned, {
    from: broadcaster.address, gas: GAS_ENVELOPE.roleConfigBatch,
  });
  const roleReceipt = await roles.waitForTransactionAndAssertInner(roleResult);
  console.log(JSON.stringify({
    allowlistTransaction: guardReceipt.transactionHash, rolesTransaction: roleReceipt.transactionHash,
  }));
}

function signApproval(account, registry, routeDigest) {
  const data = encodeFunctionData({ abi: approvalAbi, functionName: 'approveRoute', args: [routeDigest] });
  return sign(account, handler, 'CONTROLLER_OPERATION', registry, selector,
    '0x' + data.slice(10), 300000n);
}

async function approve(account, registry, routeDigest) {
  const signed = await signApproval(account, registry, routeDigest);
  const guard = new GuardController(publicClient, broadcastWallet, account, sepolia);
  const result = await guard.requestAndApproveExecution(signed, { from: broadcaster.address });
  const receipt = await guard.waitForTransactionAndAssertInner(result);
  if (!guard.readInnerOutcomes(receipt).some((outcome) => outcome.statusName === 'COMPLETED')) {
    throw new Error('Governed approval did not complete');
  }
  const stored = await publicClient.getStorageAt({ address: registry, slot: '0x0' });
  if (stored?.toLowerCase() !== routeDigest.toLowerCase()) throw new Error('Registry digest did not change');
  console.log(JSON.stringify({ approvalTransaction: receipt.transactionHash, digest: routeDigest }));
}

async function reject(registry, changedDigest) {
  const before = await publicClient.getStorageAt({ address: registry, slot: '0x0' });
  if (!before || before.toLowerCase() === changedDigest.toLowerCase()) {
    throw new Error('Choose a modified route digest different from the active digest');
  }
  const data = encodeFunctionData({ abi: approvalAbi, functionName: 'approveRoute', args: [changedDigest] });
  // Broadcasting is allowed via the governed account, while a direct write must revert.
  const hash = await broadcastWallet.sendTransaction({ to: registry, data, gas: 100000n });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  const after = await publicClient.getStorageAt({ address: registry, slot: '0x0' });
  if (receipt.status !== 'reverted' || after !== before) throw new Error('Unauthorized update was not rejected');
  console.log(JSON.stringify({ rejectedTransaction: hash, retainedDigest: after }));
}

async function rejectGoverned(account, registry, changedDigest) {
  const before = await publicClient.getStorageAt({ address: registry, slot: '0x0' });
  if (!before || /^0x0{64}$/.test(before) || before.toLowerCase() === changedDigest.toLowerCase()) {
    throw new Error('Approve a baseline route and choose a different, non-default digest');
  }
  const signed = await signApproval(account, registry, changedDigest);
  const require = createRequire(import.meta.url);
  const catalogPath = require.resolve('@bloxchain/contracts/official-deployed-addresses.json');
  const accountArtifact = JSON.parse(readFileSync(join(dirname(catalogPath),
    official.catalog.contracts.BasicAccount.artifact), 'utf8'));
  const entry = accountArtifact.abi.find((item) =>
    item.type === 'function' && toFunctionSelector(item).toLowerCase() === handler.toLowerCase());
  if (!entry || entry.inputs.length !== 1) throw new Error('Unexpected governed execution ABI');
  const data = encodeFunctionData({ abi: [entry], functionName: entry.name, args: [signed] });

  // Simulate the exact calldata as the broadcaster first to isolate the sender permission.
  await publicClient.call({ account: broadcaster.address, to: account, data });
  const hash = await wallet(recovery).sendTransaction({ to: account, data, gas: 1000000n });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  const after = await publicClient.getStorageAt({ address: registry, slot: '0x0' });
  if (receipt.status !== 'reverted' || after !== before) {
    throw new Error('Particle governed account did not reject the unauthorized execution');
  }
  console.log(JSON.stringify({ rejectedGovernedTransaction: hash, retainedDigest: after }));
}

switch (command) {
  case 'deploy': await deploy(); break;
  case 'configure': await configure(address(args[0]), address(args[1])); break;
  case 'approve': await approve(address(args[0]), address(args[1]), digest(args[2])); break;
  case 'reject': await reject(address(args[0]), digest(args[1])); break;
  case 'reject-governed': await rejectGoverned(address(args[0]), address(args[1]), digest(args[2])); break;
  default: throw new Error('Use deploy, configure <account> <registry>, approve <account> <registry> <digest>, reject <registry> <changed-digest>, or reject-governed <account> <registry> <changed-digest>');
}
