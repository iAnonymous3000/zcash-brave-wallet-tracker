// These checks recognize a small set of public source layouts. Failure to recognize a
// layout means unknown. Only an explicitly closed list that excludes ZEC proves absence.
import { checkSig, type SourceCheckDef } from '../../../config/capabilities.ts';
import type { SourceCheckResult } from '../../derive/capabilities.ts';
import { cppLexicalViews } from '../parsers.ts';

const lineOf = (s: string, offset: number) => s.slice(0, offset).split('\n').length;

/** Reject conditional layouts other than the normal header guard, keeping source line numbers. */
function sharedSource(text: string) {
  const view = cppLexicalViews(text);
  const directives: string[] = view.syntax.match(/^[ \t]*#[ \t]*(?:if\w*|el\w*|endif)\b[^\n]*/gm) ?? [];
  if (directives.length) {
    const guard = /^#ifndef\s+(\w+_H_)$/.exec(directives[0].trim());
    if (directives.length !== 2 || !guard || directives[1].trim() !== '#endif'
        || !view.syntax.includes(`#define ${guard[1]}`)) return null;
  }
  return view;
}

/** On the literal-free view, bound a recognized function body before looking for evidence. */
function body(syntax: string, name: string) {
  const header = new RegExp(`\\b${name}\\s*\\([^;{}]*\\)\\s*\\{`).exec(syntax);
  if (!header) return null;
  const start = header.index + header[0].length;
  let depth = 1;
  for (let i = start; i < syntax.length; i++) {
    if (syntax[i] === '{') depth++;
    if (syntax[i] === '}' && --depth === 0) return { start, text: syntax.slice(start, i) };
  }
  return null;
}

export async function readCapabilityCode(tag: string, sc: SourceCheckDef, read: (file: string) => Promise<string | null>): Promise<SourceCheckResult & { sig: string }> {
  const [file, parserFile, legacyFile] = sc.files;
  const url = (path: string, line?: number | null) => `https://github.com/brave/brave-core/blob/${tag}/${path}${line ? '#L' + line : ''}`;
  const text = await read(file);
  const result = (present: boolean | null, detail: string, line: number | null = null, path = file): SourceCheckResult & { sig: string } => ({
    id: sc.id, sig: checkSig(sc), tag, present, detail, file: path, line,
    url: path === file && text === null ? `https://github.com/brave/brave-core/tree/${tag}` : url(path, line),
  });
  const source = text === null ? null : sharedSource(text);
  if (sc.reader === 'meld-v2') {
    // Current implementation. The map is consulted by the parser, not the old service URL.
    const parser = sharedSource((await read(parserFile)) ?? '');
    if (source?.syntax.includes('kMeldSupportedChains') || parser?.syntax.includes('kMeldSupportedChains')) {
      const resolve = parser && body(parser.syntax, 'GetBraveChain');
      const lookup = resolve?.text.match(/\bkMeldSupportedChains\.find\(\s*currency\.chain_code\s*\)/);
      const wired = lookup && resolve && parser && /kMeldSupportedChains\.end\(\)\s*\)\s*\{\s*return std::nullopt;/.test(resolve.text)
        && /\bGetBraveChain\(\s*\*?crypto_currency_value\s*\)/.test(parser.syntax);
      const decl = source?.syntax.match(/\bkMeldSupportedChains\s*=\s*base::MakeFixedFlatMap<[^;{]+>\s*\(\s*\{/);
      if (!source || !decl || !wired || !parser || !resolve) return result(null, 'Meld mapping or parser use could not be verified');
      const start = decl.index! + decl[0].length;
      const end = source.syntax.indexOf('});', start);
      if (end < 0) return result(null, 'Incomplete Meld chain map');
      const entries = source.code.slice(start, end);
      // Reject macros, duplicate or mismatched ZEC entries, and partly parsed lists.
      const entry = /\{\s*"[A-Z0-9_]+"\s*,\s*\{\s*mojom::CoinType::\w+\s*,\s*mojom::\w+\s*\}\s*\}/g;
      const rows = [...entries.matchAll(entry)];
      const zec = rows.filter(([row]) => /"ZEC"|::ZEC\b|::kZCashMainnet\b/.test(row));
      let cursor = 0;
      const complete = rows.every((match, i) => {
        const between = entries.slice(cursor, match.index).trim();
        cursor = match.index! + match[0].length;
        return between === (i === 0 ? '' : ',');
      });
      if (!rows.length || !complete || !/^,?$/.test(entries.slice(cursor).trim()) || zec.length > 1 || (zec.length && !sc.pattern.test(zec[0][0]))) {
        return result(null, 'Unrecognized Meld chain map');
      }
      const present = zec.length === 1;
      const line = lineOf(source.code, present ? start + zec[0].index! : decl.index!);
      return {
        ...result(present, present ? 'ZEC maps to Zcash mainnet' : 'The parser’s supported-chain map excludes ZEC', line),
        supporting: { text: 'Meld response parser checks the chain map', url: url(parserFile, lineOf(parser.syntax, resolve.start + lookup.index!)) },
      };
    }
    // Earlier builds sent their supportedChains filter directly from TypeScript.
    const legacy = await read(legacyFile);
    if (legacy && !legacy.includes('`')) {
      const { code, syntax } = cppLexicalViews(legacy);
      const list = syntax.match(/\bconst\s+supportedChains\s*=\s*\[[^\]]*\]/);
      if (list && /cryptoChains\s*=\s*[^;{}]*\bsupportedChains\b/.test(syntax) && /cryptoChains:\s*cryptoChains\.join\(/.test(syntax)) {
        const body = code.slice(list.index!, list.index! + list[0].length);
        const entry = /['"]ZEC['"]/.exec(body);
        if (entry) return result(true, 'Legacy Meld request includes ZEC', lineOf(code, list.index! + entry.index), legacyFile);
      }
    }
    return result(null, 'No recognized Meld filter or active chain mapping');
  }

  if (!source) return result(null, 'Fee source unavailable or conditional. Revision review needed');
  const code = source.syntax;
  if (sc.reader === 'fee-constants-v2') {
    const fee = code.match(/\bkMarginalFee\s*=\s*(\d+)\s*;/);
    const grace = code.match(/\bkGraceActionsCount\s*=\s*(\d+)\s*;/);
    const line = fee ? lineOf(code, fee.index!) : null;
    if (!fee || !grace) return result(null, 'Fee constants need revision review', line);
    const detail = `${fee[1]} marginal zatoshis and ${grace[1]} grace actions`;
    return sc.pattern.test(fee[0]) && grace[1] === '2' ? result(true, detail, line)
      : result(null, `${detail}. Revision review needed`, line);
  }
  if (sc.reader !== 'fee-formula-v1') return result(null, 'Unrecognized source reader');
  const calculation = body(code, 'CalculateZCashTxFee');
  const formula = calculation && sc.pattern.exec(calculation.text);
  if (calculation && formula) {
    return result(true, sc.describe, lineOf(code, calculation.start + formula.index));
  }
  return result(null, 'Fee calculation changed or unreadable. Revision review needed');
}
