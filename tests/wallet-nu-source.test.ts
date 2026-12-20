import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BRAVE_DEPS_KEY } from '../config/upstream.ts';
import { Http } from '../src/lib/http.ts';
import {
  collectWalletNu, isValidWalletNuFacts, parseWalletConsensus, recipientPrefix,
  type WalletNuData, type WalletNuTarget,
} from '../src/ingest/sources/wallet-nu.ts';

const now = '2026-12-01T08:00:00.000Z';
const later = '2026-12-02T03:00:00.000Z';
const tag = 'v1.100.1';
const second = 'v1.100.2';
const forkPin = { repo: 'brave/librustzcash', sha: 'f'.repeat(40) };
const target = { tag, forkPin };
const consensus = `impl Parameters for TestNetwork {
  NetworkUpgrade::Nu7 => Some(BlockHeight(4_465_026)),
}
impl Parameters for MainNetwork {
  NetworkUpgrade::Nu6_3 => Some(BlockHeight(3_428_143)),
  #[cfg(zcash_unstable = "nu7")]
  NetworkUpgrade::Nu7 => None,
}
impl TryFrom<u32> for BranchId {
  0x37a5_165b => Ok(BranchId::Nu6_3),
  // 0x7719_0ad9 => Ok(BranchId::Nu7),
  #[cfg(zcash_unstable = "nu7")]
  0xffff_ffff => Ok(BranchId::Nu7),
}
impl From<BranchId> for u32 {
  BranchId::Nu6_3 => 0x37a5_165b,
  #[cfg(zcash_unstable = "nu7")]
  BranchId::Nu7 => 0xffff_ffff,
}`;

test('mainnet rows distinguish an unstable placeholder from a concrete branch ID and height', () => {
  const rows = parseWalletConsensus(consensus, 'pin');
  assert.deepEqual(rows, [
    { name: 'NU6.3', mainnetHeight: 3428143, branchId: '0x37a5165b', unstable: false, placeholder: false,
      heightUrl: 'pin#L5', branchUrl: 'pin#L10' },
    { name: 'NU7', mainnetHeight: null, branchId: '0xffffffff', unstable: true, placeholder: true,
      heightUrl: 'pin#L7', branchUrl: 'pin#L13' },
  ]);
  const next = consensus.replaceAll('Nu7', 'Nu11').replaceAll('0xffff_ffff', '0x01020304')
    .replaceAll('#[cfg(zcash_unstable = "nu7")]', '').replace('None', 'Some(BlockHeight(5_000_001))');
  assert.deepEqual(parseWalletConsensus(next, 'new')?.at(-1), {
    name: 'NU11', mainnetHeight: 5000001, branchId: '0x01020304', unstable: false, placeholder: false,
    heightUrl: 'new#L7', branchUrl: 'new#L13',
  });
  for (const bad of [
    consensus.replace('MainNetwork', 'OtherNetwork'), consensus.replace('0xffff_ffff', '0x7719_0ad9'),
    consensus.replace('None', 'future_height()'), consensus.replace('::Nu6_3)', '::Nu7)'),
    consensus.replace('zcash_unstable', 'unknown'), consensus + consensus,
    consensus.replace('None,', 'None,\n  NetworkUpgrade::Nu8 => None,'),
  ]) assert.equal(parseWalletConsensus(bad, 'pin'), null);
});

const constants = 'constexpr char kMainnetHRP[] = "u";\nconstexpr char kTestnetHRP[] = "utest";\n';
const gate = constants + `bool IsUnifiedAddress(const std::string& address) {
  return address.starts_with(base::StrCat({kTestnetHRP, "1"})) ||
         address.starts_with(base::StrCat({kMainnetHRP, "1"}));
}`;
const modern = constants + `bool IsUnifiedAddress(std::string_view address) {
  return base::StartsWith(address, "u1", base::CompareCase::INSENSITIVE_ASCII) ||
         base::StartsWith(address, "utest1", base::CompareCase::INSENSITIVE_ASCII);
}
void ParseZCashUnifiedAddress(std::string_view unified_address, bool is_testnet) {
  const std::string& hrp = bech_result->hrp;
  if (hrp != kMainnetHRP && hrp != kTestnetHRP) { return malformed; }
}`;

test('recipient prefix evidence requires a closed gate, with literal or resolved constants', () => {
  assert.deepEqual(recipientPrefix(gate, 'old'), { state: 'legacy-only', url: 'old#L3' });
  assert.deepEqual(recipientPrefix(modern, 'new'), { state: 'legacy-only', url: 'new#L8' });
  const extended = gate.replace('return ', 'return address.starts_with("tu1") || ');
  assert.equal(recipientPrefix(extended, 'new')?.state, 'recognizes-tu');
  for (const bad of [
    gate + gate, constants + gate, gate.replace('"u"', '"other"'), gate.replace('return ', 'return unknown() || '),
    modern.replace('kTestnetHRP)', 'kTestnetHRP && hrp != "tu")'), '/* ' + gate + ' */', '#if 0\n' + gate + '\n#endif',
  ]) assert.equal(recipientPrefix(bad, 'unknown'), undefined);
});

const serviceFile = 'zcash_wallet_service.cc';
const serializerFile = 'zcash_serializer.cc';
const proto = 'zcash_grpc_data.proto';
const taskFile = (v: number) => 'zcash_complete_transaction_task_v' + v + '.cc';
const task = (v: number) => `void Task::WorkOnTask() { GetLightdInfo(); }
void Task::GetLightdInfo() { context_.zcash_rpc->GetLightdInfo(chain, base::BindOnce(&Task::OnGetLightdInfo, ptr)); }
void Task::OnGetLightdInfo() {
  if (!base::HexStringToUInt(result.value()->consensusBranchId, &consensus_branch_id)) { return; }
  transaction_.set_consensus_brach_id(consensus_branch_id);
}`.replaceAll('Task::', 'ZCashCompleteTransactionTaskV' + v + '::');

function files(versions = [5, 6]): Record<string, string> {
  const dispatch = versions.map(v => 'if (zcash_transaction.is_v' + v + '()) { auto task = std::make_unique<ZCashCompleteTransactionTaskV' + v +
    '>(); task->Start(base::BindOnce(&ZCashWalletService::OnCompleteTransactionTaskV' + v + 'Done, ptr)); }');
  const callbacks = versions.map(v => 'void ZCashWalletService::OnCompleteTransactionTaskV' + v + 'Done() { OnCompleteTransactionTaskDoneImpl(result); }');
  const serialize = versions.map(v => 'if (zcash_transaction.is_v' + v + '()) return ZCashV' + v + 'Serializer::SerializeRawTransaction(zcash_transaction);');
  return {
    DEPS: 'deps = {\n  "' + BRAVE_DEPS_KEY + '": "https://github.com/brave/librustzcash.git@' + forkPin.sha + '",\n}',
    'consensus.rs': consensus,
    [serviceFile]: 'void ZCashWalletService::SignAndPostTransaction() {' + dispatch.join('\n') + '}\n' + callbacks.join('\n') + `
void ZCashWalletService::OnCompleteTransactionTaskDoneImpl() {
  auto tx = ZCashSerializer::SerializeRawTransaction(result.value());
  zcash_rpc_->SendTransaction(chain, std::move(tx), callback);
}`,
    [serializerFile]: 'void ZCashSerializer::SerializeRawTransaction() {' + serialize.join('\n') + '}',
    [proto]: 'message LightdInfo { string consensusBranchId = 6; /* bool pqTest = 9; */ }',
    'zcash_utils.cc': gate,
    ...Object.fromEntries(versions.map(v => [taskFile(v), task(v)])),
  };
}

async function collect(
  response: Record<string, string | number>, targets: WalletNuTarget[] = [target], previous?: WalletNuData,
  budget = 100, retries = 0,
) {
  const urls: string[] = [];
  const http = new Http({ maxRetries: retries, sleep: async () => {}, fetch: async url => {
    urls.push(url);
    const body = response[url.split('/').at(-1)!] ?? 404;
    return typeof body === 'number' ? new Response('unavailable', { status: body }) : new Response(body);
  } });
  http.setBudget('wallet-builds', budget);
  const result = await collectWalletNu({ http, now: previous ? later : now }, targets, previous);
  assert.equal(http.remaining('wallet-builds'), budget - urls.length);
  return { ...result, urls, facts: result.data.byTag[tag] };
}

test('exact tag dispatch and RPC evidence, same-pin reuse, warm hits and per-pin verification dates', async () => {
  const a = await collect(files(), [{ tag, forkPin: null }]);
  assert.deepEqual(a.limitations, []);
  assert.equal(a.urls.length, 8);
  assert.deepEqual(a.facts.forkPin, forkPin);
  assert.ok(a.facts.depsUrl.endsWith('/' + tag + '/DEPS#L2'));
  assert.deepEqual(a.facts.send?.versions, [5, 6]);
  assert.deepEqual(a.facts.send?.runtimeBranch, [5, 6]);
  assert.deepEqual(a.facts.send?.pqFields, []);
  assert.ok(a.facts.send?.taskUrls[6].includes('/' + taskFile(6) + '#L4'));
  assert.ok(a.facts.consensus?.url.includes('/' + forkPin.sha + '/'));
  assert.ok(!JSON.stringify(a.data).includes('GetLightdInfo'));
  const next = files([5, 6, 7]);
  next[proto] = next[proto].replace('6;', '6; bool pqEnabled = 8;');
  const b = await collect(next, [target, { tag: second, forkPin }], a.data);
  assert.equal(b.urls.length, 7);
  assert.ok(b.urls.every(url => url.includes('/' + second + '/')));
  assert.deepEqual(b.data.byTag[second].send?.versions, [5, 6, 7]);
  assert.deepEqual(b.data.byTag[second].send?.runtimeBranch, [5, 6, 7]);
  assert.deepEqual(b.data.byTag[second].send?.pqFields, ['pqEnabled']);
  assert.equal(b.data.byTag[second].consensus?.checkedAt, now);
  assert.equal(b.data.byTag[second].checkedAt, later);
  assert.equal(b.facts.checkedAt, now);
  assert.equal((await collect({}, [target, { tag: second, forkPin: null, historical: true }], b.data)).urls.length, 0);
});

test('a serializer, comments, a guard, a detached callback or the RPC name alone cannot prove the send path', async () => {
  const f = files();
  for (const bad of [
    { [serviceFile]: f[serviceFile].replace('SendTransaction(', 'SimulateTransaction(') },
    { [serviceFile]: '#if 0\n' + f[serviceFile] + '\n#endif' },
    { [serviceFile]: f[serviceFile].replace('&ZCashWalletService::OnCompleteTransactionTaskV5Done', '&stub') },
    { [serviceFile]: f[serviceFile].replace('is_v5()', 'is_v6()') },
    { [serializerFile]: f[serializerFile].replace('ZCashV5Serializer', 'ZCashV6Serializer') },
    { [serializerFile]: f[serializerFile].replace('is_v5()', 'is_v6()').replace('is_v6()', 'is_v7()') },
    { [serializerFile]: '/* ' + f[serializerFile] + ' */' },
    files([5, 8]),
  ]) {
    const r = await collect({ ...f, ...bad });
    assert.equal(r.partial, true);
    assert.equal(r.facts.send, null);
    assert.ok(r.facts.consensus);
  }
  for (const bad of [
    task(6).replace('consensusBranchId', 'unused'), task(6).replace('OnGetLightdInfo,', 'OnOther,'),
    task(6).replace('set_consensus_brach_id(consensus_branch_id)', 'set_consensus_brach_id(0)'),
    task(6).replace('if (!base::', 'return; if (!base::'),
    '#if 0\n' + task(6) + '\n#endif', task(6) + '\ntransaction_.set_consensus_brach_id(0);',
  ]) {
    const r = await collect({ ...f, [taskFile(6)]: bad });
    assert.equal(r.partial, true);
    assert.deepEqual(r.facts.send?.runtimeBranch, [5]);
    assert.equal(r.facts.send?.taskUrls[6], undefined);
  }
});

test('archived confirmed gaps are informative, transient failures retry, and recovered data stays tag-bound', async () => {
  const f = files();
  const archive = { ...target, historical: true };
  const gap = await collect({ ...f, [taskFile(6)]: 404 }, [archive]);
  assert.equal(gap.partial, false);
  assert.ok(gap.facts.gaps[0].includes('404'));
  assert.deepEqual(gap.facts.send?.runtimeBranch, [5]);
  assert.ok(isValidWalletNuFacts(gap.facts, archive));
  assert.ok(!isValidWalletNuFacts(gap.facts, target));
  const outage = await collect({ ...f, [taskFile(6)]: 502 }, [archive]);
  assert.equal(outage.partial, true);
  assert.equal(isValidWalletNuFacts(outage.facts, archive), false);
  assert.equal(isValidWalletNuFacts(outage.facts, archive, true), true);
  const again = await collect({ ...f, [serviceFile]: 503 }, [target], outage.data);
  assert.equal(again.partial, true);
  assert.deepEqual(again.facts.send, outage.facts.send);
  assert.equal(again.facts.checkedAt, now);
  const recovered = await collect(f, [target], again.data);
  assert.equal(recovered.partial, false);
  assert.equal(recovered.facts.checkedAt, later);
  assert.equal(recovered.facts.consensus?.checkedAt, now);
  assert.deepEqual(recovered.facts.send?.runtimeBranch, [5, 6]);
  const badSchema = await collect({ ...f, [proto]: 'message LightdInfo { bool pqSupport = 6; }' });
  assert.equal(badSchema.partial, true);
  assert.equal(badSchema.facts.send?.pqFields, null);
  assert.equal(badSchema.facts.send?.protoUrl, null);
  assert.equal((await collect({ ...f, [serviceFile]: '<html>blocked</html>' }, [archive])).partial, true);
});

test('foreign references, stale parsers and changed pins cannot lend their evidence to a build', async () => {
  const f = files();
  const a = await collect(f);
  const different = { repo: 'zcash/librustzcash', sha: 'a'.repeat(40) };
  const changed = await collect({ ...f, 'consensus.rs': 404 }, [{ tag, forkPin: different }], a.data);
  assert.ok(changed.urls.some(u => u.includes('/zcash/librustzcash/' + different.sha + '/')));
  assert.equal(changed.facts.consensus, null);
  assert.ok(changed.partial);
  for (const malformed of [
    { ...a.facts, version: 0 }, { ...a.facts, tag: second },
    { ...a.facts, send: { ...a.facts.send!, taskUrls: { 5: 'https://invalid/', 6: 'https://invalid/' } } },
    { ...a.facts, consensus: { ...a.facts.consensus!, url: 'https://invalid/' } },
  ]) {
    const r = await collect({}, [target], { byTag: { [tag]: malformed } });
    assert.ok(r.partial && r.urls.length);
    assert.equal(r.facts.consensus, null);
    assert.equal(r.facts.send, null);
  }
  const invalid = await collect(f, [{ tag: '../master', forkPin }, { tag, forkPin: { ...forkPin, repo: 'other/repo' } }]);
  assert.ok(invalid.partial);
  assert.ok(invalid.urls.every(u => u.startsWith('https://raw.githubusercontent.com/brave/brave-core/' + tag + '/')));
  const duplicate = await collect({ ...f, DEPS: f.DEPS + '\n' + f.DEPS }, [{ tag, forkPin: null }]);
  assert.equal(duplicate.facts.forkPin, null);
  assert.ok(duplicate.partial);
});

test('retries share a nine-request ceiling per tag and honor tighter caller limits', async () => {
  const failing = { ...files(), [serviceFile]: 500 };
  const bound = await collect(failing, [target], undefined, 100, 20);
  assert.equal(bound.urls.length, 9);
  assert.ok(bound.partial);
  const lower = await collect(failing, [target], undefined, 3, 20);
  assert.equal(lower.urls.length, 3);
  assert.ok(lower.partial);
  const cold = await collect(files(), [target, { tag: second, forkPin }]);
  assert.equal(cold.urls.filter(u => u.endsWith('consensus.rs')).length, 1);
  assert.ok(!cold.partial);
});

test('early v5 sends require the literal branch ID serialized in the header and an actual post', async () => {
  const old = {
    ...files(), DEPS: 'deps = {}', [proto]: 'message BlockID { uint64 height = 1; }',
    [serviceFile]: `void ZCashWalletService::SignAndPostTransaction() {
      zcash_rpc_->GetLatestBlock(chain_id, &ZCashWalletService::OnResolveLastBlockHeightForSendTransaction, callback);
    }
    void ZCashWalletService::OnResolveLastBlockHeightForSendTransaction() {
      auto tx = ZCashSerializer::SerializeRawTransaction(zcash_transaction);
      std::string as_string(reinterpret_cast<char*>(tx.data()), tx.size());
      zcash_rpc_->SendTransaction(chain_id, as_string, callback);
    }`,
    [serializerFile]: `constexpr uint32_t kConsensusBranchId = 0xC2D6D0B4;
      constexpr uint32_t kV5TxVersion = 5 | 1 << 31;
      void PushHeader() {
        stream.Push32AsLE(kV5TxVersion);
        stream.Push32AsLE(kV5VersionGroupId);
        stream.Push32AsLE(kConsensusBranchId);
      }
      void ZCashSerializer::SerializeRawTransaction() { PushHeader(zcash_transaction, stream); }`,
  };
  const archive = [{ tag, forkPin: null, historical: true }];
  const r = await collect(old, archive);
  assert.equal(r.partial, false);
  assert.equal(r.facts.consensus, null);
  assert.equal(r.facts.send?.fixedBranch?.branchId, '0xc2d6d0b4');
  assert.equal(r.facts.send?.fixedBranch?.version, 5);
  assert.deepEqual(r.facts.send?.runtimeBranch, []);
  assert.ok(r.urls.every(u => !u.includes('complete_transaction_task')));
  const detached = { ...old, [serializerFile]: old[serializerFile].replace('Push32AsLE(kConsensusBranchId)', 'Push32AsLE(other)') };
  assert.equal((await collect(detached, archive)).facts.send, null);
  const bytes = old[serviceFile].replace(/\s*std::string as_string[^;]+;/, '').replace('chain_id, as_string,', 'chain_id, tx,');
  assert.equal((await collect({ ...old, [serviceFile]: bytes }, archive)).facts.send?.fixedBranch?.branchId, '0xc2d6d0b4');
});

test('historical completion manager is distinct from versioned tasks and fixed-header code', async () => {
  const manager = 'zcash_transaction_complete_manager.cc';
  const old = {
    ...files(),
    [serviceFile]: `void Init() { complete_manager_ = std::make_unique<ZCashTransactionCompleteManager>(this); }
      void ZCashWalletService::SignAndPostTransaction() {
        complete_manager_->CompleteTransaction(chain_id, &ZCashWalletService::CompleteTransactionDone, ptr);
      }
      void ZCashWalletService::CompleteTransactionDone() {
        auto tx = ZCashSerializer::SerializeRawTransaction(result.value());
        zcash_rpc_->SendTransaction(chain_id, tx, callback);
      }`,
    [serializerFile]: `constexpr uint32_t kV5TxVersion = 5 | 1 << 31;
      void PushHeader() { stream.Push32AsLE(kV5TxVersion); }
      void ZCashSerializer::SerializeRawTransaction() { PushHeader(zcash_transaction, stream); }`,
    [manager]: `void ZCashTransactionCompleteManager::CompleteTransaction() {
        zcash_wallet_service_->zcash_rpc()->GetLightdInfo(chain, &ZCashTransactionCompleteManager::OnGetLightdInfo, params);
      }
      void ZCashTransactionCompleteManager::OnGetLightdInfo() {
        if (!base::HexStringToUInt(result.value()->consensusBranchId, &consensus_branch_id)) { return; }
        params.transaction.set_consensus_brach_id(consensus_branch_id);
      }`,
  };
  const r = await collect(old);
  assert.deepEqual(r.limitations, []);
  assert.deepEqual(r.facts.send?.runtimeBranch, [5]);
  assert.ok(r.facts.send?.taskUrls[5].includes(manager + '#L'));
  assert.ok(isValidWalletNuFacts(r.facts, target));
  const wrongTarget = { ...old, [manager]: old[manager].replace('params.transaction.', 'transaction_.') };
  assert.deepEqual((await collect(wrongTarget)).facts.send?.runtimeBranch, []);
});

test('a return before the task or a detached task cannot establish v6 dispatch', async () => {
  const f = files();
  for (const edited of [
    f[serviceFile].replace('is_v6()) {', 'is_v6()) { return;'),
    f[serviceFile].replace('task->Start', 'task->Skip'),
  ]) {
    const r = await collect({...f, [serviceFile]: edited});
    assert.equal(r.facts.send, null);
    assert.equal(r.partial, true);
  }
  const gate = await collect({...f,'zcash_utils.cc':'bool UnknownGate() { return true; }'});
  assert.ok(gate.facts.gaps.some(g => g.includes('address prefix')));
  assert.ok(gate.partial);
});

test('component retries preserve independent DEPS, old task, and newly read schema dates', async () => {
  const initial = await collect({...files(),[proto]:503}, [{tag,forkPin:null}]);
  const retry = await collect({...files(),[taskFile(5)]:503}, [{tag,forkPin:null}], initial.data);
  assert.equal(retry.facts.depsCheckedAt, now);
  assert.equal(retry.facts.send?.taskReadAt?.[5],now);
  assert.equal(retry.facts.send?.taskReadAt?.[6],later);
  assert.equal(retry.facts.send?.protoReadAt,later);
  assert.equal(retry.facts.checkedAt,later);
});
