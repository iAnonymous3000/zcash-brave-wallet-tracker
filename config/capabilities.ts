// Capability definitions for the platform × channel matrix.
// Each row names the evidence that can establish it. Rows were chosen from Brave's
// own release notes and source (see research notes in README "Decisions").
// Evidence is evaluated per platform and per channel; see src/derive/capabilities.ts.

import type { Platform } from '../src/lib/types.ts';
import { sha256 } from '../src/lib/util.ts';

const bb = (n: number) => `brave/brave-browser#${n}`;

export interface SourceCheckDef {
  id: string;
  /** Candidate files, or the ordered inputs of a structured reader. */
  files: string[];
  pattern: RegExp;
  /** Structured checks also verify the active context and invalidate earlier literal searches. */
  reader?: 'meld-v2' | 'fee-constants-v2' | 'fee-formula-v1' | 'testnet-v1' | 'ios-testnet-v1' | 'near-intents-v1';
  describe: string;
  /** Match the pattern against the whole file (for code that spans lines) instead of line by line. */
  wholeFile?: boolean;
}

/** The collector and derivation must agree on the reader that established a result. */
export function checkSig(sc: SourceCheckDef): string {
  return sha256(`${sc.files.join('|')}::${sc.pattern.source}::${sc.pattern.flags}${sc.wholeFile ? '::whole' : ''}${sc.reader ? '::' + sc.reader : ''}`).slice(0, 12);
}

export interface CapabilitySourceRef {
  id: string;
  describe: string;
  /** opt-in: presence means a brave://flags option exists; required: absence means not present;
   *  blocks: presence means the UI hides it on that platform; supports: informative evidence. */
  role: 'opt-in' | 'required' | 'blocks' | 'supports';
  platforms?: Platform[];
}

export interface CapabilityDef {
  id: string;
  name: string;
  description: string;
  releaseNoteIssues?: string[];
  releaseNoteMatch?: RegExp;
  releaseNoteExclude?: RegExp;
  /** Require an explicit action even if the note references a known issue. */
  requireActionMatch?: boolean;
  /** Action named by a removal or disablement, even when it has a new issue number. */
  removalSubject?: RegExp;
  /** Earlier or related changes, never release proof for the entire row. */
  milestones?: { action: string; issues: string[] }[];
  /** A dependency for the current flow only. Its release date does not date the original action. */
  currentRequires?: string[];
  relatedIssues?: string[];
  flags?: { name: string; expect: boolean }[];
  sourceChecks?: CapabilitySourceRef[];
  implementedBy?: string[];
  notPlannedIssues?: string[];
  docMatch?: RegExp;
  /** Capability ids this one depends on; a cell is never shown as more available than its prerequisites. */
  requires?: string[];
  /**
   * Capabilities that builds need turned on for this one to work, although it shipped before them, each with the
   * source check (SOURCE_CHECKS id) that finds that requirement in a build's code. Where the check is present, the
   * cell is capped at the dependency's status; where it is absent (builds from before the requirement), there is no
   * cap; where it could not be run, a cell the cap would lower is not verified. Unlike `requires`, the "since"
   * version is never moved to the dependency's and the row's release notes never imply that the dependency shipped.
   */
  cappedBy?: { id: string; check: string }[];
  /** Server-side switch ids (see derive/index.ts) that can turn the capability off for everyone. */
  serviceChecks?: string[];
  /** Open tracked issues whose title matches are listed as known open issues for the row. */
  openIssueMatch?: RegExp;
  notes?: string[];
}

/** Files checked at each channel build's brave-core tag. */
export const SOURCE_CHECKS: SourceCheckDef[] = [
  { id: 'ironwood-option-desktop-android', files: ['browser/about_flags.cc'], pattern: /zcash_ironwood_enabled/, describe: 'brave://flags option to enable Ironwood (Desktop/Android flags UI)' },
  { id: 'ironwood-option-ios', files: ['ios/browser/flags/about_flags.mm'], pattern: /zcash_ironwood_enabled/, describe: 'brave://flags option to enable Ironwood (iOS flags UI)' },
  { id: 'zip317-constants', reader: 'fee-constants-v2', files: ['components/brave_wallet/common/zcash_utils.h'], pattern: /\bkMarginalFee\s*=\s*5000\s*;/, describe: '5,000 marginal zatoshis and two grace actions' },
  { id: 'zip317-formula', reader: 'fee-formula-v1', files: ['components/brave_wallet/browser/zcash/zcash_transaction_utils.cc'], pattern: /\breturn\s+base::CheckMul<uint64_t>\(\s*kMarginalFee,\s*base::CheckMax\(\s*kGraceActionsCount,\s*logical_actions_count\s*\)\s*\)\s*;/, describe: 'Marginal fee times the larger of grace and logical action counts' },
  { id: 'orchard-to-ironwood-task', files: ['components/brave_wallet/browser/zcash/zcash_create_orchard_to_ironwood_transaction_task.cc'], pattern: /OrchardToIronwood|orchard_to_ironwood|ZCashCreateOrchardToIronwood/i, describe: 'Orchard → Ironwood migration transaction task' },
  { id: 'meld-zec', reader: 'meld-v2', files: ['components/brave_wallet/browser/brave_wallet_constants.h', 'components/brave_wallet/browser/meld_integration_response_parser.cc', 'components/brave_wallet_ui/common/slices/endpoints/meld_integration.endpoints.ts'], pattern: /\{\s*"ZEC"\s*,\s*\{\s*mojom::CoinType::ZEC\s*,\s*mojom::kZCashMainnet\s*\}\s*\}/, describe: 'Meld support for the ZEC chain code' },
  { id: 'bridge-hidden-ios', files: ['components/brave_wallet_ui/page/screens/fungible_asset_details/fungible_asset_details.tsx'], pattern: /!isIOS\s*&&\s*isBridgeSupported/, describe: 'Bridge action hidden on iOS in the wallet UI' },
  { id: 'testnet-account', reader: 'testnet-v1', files: ['components/brave_wallet/browser/pref_names.cc', 'components/brave_wallet_ui/options/create-account-options.ts'], pattern: /\bzec_hidden\.Append\(\s*mojom::kZCashTestnet\s*\)/, describe: 'Zcash testnet visibility and account option' },
  { id: 'testnet-ios-debug-only', reader: 'ios-testnet-v1', files: ['ios/brave-ios/Sources/BraveWallet/WalletPreferences.swift', 'ios/brave-ios/Sources/BraveWallet/Settings/NetworkListView.swift'], pattern: /isZcashTestnetEnabled\s*=\s*Option<Bool>\(\s*key:\s*,\s*default:\s*false\s*\)/, describe: 'iOS testnet preference and settings filter' },
  { id: 'near-intents-zec', reader: 'near-intents-v1', files: ['components/brave_wallet/browser/swap_service.cc'], pattern: /\bchain_id\s*==\s*mojom::kZCashMainnet\b/, describe: 'NEAR Intents network list includes Zcash mainnet' },
  // The body of CreateShieldAllTransaction (up to its first closing brace) checks IsZCashIronwoodEnabled().
  { id: 'shield-all-requires-ironwood', files: ['components/brave_wallet/browser/zcash/zcash_wallet_service.cc'], pattern: /ZCashWalletService::CreateShieldAllTransaction\([^{]*\{[^}]*IsZCashIronwoodEnabled\(\)/, wholeFile: true, describe: 'Shielding transparent funds requires Ironwood to be enabled' },
];

const ZEC = { name: 'kBraveWalletZCashFeature', expect: true };
const SHIELDED = { name: 'kZCashShieldedTransactionsEnabled', expect: true };
const IRONWOOD = { name: 'kZCashIronwoodEnabled', expect: true };

export const CAPABILITIES: CapabilityDef[] = [
  {
    id: 'accounts',
    name: 'ZEC accounts (transparent send & receive)',
    description: 'Create Zcash accounts and send/receive transparent ZEC.',
    releaseNoteIssues: [bb(36613), bb(48171)],
    releaseNoteMatch: /enabled z\s?cash (support |feature flag )?by default/i,
    removalSubject: /\b(?:z\s?cash|zec)(?: (?:support|feature flag|accounts?|transparent transactions?))?(?: by default)?[. (]*$/i,
    relatedIssues: [bb(55371), bb(52199)],
    openIssueMatch: /\b(?:zcash|zec)\b.{0,50}\b(?:transparent (?:send|receiv|account)|account creation)|\brestor\w*.*\b(?:zcash|zec)\b.*accounts?\b/i,
    flags: [ZEC],
    docMatch: /zcash|zec/i,
  },
  {
    id: 'shielded',
    requires: ['accounts'],
    name: 'Shielded accounts & balances',
    description: '“Shield Account” sets up a shielded account and starts sync. Existing transparent funds stay transparent until a separate transfer.',
    releaseNoteIssues: [bb(44432)],
    removalSubject: /\bshielded (?:support|transactions?|accounts?)\b/i,
    releaseNoteMatch: /\b(?:added|enabled) zcash shielded support(?: by default)?\.?(?:\s*\(#\d+\))?$/i,
    milestones: [
      { action: 'Account setup dialog', issues: [bb(41780)] },
      { action: '“Shield Account” prompt', issues: [bb(46598)] },
    ],
    flags: [ZEC, SHIELDED],
    implementedBy: [bb(44432)],
    docMatch: /shielded/i,
    openIssueMatch: /shielded (?:account|balance|token)|shield account/i,
  },
  {
    id: 'shielding',
    requires: ['shielded'],
    // brave-core CreateShieldAllTransaction fails unless Ironwood is enabled (found at v1.96.62 and later builds).
    cappedBy: [{ id: 'ironwood', check: 'shield-all-requires-ironwood' }],
    name: 'Shield transparent funds',
    description: '“Shield Funds” opens a send flow to a shielded address. Account setup alone does not transfer ZEC.',
    releaseNoteIssues: [bb(46596)],
    removalSubject: /\b(?:shield funds|shielding)\b/i,
    milestones: [{ action: 'Confirmation panel update', issues: [bb(49621)] }],
    relatedIssues: [bb(39089), bb(39320)],
    openIssueMatch: /\b(?:shield funds|shielding|autoshielding)\b/i,
    flags: [ZEC, SHIELDED],
    implementedBy: [bb(46596)],
  },
  {
    id: 'unshielding',
    requires: ['shielded'],
    name: 'Unshield to transparent',
    description: 'Send from shielded balance to a transparent address (deshielding).',
    releaseNoteIssues: [bb(45875), bb(53718)],
    removalSubject: /\b(?:unshield\w*|deshield\w*)\b/i,
    releaseNoteMatch: /\badded\b.*\b(?:unshield funds|deshielding)\b/i,
    relatedIssues: [bb(51179), bb(51767)],
    openIssueMatch: /\b(?:unshield\w*|deshield\w*)\b/i,
    flags: [ZEC, SHIELDED],
    implementedBy: [bb(45875)],
  },
  {
    id: 'ironwood',
    requires: ['shielded'],
    name: 'Ironwood pool (NU6.3)',
    description: 'Ironwood shielded pool support: Ironwood balances, v6 transactions, sends to/from Ironwood.',
    releaseNoteIssues: [bb(56872)],
    releaseNoteMatch: /^(?:added|enabled|restored) (?:zcash )?ironwood support(?: by default| for zcash)?\.?(?:\s*\(#\d+\))?$/i,
    removalSubject: /\bironwood\b/i,
    releaseNoteExclude: /migration banner/i,
    flags: [ZEC, SHIELDED, IRONWOOD],
    sourceChecks: [
      { id: 'ironwood-option-desktop-android', describe: 'brave://flags Ironwood option', role: 'opt-in', platforms: ['desktop', 'android'] },
      { id: 'ironwood-option-ios', describe: 'brave://flags Ironwood option', role: 'opt-in', platforms: ['ios'] },
    ],
    implementedBy: [bb(56872)],
    openIssueMatch: /ironwood|nu6\.3/i,
    notes: [
      'Ironwood requires three compiled-in defaults to be on: Zcash, shielded transactions, and zcash_ironwood_enabled.',
      'The "Ironwood migration banner" (#58493) shipped in 1.95.101 before Ironwood was on by default, so it is not evidence of Ironwood availability.',
    ],
  },
  {
    id: 'migration',
    requires: ['ironwood'],
    name: 'Orchard → Ironwood migration',
    description: 'Move funds from the legacy Orchard pool into Ironwood (required after NU6.3 for new shielded value).',
    // Migration (o→i task #58408) is part of the Ironwood root issue #56872, whose release note announced default-on.
    releaseNoteIssues: [bb(56872)],
    removalSubject: /\bironwood\b/i,
    releaseNoteExclude: /migration banner/i,
    flags: [ZEC, SHIELDED, IRONWOOD],
    sourceChecks: [
      { id: 'orchard-to-ironwood-task', describe: 'Orchard → Ironwood transaction task', role: 'required' },
      { id: 'ironwood-option-desktop-android', describe: 'brave://flags Ironwood option', role: 'opt-in', platforms: ['desktop', 'android'] },
      { id: 'ironwood-option-ios', describe: 'brave://flags Ironwood option', role: 'opt-in', platforms: ['ios'] },
    ],
    implementedBy: [bb(58408)],
    relatedIssues: [bb(58958)],
    openIssueMatch: /(?:orchard|ironwood|funds|balance).*\bmigrat|\bmigrat\w*.*(?:orchard|ironwood|funds|balance)|zip[- ]?318/i,
    notes: ['No release note names the migration flow itself; it ships as part of Ironwood support (root issue #56872, which includes the Orchard → Ironwood task #58408), so that release note is used as its evidence. The “migration banner” note (#58493) predates default-on and is not counted.'],
  },
  {
    id: 'memos',
    // Since NU6.3 the send screen only offers memos for transfers to Ironwood (verified at v1.96.61 send_screen.tsx).
    currentRequires: ['ironwood'],
    name: 'Memos on shielded sends',
    description: 'Attach a memo (up to 512 bytes) to shielded outputs.',
    releaseNoteIssues: [bb(41986)],
    removalSubject: /\bmemos?\b/i,
    milestones: [
      { action: 'Memo field on the send screen', issues: [bb(41986)] },
      { action: 'Memo on the confirmation screen', issues: [bb(42078), bb(52303)] },
    ],
    flags: [ZEC, SHIELDED],
    implementedBy: [bb(41986)],
    openIssueMatch: /\bmemos?\b/i,
  },
  {
    id: 'sync',
    requires: ['shielded'],
    name: 'Reset shielded sync state',
    description: 'The build status covers resetting sync state. Sync warnings, birthday reset and birthday validation have separate evidence below.',
    releaseNoteIssues: [bb(44782)],
    milestones: [
      { action: 'Sync warning', issues: [bb(42851)] },
      { action: 'Reset sync state', issues: [bb(44782)] },
      { action: 'Reset account birthday', issues: [bb(55611)] },
      { action: 'Birthday validation', issues: [bb(58757)] },
    ],
    flags: [ZEC, SHIELDED],
    implementedBy: [bb(44782)],
    relatedIssues: [bb(46023)],
    removalSubject: /\breset\b.*\bsync\b/i,
    openIssueMatch: /\b(?:re-?)?sync\w*|ResetSyncState|OrchardSyncState|birthday|\bscan\w*/i,
  },
  {
    id: 'addresses',
    name: 'Shielded deposit addresses',
    description: 'The build status covers the shielded deposit screen. Sending to a TEX recipient (ZIP 320) is a separate operation.',
    releaseNoteIssues: [bb(45185)],
    removalSubject: /\bdeposit\w*\b/i,
    milestones: [
      { action: 'Deposit dialog', issues: [bb(42221)] },
      { action: 'Shielded deposits', issues: [bb(45185)] },
      { action: 'Copying deposit addresses', issues: [bb(49978)] },
    ],
    flags: [ZEC, SHIELDED],
    implementedBy: [bb(45185)],
    docMatch: /\b(?:transparent|shielded|unified) addresses?\b|\b[tz]-addr(?:ess)?(?:es)?\b/i,
    openIssueMatch: /\bdeposit\b|\bunified address/i,
  },
  {
    id: 'fees',
    name: 'Automatic fees (ZIP 317)',
    description: 'The source checks cover fee constants and the calculation. They do not verify the amount paid, fee editing in the current UI, or full compliance with a ZIP revision.',
    milestones: [{ action: 'Removal of the fee Edit button', issues: [bb(45748)] }],
    flags: [ZEC],
    sourceChecks: [
      { id: 'zip317-constants', describe: 'Fee constants', role: 'required' },
      { id: 'zip317-formula', describe: 'Fee calculation', role: 'required' },
    ],
    openIssueMatch: /fee|zip[- ]?317/i,
  },
  {
    id: 'bridge',
    name: 'Cross-chain swaps / bridge (NEAR Intents)',
    description: 'Bridge ZEC to and from other chains through NEAR Intents. ZEC has no same-chain swap.',
    releaseNoteIssues: [bb(52555)],
    requireActionMatch: true,
    releaseNoteMatch: /^(?:added|enabled|restored) (?:support for )?(?:(?:the )?(?:zcash|zec) (?:bridg(?:e|ing)|near intents)|bridging (?:zcash|zec)(?: through near intents)?|["“]?bridge["”]? buttons? for BTC, ZEC and ADA)(?: support)?\.?(?:\s*\(#\d+\))?$/i,
    removalSubject: /\b(?:bridg(?:e|ing)|near intents)\b/i,
    flags: [ZEC],
    sourceChecks: [
      { id: 'near-intents-zec', describe: 'NEAR Intents network list includes Zcash', role: 'required' },
      { id: 'bridge-hidden-ios', describe: 'Bridge buttons hidden on iOS (the shared swap screen can still pick a cross-chain route)', role: 'supports', platforms: ['ios'] },
    ],
    implementedBy: [bb(52555)],
    serviceChecks: ['gate3-zcash-swaps'],
    openIssueMatch: /swap|bridge|near/i,
  },
  {
    id: 'buy',
    name: 'Buy ZEC (on-ramp via Meld)',
    description: 'The build status checks whether Brave recognizes ZEC in the Meld integration. The Buy button, regional eligibility and live provider quotes are unverified.',
    flags: [ZEC],
    sourceChecks: [{ id: 'meld-zec', describe: 'Meld chain list includes ZEC', role: 'required' }],
    docMatch: /(?:buy|bought).*(?:Zcash|ZEC)|(?:Zcash|ZEC).*bought/i,
  },
  {
    id: 'testnet',
    name: 'Zcash testnet',
    description: 'Testnet accounts for development and testing.',
    releaseNoteIssues: [bb(50116)],
    requireActionMatch: true,
    releaseNoteMatch: /^(?:added|enabled|restored) (?:support for )?(?:zcash|zec) testnet(?: support)?\.?(?:\s*\(#\d+\))?$/i,
    removalSubject: /\btestnet\b/i,
    relatedIssues: [bb(51303)],
    openIssueMatch: /\b(?:zcash|zec) testnet\b|\btestnet\b.*\b(?:zcash|zec)\b/i,
    flags: [ZEC],
    sourceChecks: [
      { id: 'testnet-account', describe: 'Zcash testnet visibility and account option', role: 'required' },
      { id: 'testnet-ios-debug-only', describe: 'testnet hidden behind iOS debug toggle', role: 'blocks', platforms: ['ios'] },
    ],
  },
  {
    id: 'default-currency',
    name: 'ZEC as default base currency',
    description: 'Selecting ZEC as the default base cryptocurrency in wallet settings.',
    notPlannedIssues: [bb(51665), bb(59532)],
  },
];

/** Every capability id a row depends on, for capping and for server-side switches (requires, then cappedBy). */
export function dependencies(def: Pick<CapabilityDef, 'requires' | 'currentRequires' | 'cappedBy'>): string[] {
  return [...(def.requires ?? []), ...(def.currentRequires ?? []), ...(def.cappedBy ?? []).map((c) => c.id)];
}
