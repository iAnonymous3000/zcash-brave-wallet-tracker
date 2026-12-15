// The HTML and filtered list share a projection of the same frozen generation.
// Include display facts only. Raw captured work and dependency data stay out.
import type { ChangeEvent } from '../lib/types.ts';
import type { EventNow } from './view.ts';

export const PAGE_SIZE = 40;
export interface ActivityEntry {
  ids: string[];
  scope: string;
  topic: string | null;
  highlight: string | null;
  kind: string;
  kindLabel: string;
  highlightLabel?: string;
  sourceAt: string | null;
  detectedAt: string;
  basis: string;
  title: string;
  recordedTitle?: string;
  impact: string;
  groupHref?: string;
  links: ChangeEvent['links'];
  evidence: string[];
  now: EventNow | null;
  outdated?: boolean;
  correction?: ChangeEvent['correction'];
}

export function pageFor(n: number, total: number) {
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Number.isSafeInteger(n) ? Math.max(1, Math.min(n, pages)) : 1;
  const start = (page - 1) * PAGE_SIZE;
  const end = Math.min(start + PAGE_SIZE, total);
  return { page, start, end, pages };
}

export function activityPath(n: number): string {
  return n > 1 ? `changes/page/${n}/` : 'changes/';
}
