import type { ChangeEvent, CommunityTopic } from './types.ts';
import { shortHash } from './util.ts';

/** Suppress full identifiers before truncation, including in legacy cached reports. */
export function maskTransferDetails(text: string): string {
  return text
    .replace(/https?:\/\/[^\s<>]+/gi, '[link omitted]')
    .replace(/(?:0x)?[0-9a-f]{40,}|[a-z0-9]{32,}|\b(?:[13]|bc1|tb1|t[13]|tex1|zs1|u1)[a-z0-9]{23,}/gi, '[identifier omitted]')
    .replace(/[^\s@<>]{1,64}@[^\s@<>]{1,250}\.[^\s@<>]{1,63}/g, '[email omitted]');
}

const term = /\b(?:z\s?cash|zec|ironwood)\b/i;
const action = /\b(?:wallet|shield(?:ed|ing)?|swap|send|sent|deposit|transfer|balance|funds|withdraw|address|receive[ds]?)\b/i;

/** Avoid turning unrelated asset lists and incidental mentions into Wallet support reports. */
export function reportExcerpt(title: string, posts: string[], walletCategory: boolean): string | null {
  for (const post of posts) {
    const text = maskTransferDetails(post).replace(/(?:\b[A-Z0-9]{2,8},\s*){3,}[A-Z0-9]{2,8}\b/g, '[asset list]');
    const match = term.exec(text);
    if (!match && !term.test(title)) continue;
    const index = match?.index ?? 0;
    const from = Math.max(0, index - 75);
    const snippet = text.slice(from, from + 180);
    if (!walletCategory && !action.test(title + ' ' + snippet)) continue;
    return (from ? '…' : '') + snippet + (from + snippet.length < text.length ? '…' : '');
  }
  return null;
}

export function sanitizeCommunityTopic<T extends CommunityTopic>(topic: T): T {
  // Discourse redirects numeric topic URLs, avoiding identifiers embedded in title-derived slugs.
  const url = /^https:\/\/community\.brave\.app\/t\/[\w-]+\/\d+$/.test(topic.url)
    && !/[a-z0-9]{24,}/i.test(topic.url) && topic.url.endsWith('/' + topic.id)
    ? topic.url : `https://community.brave.app/t/${topic.id}`;
  return {
    ...topic,
    url,
    title: maskTransferDetails(topic.title),
    categoryName: topic.categoryName ? maskTransferDetails(topic.categoryName) : null,
    tags: (topic.tags ?? []).map(maskTransferDetails),
    excerpt: maskTransferDetails(topic.excerpt ?? ''),
  };
}

/** Legacy records have only an opening excerpt. Omit records without visible context until revalidated. */
export function sanitizeCommunityTopics<T extends CommunityTopic>(topics: T[]): T[] {
  return topics.map(sanitizeCommunityTopic).filter((t) => term.test([t.title, t.excerpt, ...t.tags].join(' ')));
}

/** Retain event dates, but never restore an older title or slug for a removed or edited topic. */
export function sanitizeCommunityHistory(history: ChangeEvent[], topics: CommunityTopic[] | null): ChangeEvent[] {
  const byEvent = new Map((topics ?? []).map((t) => [shortHash(`community-report|community|${t.id}`, 16), sanitizeCommunityTopic(t)]));
  return history.flatMap((event) => {
    if (event.kind !== 'community-report') return [event];
    const topic = byEvent.get(event.id);
    if (!topic && topics !== null) return [];
    const links = event.links.flatMap((link) => {
      if (!link.url.startsWith('https://community.brave.app/')) return [link];
      const id = /\/(\d+)\/?$/.exec(link.url)?.[1];
      if (!topic && !id) return [];
      return [{ label: 'Community thread', url: topic?.url ?? `https://community.brave.app/t/${id}` }];
    });
    return [{ ...event, links, title: topic ? `Community report: ${topic.title}` : maskTransferDetails(event.title),
      impact: maskTransferDetails(event.impact), evidence: event.evidence.map(maskTransferDetails) }];
  });
}
