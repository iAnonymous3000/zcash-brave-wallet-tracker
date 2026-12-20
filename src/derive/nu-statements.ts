// A statement here is a Brave release announcement. No inference about runtime
// behavior, upgrade activation, another platform, or even the next patch is made.
import type { ChannelVersion, ChangelogEntry } from '../lib/types.ts';
import { isIndexedVersion } from '../ingest/sources/changelogs.ts';

type Kind = 'supported' | 'unsupported' | 'partial' | 'mention';
export interface NuStatements {
  state: Exclude<Kind, 'mention'> | 'conflict' | 'unknown';
  evidence: { kind: Kind; text: string; url: string }[];
}

type Target = Pick<ChannelVersion, 'channel' | 'platform' | 'tag'> & { version: string | null };
type Line = ChangelogEntry & { goneSince?: string | null };

// Require a live line, in the correct file, at the exact primary source anchor.
// Issue-based draft notes, PRs, release asset lists and dates cannot pass this check.
export function isFinalNuLine(line: Line): boolean {
  return !line.goneSince && isIndexedVersion(line) && typeof line.text === 'string'
    && /^[a-f0-9]{40}$/i.test(line.commitSha) && Number.isSafeInteger(line.line) && line.line > 0
    && line.permalink === `https://github.com/brave/brave-browser/blob/${line.commitSha}/${line.file}#L${line.line}`;
}

const NUMBER = /\b(?:nu[ -]?|network upgrade )([1-9]\d{0,2}(?:\.\d{1,3})?)\b(?!\.\d)/gi;
// ZIP 258 introduces Ironwood and ZIP 280 describes Bonsai. Either feature
// is narrower than the upgrade, even where its own support is explicit.
const ALIASES = new Map([['ironwood', '6.3'], ['bonsai', '8']]);
const WALLET_SECTION = /^(?:web3|(?:brave )?wallet|zcash)$/i;
// @ stands for the single upgrade named in the bullet. Whole-sentence rules
// deliberately leave new wording open for review instead of guessing its intent.
const POSITIVE = [
  /^(?:added|enabled|implemented|introduced|restored) (?:full )?(?:support for @|@ support)(?: by default)?(?: in (?:brave )?wallet)?$/,
  /^(?:brave )?wallet (?:now )?(?:(?:fully )?supports @|is (?:now )?compatible with @)$/,
  /^updated (?:brave )?wallet to support @$/,
  /^@ (?:is (?:now )?(?:fully )?supported|support (?:was |is now )?(?:added|enabled|restored))(?: in (?:brave )?wallet)?$/,
];
const NEGATIVE = [
  /^(?:removed|disabled|dropped) (?:support for @|@ support)(?: in (?:brave )?wallet)?$/,
  /^(?:brave )?wallet (?:does not support|no longer supports|is (?:not|no longer) compatible with) @$/,
  /^@ (?:is (?:unsupported|(?:not|no longer) supported)|support (?:was |is )?(?:removed|disabled|dropped))(?: in (?:brave )?wallet)?$/,
];
const ACTION = /^(?:(?:added|enabled|implemented|restored) (?:support for )?|(?:brave )?wallet (?:now )?supports )@ (?:(?:transparent|shielded|v[5-7]) )?(?:addresses|transactions|signing|sending|receiving|scanning|sync|recovery|migration|payments|testnet|mainnet)(?: support)?(?: by default)?$/;

function needsContext(line: Line) {
  const block = line.block;
  if (line.uncertainScope || line.uncertainNu) return true;
  if (!block) return false; // prior captures lack block metadata
  return !!block.qualifier || block.nested || block.endLine !== line.line || block.text !== line.text ||
    block.headings.length !== (line.section ? 1 : 0) || (line.section !== null && block.headings[0] !== line.section);
}

function classify(line: Line, number: string): Kind | null {
  const text = line.text.toLowerCase().trim().replace(/\s+/g, ' ');
  const ids = [...text.matchAll(NUMBER)].map((m) => m[1]);
  const aliases = [...text.matchAll(/\b(ironwood|bonsai)\b/g)].map((m) => ALIASES.get(m[1]));
  if (!ids.includes(number) && !aliases.includes(number)) return null;
  if (ids.some((id) => id !== number) || aliases.some((id) => id !== number)) return 'mention';
  if (needsContext(line) || text.includes('@') || text.length > 600) return 'mention';
  // A bare identifier can mean something else outside a Wallet release section.
  const wallet = WALLET_SECTION.test(line.section ?? '');
  if (line.section && !wallet && !/^general$/i.test(line.section)) return 'mention';
  if (!wallet && !/\b(?:z ?cash|zec|brave wallet)\b/.test(text)) return 'mention';

  // Only match the complete sentence. Explanations, plans, warnings, conditionals,
  // fixes, negative qualifiers and per-OS exceptions must not match a fragment.
  let s = text.replace(/(?:\s*\(#\d+\))+$/, '').replace(/\.$/, '')
    .replace(/^(?:\[wallet\] |(?:brave )?wallet: )/, '')
    .replace(/^(added|enabled|implemented|introduced|restored|removed|disabled) (?:brave )?wallet support for /, '$1 support for ')
    .replace(NUMBER, '@').replace(/@ \(@\)/, '@')
    .replace(/\b(?:ironwood|bonsai)\b/g, '@')
    .replace(/(?:the )?(?:z ?cash|zec) @/, '@')
    .replace(/@ network upgrade\b/, '@');
  const platform = s.match(/ on (desktop|android|ios)$/);
  if (platform) {
    if (platform[1] !== line.platform) return null;
    s = s.slice(0, -platform[0].length);
  }
  if (POSITIVE.some((rule) => rule.test(s))) return aliases.length ? 'partial' : 'supported';
  if (!aliases.length && NEGATIVE.some((rule) => rule.test(s))) return 'unsupported';
  if (ACTION.test(s)) return 'partial';
  return 'mention';
}

/** Pass the current changelog entries, never the append-only evidence archive. */
export function nuStatements(entries: readonly ChangelogEntry[], build: Target, upgrade: string): NuStatements {
  const number = /^NU([1-9]\d{0,2}(?:\.\d{1,3})?)$/i.exec(upgrade)?.[1];
  const { platform, version, channel, tag } = build;
  if (!number || channel !== 'release' || platform === 'all' || !version || !/^\d+\.\d+\.\d+$/.test(version) || tag !== 'v' + version) {
    return { state: 'unknown', evidence: [] };
  }
  const found = new Map<string, NuStatements['evidence'][number]>();
  for (const line of entries) {
    if (line.version !== version || line.platform !== platform || !isFinalNuLine(line)) continue;
    const kind = classify(line, number);
    if (!kind) continue;
    // Keep the source qualifier next to a quoted fragment even when the
    // fragment by itself would read as an unambiguous announcement.
    const block = line.block;
    const text = kind === 'mention' && block && needsContext(line)
      ? [...block.headings, block.qualifier, block.nested ? 'Nested item' : '', block.text].filter(Boolean).join(' · ')
      : line.text;
    found.set(line.permalink + '\n' + line.text, { kind, text, url: line.permalink });
  }
  const evidence = [...found.values()].sort((a, b) => a.url.localeCompare(b.url, 'en', { numeric: true }) || a.text.localeCompare(b.text, 'en'));
  const kinds = new Set(evidence.map((e) => e.kind));
  if (kinds.has('unsupported') && (kinds.has('supported') || kinds.has('partial'))) return { state: 'conflict', evidence };
  // A separate qualification can narrow an otherwise broad announcement.
  const limited = evidence.some((e) => {
    if (e.kind !== 'mention') return false;
    // A past failure explicitly fixed in this release is not a current limitation.
    if (/^fixed (?:an? )?(?:issue|bug) where [^.]*\bfailed\.?(?: \(#\d+\))*$/i.test(e.text) &&
        !/\b(?:but|except|still|only|not|unsupported)\b/i.test(e.text)) return false;
    return /\b(?:unsupported|unavailable|incompatible|except|only|limited|disabled|removed|cannot|broken|blocked|fail(?:s|ed|ing|ure)?|(?:doesn|can)['’]t|not|no (?:longer|support))\b/i.test(e.text);
  });
  if (limited && kinds.has('supported')) return { state: 'conflict', evidence };
  const state = kinds.has('supported') ? 'supported' : kinds.has('unsupported') ? 'unsupported' : kinds.has('partial') ? 'partial' : 'unknown';
  return { state, evidence };
}
