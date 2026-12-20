// Keep the DEPS pin, dispatch in Brave's send path, and the LightdInfo schema
// independent. None establishes linkage, the server response or a live transfer.
import { BRAVE_DEPS_KEY, BRAVE_PROTO_FILE } from '../../../config/upstream.ts';
import { BudgetExceededError, HttpError, RateLimitError } from '../../lib/http.ts';
import type { Ctx } from '../framework.ts';
import { cppLexicalViews } from '../parsers.ts';
import { parseForkPin } from './deps.ts';
import { capabilityFields } from './network.ts';

export const WALLET_NU_VERSION = 1;
type Pin = { repo: string; sha: string };
export interface WalletNuTarget {
  tag: string;
  forkPin: Pin | null;
  historical?: boolean;
}
export interface WalletUpgrade {
  name: string;
  branchId: string;
  mainnetHeight: number | null;
  unstable: boolean;
  placeholder: boolean;
  branchUrl: string;
  heightUrl: string;
}
export interface WalletConsensus {
  url: string;
  checkedAt: string;
  upgrades: WalletUpgrade[];
}
export interface WalletSend {
  url: string;
  serializerUrl: string | null;
  /** Transaction format dispatch, independent of network upgrade numbers. */
  versions: number[];
  /** Subset with an observed assignment from the LightdInfo RPC response. */
  runtimeBranch: number[];
  taskUrls: Record<string, string>;
  fixedBranch?: { version: number; branchId: string; url: string };
  /** null means unreadable. [] is a recognized schema with no PQ-prefixed flags. */
  pqFields: string[] | null;
  protoUrl: string | null;
  pqRecipient?: { url: string; state: 'legacy-only' | 'recognizes-tu' };
}
export interface WalletNuFacts {
  tag: string;
  version: number;
  checkedAt: string | null;
  forkPin: Pin | null;
  depsUrl: string;
  consensus: WalletConsensus | null;
  send: WalletSend | null;
  gaps: string[];
  partial: boolean;
}
export interface WalletNuData { byTag: Record<string, WalletNuFacts> }

const BRAVE = 'brave/brave-core';
const ZCASH = 'components/brave_wallet/browser/zcash/';
const SERVICE = ZCASH + 'zcash_wallet_service.cc';
const SERIALIZER = ZCASH + 'zcash_serializer.cc';
const MANAGER = ZCASH + 'zcash_transaction_complete_manager.cc';
const CONSENSUS = 'components/zcash_protocol/src/consensus.rs';
const UTILS = 'components/brave_wallet/common/zcash_utils.cc';
const taskFile = (suffix: string) => ZCASH + 'zcash_complete_transaction_task' + suffix + '.cc';
const blob = (repo: string, ref: string, file: string) => 'https://github.com/' + repo + '/blob/' + ref + '/' + file;
const line = (source: string, offset: number) => '#L' + source.slice(0, offset).split('\n').length;
const validTag = (tag: string) => typeof tag === 'string' && /^v\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(tag);
const validPin = (pin: Pin | null): pin is Pin =>
  !!pin && (pin.repo === 'brave/librustzcash' || pin.repo === 'zcash/librustzcash')
    && typeof pin.sha === 'string' && /^[a-f0-9]{40}$/.test(pin.sha);

/** Bound a unique implementation or function in a comment- and literal-free view. */
function block(source: string, header: RegExp) {
  const match = header.exec(source);
  if (!match) return null;
  const start = match.index + match[0].length;
  if (header.test(source.slice(start))) return null;
  let depth = 1;
  for (let i = start; i < source.length; i++) {
    if (source[i] === '{') depth++;
    if (source[i] === '}' && --depth === 0) return { start, text: source.slice(start, i) };
  }
  return null;
}

/** Require matching numeric-to-name and name-to-numeric maps, plus an explicit
 * mainnet height or None. Never mix testnet heights or infer a final ID. */
export function parseWalletConsensus(source: string, url: string): WalletUpgrade[] | null {
  const { syntax } = cppLexicalViews(source);
  const main = block(syntax, /\bimpl\s+Parameters\s+for\s+MainNetwork\s*\{/);
  const from = block(syntax, /\bimpl\s+TryFrom<u32>\s+for\s+BranchId\s*\{/);
  const to = block(syntax, /\bimpl\s+From<BranchId>\s+for\s+u32\s*\{/);
  if (!main || !from || !to) return null;
  const heights = [...main.text.matchAll(/^\s*NetworkUpgrade::(Nu\d+(?:_\d+)?)\s*=>\s*(?:None|Some\(BlockHeight\(([\d_]+)\)\)),\s*$/gm)];
  const inputs = [...from.text.matchAll(/^\s*(0x[\da-fA-F_]+)\s*=>\s*Ok\(BranchId::(Nu\d+(?:_\d+)?)\),\s*$/gm)];
  const outputs = [...to.text.matchAll(/^\s*BranchId::(Nu\d+(?:_\d+)?)\s*=>\s*(0x[\da-fA-F_]+),\s*$/gm)];
  if (!heights.length || heights.length !== inputs.length || heights.length !== outputs.length) return null;
  for (const body of [main, from, to]) {
    if ((body.text.match(/::Nu\d/g) ?? []).length !== heights.length) return null;
    if (/^\s*#(?!\[cfg\(zcash_unstable\s*=\s*\)\])/m.test(body.text)) return null;
  }
  const unstable = (text: string, index: number) => /#\[cfg\(zcash_unstable\s*=\s*\)\]\s*$/.test(text.slice(0, index));
  const rows: WalletUpgrade[] = [];
  for (const height of heights) {
    const name = height[1].toUpperCase().replace('_', '.');
    const input = inputs.find(m => m[2] === height[1]);
    const output = outputs.find(m => m[1] === height[1]);
    if (!input || !output || rows.some(row => row.name === name)) return null;
    const branchId = input[1].replaceAll('_', '').toLowerCase();
    const mainnetHeight = height[2] ? Number(height[2].replaceAll('_', '')) : null;
    const guarded = unstable(main.text, height.index);
    if (!/^0x[\da-f]{8}$/.test(branchId) || branchId !== output[2].replaceAll('_', '').toLowerCase()
        || (mainnetHeight !== null && (!Number.isSafeInteger(mainnetHeight) || mainnetHeight < 1 || mainnetHeight > 0xffffffff))
        || guarded !== unstable(from.text, input.index) || guarded !== unstable(to.text, output.index)) return null;
    const placeholder = branchId === '0xffffffff' || branchId === '0x00000000';
    if (!placeholder && rows.some(row => row.branchId === branchId)) return null;
    rows.push({ name, branchId, mainnetHeight, unstable: guarded, placeholder,
      branchUrl: url + line(syntax, from.start + input.index + input[0].indexOf(input[1])),
      heightUrl: url + line(syntax, main.start + height.index + height[0].indexOf('NetworkUpgrade')) });
  }
  return rows;
}

function method(syntax: string, name: string) {
  return block(syntax, new RegExp('\\b' + name + '\\s*\\([^;{}]*\\)\\s*\\{'));
}
const conditional = (syntax: string) => /^\s*#\s*(?:if\w*|el\w*|endif|define)\b/m.test(syntax);

/** Older versions guarded separate Orchard code. Ignore those entire spans,
 * preserving line numbers. Other conditional layouts need review. */
function commonCode(source: string) {
  return cppLexicalViews(source).syntax.replace(
    /^#if BUILDFLAG\(ENABLE_ORCHARD\)\s*$[\s\S]*?^#endif[ \t]*$/gm,
    text => text.replace(/[^\n]/g, ' '));
}

/** Earliest releases sent the transaction in the latest-block callback.
 * Require the actual v5 header and the value written into its third field. */
function fixedV5(sign: string, wallet: string, raw: string, serialize: string) {
  const done = 'ZCashWalletService::OnResolveLastBlockHeightForSendTransaction';
  const post = method(wallet, done);
  const header = method(raw, 'PushHeader');
  const ids = [...raw.matchAll(/\bconstexpr\s+uint32_t\s+kConsensusBranchId\s*=\s*(0x[\da-fA-F]{8})\s*;/g)];
  if (!post || !header || ids.length !== 1 || !sign.includes('&' + done + ',') || !sign.includes('zcash_rpc_->GetLatestBlock(')) return;
  const offset = /\bauto\s+tx\s*=\s*ZCashSerializer::SerializeRawTransaction\(zcash_transaction\)\s*;/.exec(post.text);
  if (!offset) return;
  const next = post.text.slice(offset.index + offset[0].length).trim().replace(/\s+/g, ' ').replace(/\( /g, '(');
  const direct = 'zcash_rpc_->SendTransaction(chain_id, tx,';
  const converted = 'std::string as_string(reinterpret_cast<char*>(tx.data()), tx.size()); zcash_rpc_->SendTransaction(chain_id, as_string,';
  if ((!next.startsWith(direct) && !next.startsWith(converted))
      || !/\bkV5TxVersion\s*=\s*5\s*\|\s*1\s*<<\s*31\s*;/.test(raw)
      || !/^\s*stream\.Push32AsLE\(kV5TxVersion\);\s*stream\.Push32AsLE\(kV5VersionGroupId\);\s*stream\.Push32AsLE\(kConsensusBranchId\);/.test(header.text)
      || !serialize.includes('PushHeader(zcash_transaction, stream);')) return;
  return { version: 5, branchId: ids[0][1].toLowerCase(), offset: line(raw, ids[0].index) };
}

/** Later builds use a single task with an inline or delegated v5 serializer,
 * then separate completion tasks and serializers for each transaction format. */
function sendDispatch(service: string, serializer: string) {
  const wallet = commonCode(service);
  const raw = cppLexicalViews(serializer).syntax;
  if (conditional(wallet) || conditional(raw)) return null;
  const sign = method(wallet, 'ZCashWalletService::SignAndPostTransaction');
  const serialize = method(raw, 'ZCashSerializer::SerializeRawTransaction');
  if (!sign || !serialize) return null;
  const tasks = [...sign.text.matchAll(/\bstd::make_unique<ZCashCompleteTransactionTask(V\d+)?>\s*\(/g)];
  const locations = { dispatch: line(wallet, sign.start), serializer: line(raw, serialize.start) };
  const manager = !tasks.length && sign.text.includes('complete_manager_->CompleteTransaction(')
    && wallet.includes('complete_manager_ = std::make_unique<ZCashTransactionCompleteManager>');
  if (!tasks.length && !manager) {
    const fixed = fixedV5(sign.text, wallet, raw, serialize.text);
    return fixed ? { ...locations, versions: [5], legacy: true, manager, fixed } : null;
  }
  const legacy = manager || (tasks.length === 1 && !tasks[0][1]);
  const legacyHandler = sign.text.includes('&ZCashWalletService::CompleteTransactionDone,')
    ? 'ZCashWalletService::CompleteTransactionDone' : 'ZCashWalletService::OnCompleteTransactionTaskDone';
  const done = method(wallet, legacy ? legacyHandler : 'ZCashWalletService::OnCompleteTransactionTaskDoneImpl');
  if (!done || !/\bauto\s+tx\s*=\s*ZCashSerializer::SerializeRawTransaction\(\s*result\.value\(\)\s*\)\s*;\s*zcash_rpc_->SendTransaction\([^;,]*,\s*(?:std::move\(tx\)|tx)\s*,/.test(done.text)) return null;
  const versions = legacy ? [5] : tasks.map(m => Number(m[1]?.slice(1)));
  if (!versions.length || versions.some(v => ![5, 6, 7].includes(v)) || new Set(versions).size !== versions.length) return null;
  const guards = [...sign.text.matchAll(/\b(?:if|CHECK)\s*\(\s*zcash_transaction\.is_v(\d+)\(\)\s*\)/g)];
  if (!legacy && guards.length !== versions.length) return null;
  for (const [i, v] of versions.entries()) {
    const suffix = legacy ? '' : 'V' + v;
    const handler = legacy ? legacyHandler : 'ZCashWalletService::OnCompleteTransactionTask' + suffix + 'Done';
    if (!sign.text.slice(tasks[i]?.index, guards[i + 1]?.index).includes('&' + handler + ',')) return null;
    if (!legacy && (Number(guards[i][1]) !== v || guards[i].index > tasks[i].index ||
        !method(wallet, handler)?.text.includes('OnCompleteTransactionTaskDoneImpl('))) return null;
  }
  versions.sort();
  // A return for another version or a new, unreviewed default cannot prove a format.
  const dispatch = /\b(?:if|CHECK)\s*\(\s*zcash_transaction\.is_v(\d+)\(\)\s*\)\s*[;{]?\s*return\s+ZCashV\1Serializer::SerializeRawTransaction\(\s*zcash_transaction\s*\)\s*;\s*}?/g;
  const formats = [...serialize.text.matchAll(dispatch)].map(m => Number(m[1])).sort();
  const inline = legacy && !formats.length && /\bkV5TxVersion\s*=\s*5\s*\|\s*1\s*<<\s*31\s*;/.test(raw)
    && /\bstream\.Push32(?:AsLE)?\(kV5TxVersion\);/.test(method(raw, 'PushHeader')?.text ?? '')
    && /\bPushHeader\(\s*zcash_transaction\s*,\s*stream\s*\);/.test(serialize.text);
  if (!inline && (formats.join() !== versions.join() || serialize.text.replace(dispatch, '').trim())) return null;
  return { ...locations, versions, legacy, manager, fixed: undefined };
}

/** Verify the RPC request, its callback, the numeric conversion and the setter
 * on the same task. Brave's original setter spells "branch" as "brach". */
function lightdAssignment(source: string, suffix: string, manager: boolean): string | null {
  const syntax = commonCode(source);
  if (conditional(syntax)) return null;
  const task = manager ? 'ZCashTransactionCompleteManager::' : 'ZCashCompleteTransactionTask' + suffix + '::';
  const work = method(syntax, task + 'WorkOnTask');
  const request = method(syntax, task + (manager ? 'CompleteTransaction' : 'GetLightdInfo'));
  const callback = method(syntax, task + 'OnGetLightdInfo');
  if (!manager && (!work || !/(?:^\s*|if\s*\(!consensus_branch_id_\)\s*\{\s*)GetLightdInfo\(\s*\)\s*;/.test(work.text))) return null;
  if (!request || !callback || !/^\s*(?:(?:context_\.)?zcash_rpc|zcash_wallet_service_->zcash_rpc\(\))->GetLightdInfo\([^;]*\);\s*$/.test(request.text)
      || !request.text.includes('&' + task + 'OnGetLightdInfo,')) return null;
  const assignment = /if\s*\(\s*!base::HexStringToUInt\(\s*result\.value\(\)->consensusBranchId\s*,\s*&consensus_branch_id\s*\)\s*\)\s*\{[^{}]*\breturn\s*;\s*\}\s*(?:consensus_branch_id_\s*=\s*consensus_branch_id\s*;\s*)?(transaction_|params\.transaction)\.set_consensus_bran?ch_id\(\s*consensus_branch_id\s*\)\s*;/.exec(callback.text);
  if (!assignment || assignment[1] !== (manager ? 'params.transaction' : 'transaction_') || (syntax.match(/\.set_consensus_bran?ch_id\s*\(/g) ?? []).length !== 1
      || !/^\s*(?:if\s*\(!result\.has_value\(\)\)\s*\{[^{}]*\breturn;\s*\}\s*)?(?:uint32_t\s+consensus_branch_id;\s*)?$/.test(callback.text.slice(0, assignment.index))) return null;
  return line(syntax, callback.start + assignment.index);
}

/** This is the unified-address prefix gate only. An extra branch, expression
 * or undecodable constant makes its accepted prefix set unknown. */
export function recipientPrefix(source: string, url: string): WalletSend['pqRecipient'] {
  const { code, syntax } = cppLexicalViews(source);
  const gate = method(syntax, 'bool\\s+IsUnifiedAddress');
  if (!gate || conditional(syntax)) return;
  const body = code.slice(gate.start, gate.start + gate.text.length);
  const expression = /^\s*return\s+([^;]+);\s*$/.exec(body)?.[1];
  if (!expression) return;
  const constant = (name: string) => {
    const defs = [...syntax.matchAll(new RegExp('\\bconstexpr\\s+char\\s+' + name + '\\[\\]\\s*=\\s*;', 'g'))];
    if (defs.length !== 1) return;
    return /=\s*"([a-z]+)"\s*;/.exec(code.slice(defs[0].index, defs[0].index + defs[0][0].length))?.[1];
  };
  const prefixes = new Set<string>();
  for (const term of expression.split('||')) {
    const item = term.trim();
    const reference = /^address\.starts_with\(base::StrCat\(\{\s*(k\w+HRP)\s*,\s*"1"\s*\}\)\)$/.exec(item);
    const prefix = reference ? constant(reference[1])
      : /^base::StartsWith\(\s*address\s*,\s*"([a-z]+)1"\s*,\s*base::CompareCase::INSENSITIVE_ASCII\s*\)$/.exec(item)?.[1]
      ?? /^address\.starts_with\("([a-z]+)1"\)$/.exec(item)?.[1];
    if (!prefix) return;
    prefixes.add(prefix);
  }
  if (prefixes.has('tu')) return { state: 'recognizes-tu', url: url + line(code, gate.start) };
  if (prefixes.size !== 2 || !prefixes.has('u') || !prefixes.has('utest')) return;
  const parsed = method(syntax, 'ParseZCashUnifiedAddress');
  if (parsed) {
    const check = /const\s+std::string&\s+hrp\s*=\s*bech_result->hrp\s*;\s*if\s*\(\s*hrp\s*!=\s*kMainnetHRP\s*&&\s*hrp\s*!=\s*kTestnetHRP\s*\)\s*\{\s*return\s+malformed\s*;\s*\}/.exec(parsed.text);
    if (!check || constant('kMainnetHRP') !== 'u' || constant('kTestnetHRP') !== 'utest') return;
    return { state: 'legacy-only', url: url + line(code, parsed.start + check.index) };
  }
  return { state: 'legacy-only', url: url + line(code, gate.start) };
}

const timestamp = (value: string | null) => typeof value === 'string' && Number.isFinite(Date.parse(value));
const linked = (url: string | null, path: string) => typeof url === 'string' && url.startsWith(path)
  && /^#L[1-9]\d*$/.test(url.slice(path.length));

function validConsensus(c: WalletConsensus, pin: Pin | null) {
  return validPin(pin) && c.url === blob(pin.repo, pin.sha, CONSENSUS) && timestamp(c.checkedAt)
    && Array.isArray(c.upgrades) && c.upgrades.length > 0 && new Set(c.upgrades.map(r => r?.name)).size === c.upgrades.length
    && c.upgrades.every(r => r && /^NU\d+(?:\.\d+)?$/.test(r.name) && /^0x[0-9a-f]{8}$/.test(r.branchId)
      && r.placeholder === ['0xffffffff', '0x00000000'].includes(r.branchId) && typeof r.unstable === 'boolean'
      && (r.mainnetHeight === null || (Number.isInteger(r.mainnetHeight) && r.mainnetHeight > 0 && r.mainnetHeight <= 0xffffffff))
      && linked(r.branchUrl, c.url) && linked(r.heightUrl, c.url));
}

function validSend(send: WalletSend, tag: string, complete: boolean) {
  const url = (file: string) => blob(BRAVE, tag, file);
  const { versions, runtimeBranch, taskUrls, pqFields, pqRecipient, fixedBranch } = send;
  return linked(send.url, url(SERVICE)) && linked(send.serializerUrl, url(SERIALIZER))
    && Array.isArray(versions) && versions.length > 0 && versions.every(v => [5, 6, 7].includes(v))
    && new Set(versions).size === versions.length && Array.isArray(runtimeBranch)
    && new Set(runtimeBranch).size === runtimeBranch.length && !!taskUrls && typeof taskUrls === 'object'
    && Object.keys(taskUrls).length === runtimeBranch.length && runtimeBranch.every(v => versions.includes(v)
      && (linked(taskUrls[v], url(taskFile('_v' + v))) || (v === 5 && versions.length === 1 &&
        (linked(taskUrls[v], url(taskFile(''))) || linked(taskUrls[v], url(MANAGER))))))
    && (fixedBranch === undefined || (!!fixedBranch && fixedBranch.version === 5 && versions.join() === '5'
      && runtimeBranch.length === 0 && /^0x[0-9a-f]{8}$/.test(fixedBranch.branchId) && linked(fixedBranch.url, url(SERIALIZER))))
    && (!complete || fixedBranch !== undefined || runtimeBranch.length === versions.length)
    && ((pqFields === null && !complete && send.protoUrl === null) || (Array.isArray(pqFields) && pqFields.every(f => /^pq\w*$/i.test(f))
      && linked(send.protoUrl, url(BRAVE_PROTO_FILE))))
    && (pqRecipient === undefined || (!!pqRecipient && ['legacy-only', 'recognizes-tu'].includes(pqRecipient.state)
      && linked(pqRecipient.url, url(UTILS))));
}

/** Partial rows can be displayed and their successful components retained,
 * but must be retried. An archived missing path is retried on promotion. */
export function isValidWalletNuFacts(
  facts: WalletNuFacts | null | undefined, target: WalletNuTarget, allowPartial = false,
): boolean {
  if (!facts || facts.tag !== target.tag || !validTag(target.tag) || facts.version !== WALLET_NU_VERSION
      || typeof facts.partial !== 'boolean' || (!allowPartial && facts.partial)
      || !Array.isArray(facts.gaps) || !facts.gaps.every(g => typeof g === 'string')
      || (facts.gaps.length && !target.historical && !allowPartial)) return false;
  const complete = !facts.partial && !facts.gaps.length;
  const { forkPin, consensus, send, checkedAt } = facts;
  const deps = blob(BRAVE, target.tag, 'DEPS');
  return (facts.depsUrl === deps || linked(facts.depsUrl, deps))
    && (timestamp(checkedAt) || (checkedAt === null && !complete && !send && !consensus))
    && (forkPin === null || validPin(forkPin))
    && (!target.forkPin || (target.forkPin.repo === forkPin?.repo && target.forkPin.sha === forkPin?.sha))
    && (consensus ? validConsensus(consensus, forkPin) : consensus === null && !complete)
    && (send ? validSend(send, target.tag, complete) : send === null && !complete);
}

type Read = (file: string) => Promise<string | null>;
type Gap = (detail: string, historicalLayout?: boolean) => void;

async function readSend(tag: string, read: Read, gap: Gap): Promise<WalletSend | null> {
  const url = (file: string) => blob(BRAVE, tag, file);
  const [service, serializer] = await Promise.all([read(SERVICE), read(SERIALIZER)]);
  if (service === null || serializer === null) return null;
  const dispatch = sendDispatch(service, serializer);
  if (!dispatch) {
    gap('Unrecognized transaction dispatch or serializer', service.includes('ZCashWalletService::') && serializer.includes('ZCashSerializer::'));
    return null;
  }
  const { versions, legacy } = dispatch;
  const send: WalletSend = {
    url: url(SERVICE) + dispatch.dispatch, serializerUrl: url(SERIALIZER) + dispatch.serializer,
    versions, runtimeBranch: [], taskUrls: {}, pqFields: null, protoUrl: null,
  };
  if (dispatch.fixed) {
    const { version, branchId, offset } = dispatch.fixed;
    send.fixedBranch = { version, branchId, url: url(SERIALIZER) + offset };
  }
  const files = send.fixedBranch ? [] : versions.map(v => dispatch.manager ? MANAGER : taskFile(legacy ? '' : '_v' + v));
  const [proto, utils, ...tasks] = await Promise.all([BRAVE_PROTO_FILE, UTILS, ...files].map(read));
  for (const [i, task] of tasks.entries()) {
    if (task === null) continue;
    const v = versions[i];
    const offset = lightdAssignment(task, legacy ? '' : 'V' + v, dispatch.manager);
    if (!offset) gap('Unverified v' + v + ' transaction branch ID assignment', task.includes(dispatch.manager ? 'ZCashTransactionCompleteManager' : 'ZCashCompleteTransactionTask'));
    else {
      send.runtimeBranch.push(v);
      send.taskUrls[v] = url(files[i]) + offset;
    }
  }
  if (proto !== null) {
    const messages = [...cppLexicalViews(proto).syntax.matchAll(/\bmessage\s+LightdInfo\s*\{/g)];
    try {
      if (messages.length !== 1) throw Error();
      send.pqFields = capabilityFields(proto);
      send.protoUrl = url(BRAVE_PROTO_FILE) + line(proto, messages[0].index);
    } catch { gap('Unrecognized LightdInfo schema', messages.length === 0 && /\bmessage\s+\w+\s*\{/.test(proto)); }
  }
  if (utils !== null) {
    const gate = recipientPrefix(utils, url(UTILS));
    if (gate) send.pqRecipient = gate;
  }
  return send;
}

/** The caller selects current tags and a bounded historical batch. Each cold
 * tag costs at most nine raw reads (DEPS, consensus, two dispatch files,
 * up to three completion tasks, schema and recipient gate). No raw text is saved.
 * Consensus is immutable per repo + SHA and keeps its original read time. */
export async function collectWalletNu(
  ctx: Pick<Ctx, 'http' | 'now'>, targets: readonly WalletNuTarget[], previous?: WalletNuData | null,
): Promise<{ data: WalletNuData; partial: boolean; limitations: string[] }> {
  const byTag = { ...previous?.byTag };
  const cache = new Map<string, WalletConsensus | null>();
  for (const [tag, row] of Object.entries(byTag)) {
    if (isValidWalletNuFacts(row, { tag, forkPin: null, historical: true }, true) && row.consensus) {
      cache.set(row.consensus.url, row.consensus);
    }
  }
  const limitations: string[] = [];
  for (const target of targets) {
    const { tag } = target;
    if (!validTag(tag)) {
      limitations.push('Invalid Brave tag omitted');
      continue;
    }
    if (isValidWalletNuFacts(byTag[tag], target)) continue;
    const old = isValidWalletNuFacts(byTag[tag], target, true) ? byTag[tag] : null;
    // The transport charges each retry. Cap one failed tag without spending
    // the next tag's allowance, preserving any stricter caller budget.
    const scope = 'wallet-builds';
    const used = ctx.http.used(scope);
    const ceiling = used + ctx.http.remaining(scope);
    ctx.http.setBudget(scope, Math.min(ceiling, used + 9));
    try {
      byTag[tag] = await collectTag(ctx, target, old, cache, limitations);
    } finally {
      ctx.http.setBudget(scope, ceiling);
    }
  }
  return { data: { byTag }, partial: limitations.length > 0, limitations: limitations.sort() };
}

async function collectTag(
  ctx: Pick<Ctx, 'http' | 'now'>, target: WalletNuTarget, old: WalletNuFacts | null,
  cache: Map<string, WalletConsensus | null>, limitations: string[],
): Promise<WalletNuFacts> {
  const { tag } = target;
  const gaps: string[] = [];
  const gap: Gap = (detail, historicalLayout = false) => {
    gaps.push(detail);
    if (!(historicalLayout && target.historical)) limitations.push(tag + ' ' + detail);
  };
  const start = limitations.length;
  const read = async (file: string, repo = BRAVE, ref = tag): Promise<string | null> => {
    const name = file.split('/').at(-1);
    try {
      const { res, text } = await ctx.http.text('https://raw.githubusercontent.com/' + repo + '/' + ref + '/' + file,
        { scope: 'wallet-builds', okStatuses: [404] });
      if (res.status === 200 && text.trim() && !/^\s*<(?:!doctype|html)/i.test(text)) return text;
      // Only previously archived Brave paths may legitimately predate an implementation.
      if (res.status === 404) gap(name + ' missing (404)', repo === BRAVE);
      else gap(name + ' unreadable');
    } catch (err) {
      const why = err instanceof HttpError ? 'HTTP ' + err.status : err instanceof RateLimitError ? 'rate limit'
        : err instanceof BudgetExceededError ? 'budget' : 'read failed';
      gap(name + ' unavailable (' + why + ')');
    }
    return null;
  };

  let pin = target.forkPin ?? old?.forkPin ?? null;
  let depsUrl = old?.depsUrl ?? blob(BRAVE, tag, 'DEPS');
  if (!pin) {
    const deps = await read('DEPS');
    if (deps !== null) {
      // Exclude examples in comments and reject ambiguous declarations.
      const lines = [...deps.matchAll(/^.*$/gm)].filter(l => l[0].trimStart().startsWith('"' + BRAVE_DEPS_KEY + '"'));
      pin = lines.length === 1 ? parseForkPin(lines[0][0]) : null;
      if (pin) depsUrl += line(deps, lines[0].index);
      else gap('No unique DEPS fork pin', lines.length === 0 && /^\s*deps\s*=\s*\{/m.test(deps));
    }
  }
  let consensus: WalletConsensus | null = null;
  if (pin && !validPin(pin)) {
    gap('Unrecognized librustzcash pin');
    pin = null;
  }
  if (pin) {
    const url = blob(pin.repo, pin.sha, CONSENSUS);
    if (!cache.has(url)) {
      const source = await read(CONSENSUS, pin.repo, pin.sha);
      const upgrades = source === null ? null : parseWalletConsensus(source, url);
      cache.set(url, upgrades ? { url, checkedAt: ctx.now, upgrades } : null);
      if (source !== null && !upgrades) gap('Unrecognized consensus.rs declarations');
    }
    consensus = cache.get(url) ?? null;
    if (!consensus && !gaps.length) gap('Shared consensus.rs read failed');
  }
  let send = await readSend(tag, file => read(file), gap);
  let checkedAt = send || consensus || pin ? ctx.now : null;
  if (!send && old?.checkedAt) checkedAt = old.checkedAt;
  // Never replace a successful component with a failed retry, or date the
  // earlier evidence to this retry. Only combine the same immutable tag.
  if (old?.send && gaps.length) {
    checkedAt = old.checkedAt;
    if (!send || send.versions.join() !== old.send.versions.join()) send = old.send;
    else {
      send.taskUrls = { ...old.send.taskUrls, ...send.taskUrls };
      send.runtimeBranch = send.versions.filter(v => !!send?.taskUrls[v]);
      send.pqFields ??= old.send.pqFields;
      send.protoUrl ??= old.send.protoUrl;
      send.pqRecipient ??= old.send.pqRecipient;
    }
  }
  return {
    tag, version: WALLET_NU_VERSION, checkedAt,
    forkPin: pin ? { repo: pin.repo, sha: pin.sha } : null, depsUrl, consensus, send,
    gaps: gaps.sort(), partial: limitations.length > start,
  };
}
