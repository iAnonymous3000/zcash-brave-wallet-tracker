// Client-side enhancements. Every page is fully server-rendered; this script only
// adds relative times, staleness checks computed at view time, selectors and filters.
// It never inserts fetched text as HTML (no innerHTML). Pure logic lives in ./logic.ts.

import { setupActivity } from './activity.ts';
import { agoText, createIndexLoader, nextAgeCheck, filterForTarget, freshCountsTitle, freshShortText, hashId, hasReference, isSearchEntry, keptDataStale, nextIndex, queryVersion, rankSearch, runIsolated, safeHref, samePageFragment, sourceAgeLine, staleCountText, tokens, workReference, type SearchEntry } from './logic.ts';

const $ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector(sel) as T | null;
const $$ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) => Array.from(root.querySelectorAll(sel)) as T[];

function store(key: string, value?: string): string | null {
  try {
    if (value === undefined) return localStorage.getItem(key);
    localStorage.setItem(key, value);
  } catch {
    /* storage unavailable (private mode, blocked) */
  }
  return null;
}

function relTimes(): void {
  const now = Date.now();
  for (const t of $$<HTMLTimeElement>('time[data-rel]')) {
    const iso = t.getAttribute('datetime');
    if (!iso) continue;
    const text = agoText(iso, now);
    if (t.textContent !== text) t.textContent = text;
    if (t.title === iso) t.title = `${new Date(iso).toLocaleString()} (${iso})`;
  }
}

function freshness(): void {
  const el = $<HTMLAnchorElement>('.fresh');
  if (!el) return;
  const gen = el.dataset.generated ?? '';
  const staleAfter = Number(el.dataset.staleAfter ?? '360');
  const failing = Number(el.dataset.failing ?? '0');
  const now = Date.now();
  const expired = keptDataStale({ staleSince: gen }, now, staleAfter) || !gen;
  el.classList.toggle('has-failing', failing > 0);
  el.classList.toggle('is-stale', expired);
  const alert = $('.fresh-expired', el);
  if (alert) alert.hidden = !expired;
  const banner = $('.stale-banner');
  const text = $('.stale-text');
  if (banner) banner.hidden = !expired;
  if (text && expired) {
    const note = Number.isFinite(Date.parse(gen))
      ? `This snapshot is over ${staleAfter / 60} hours old. Newer changes may be missing.`
      : 'The age of this snapshot is unknown. Newer changes may be missing.';
    if (text.textContent !== note) text.textContent = note;
  }
  // Sources whose kept data is stale: the same rule as the header rendered at build time (staleSources),
  // re-checked with this clock, so the pill, the banner and the Sources page agree.
  const watched = $$('.stale-sources li');
  if (watched.length || el.dataset.stale !== undefined) {
    let stale = 0;
    for (const li of watched) {
      const on = keptDataStale({ staleSince: li.dataset.staleSince ?? '' }, now, staleAfter);
      li.hidden = !on;
      if (on) stale += 1;
    }
    if (!watched.length) stale = Number(el.dataset.stale ?? '0') || 0;
    el.dataset.stale = String(stale);
    el.classList.toggle('has-stale', stale > 0);
    const count = $('.fresh-stale', el);
    if (count) count.textContent = staleCountText(stale);
    // The visible short counts and the title follow the re-checked count too (same helpers as the build).
    const short = $('.fresh-short', el);
    if (short) short.textContent = freshShortText(failing, stale);
    el.title = [expired && 'Stale snapshot', freshCountsTitle(failing, stale)].filter(Boolean).join(' · ');
    const banner = $('.source-stale-banner');
    if (banner) banner.hidden = stale === 0;
  }
  if (expired || failing || el.classList.contains('has-stale') || $('.run-failed-banner')) {
    for (const item of $$('.is-new')) item.classList.remove('is-new');
    for (const item of $$('.new-tag')) item.hidden = true;
    for (const count of $$('.new-count')) count.hidden = true;
  }
  // Per-source ages on the Sources page.
  for (const row of $$('.src')) {
    const age = $('.src-age', row);
    if (!age) continue;
    const r = sourceAgeLine({ lastOutcome: row.dataset.outcome ?? null, lastSuccessAt: row.dataset.lastSuccess || null, lastCompleteAt: age.dataset.lastComplete === undefined ? undefined : age.dataset.lastComplete || null, staleSince: age.dataset.staleSince || null }, now, staleAfter);
    age.textContent = r.text;
    row.classList.toggle('is-stale', r.stale);
    const state = $('.src-state', row);
    if (state && row.dataset.outcome === 'ok') state.textContent = r.stale ? 'Last check OK' : 'OK';
  }
}

/** Age the loaded snapshot locally. Background tabs resume on visibility/focus or a BFCache restore. */
function watchFreshness(): void {
  const header = $('.fresh');
  if (!header) return;
  let timer: number | undefined;
  const check = () => {
    if (timer !== undefined) window.clearTimeout(timer);
    if (document.hidden) return;
    relTimes();
    freshness();
    const dates = [header.dataset.generated, ...$$('.stale-sources li').map((s) => s.dataset.staleSince), ...$$('.src').map((s) => s.dataset.lastSuccess)];
    timer = window.setTimeout(check, nextAgeCheck(Date.now(), Number(header.dataset.staleAfter ?? '360'), dates));
  };
  window.addEventListener('focus', check);
  window.addEventListener('pageshow', check);
  document.addEventListener('visibilitychange', check);
  check();
}

/** Keep every checked tag in the HTML. Focus the version table on one selection when scripted. */
function dependencyColumns(): void {
  const select = $<HTMLSelectElement>('#dependency-build');
  const table = $('table.deps');
  const control = $('.deps-build');
  if (!select || !table || !control) return;
  const platform = store('zbt-platform') ?? 'desktop';
  const channel = store('zbt-channel') ?? 'release';
  const opts = Array.from(select.options);
  const requested = new URLSearchParams(location.search).get('build');
  const target = platform === 'desktop' ? store('zbt-target') : null;
  const match = opts.find((o) => requested && o.value === (requested === 'all' ? '' : requested))
    ?? opts.find((o) => target && o.dataset.targets?.split(' ').includes(`${channel}/${target}`))
    ?? opts.find((o) => o.dataset.platforms?.split(' ').includes(`${platform}/${channel}`))
    ?? opts.find((o) => o.value === 'master');
  if (match) select.value = match.value;
  const cells = $$('[data-build-tag]', table);
  const unavailable = $('#dependency-unavailable');
  const apply = () => {
    const tag = select.value;
    for (const cell of cells) cell.hidden = !!tag && cell.dataset.buildTag !== tag;
    if (unavailable) unavailable.hidden = !tag || cells.some((cell) => cell.dataset.buildTag === tag);
    table.classList.toggle('is-focused', !!tag);
  };
  select.addEventListener('change', () => {
    apply();
    const url = new URL(location.href);
    url.searchParams.set('build', select.value || 'all');
    history.replaceState(null, '', url);
  });
  apply();
  control.hidden = false;
}

// ---------------------------------------------------------------------------
// Home: platform + channel picker driving every [data-k] / [data-p] variant
// ---------------------------------------------------------------------------

let overviewBuild: string | undefined;
const compatibilityId = /^nu-(desktop|android|ios)-(release|beta|nightly)-(\d+-\d+-\d+)$/;

function featureBuild(platform: string, channel: string, variant?: string): string {
  return `build-${platform}-${channel}${variant ? '-' + variant.replaceAll('.', '-') : ''}`;
}

/** Use the visible selection first, including a shared link that differs from local preferences. */
function searchBuild(entries: SearchEntry[]): string | undefined {
  if (overviewBuild) return overviewBuild;
  const id = hashId(location.hash);
  if (id?.startsWith('build-') && document.body.dataset.page === 'features' && document.getElementById(id)) return id;
  const current = id?.match(compatibilityId);
  if (current && document.body.dataset.page === 'compatibility') {
    // Feature pages have current rows only. Do not substitute a saved build
    // for an archived version or a link whose evidence was not found.
    if ($('[data-current-builds]') || !document.getElementById(current[0])) return;
    const [, platform, channel, tag] = current;
    const version = tag.replaceAll('-', '.');
    const variant = platform === 'desktop' && entries.some(e => e.variant?.channel === channel && e.variant.version === version);
    return featureBuild(platform, channel, variant ? version : undefined);
  }
  const p = store('zbt-platform');
  const c = store('zbt-channel');
  if (!p || !c || !['desktop', 'android', 'ios'].includes(p) || !['release', 'beta', 'nightly'].includes(c)) return;
  const target = p === 'desktop' && store('zbt-target');
  const variant = target ? entries.find(e => e.variant?.channel === c && e.variant.targets.includes(target))?.variant : null;
  return featureBuild(p, c, variant?.version);
}

function capabilitySelector(): void {
  const pBtns = $$<HTMLButtonElement>('.psel');
  const cBtns = $$<HTMLButtonElement>('.csel');
  if (!pBtns.length || !cBtns.length) return;
  const ps = pBtns.map((b) => b.dataset.platform ?? '');
  const cs = cBtns.map((b) => b.dataset.channel ?? '');
  const params = new URLSearchParams(location.search);
  // A shared selection is self-contained. In particular an omitted target on an
  // old Desktop link means the default build, even with another target saved.
  const shared = ['platform', 'channel', 'target'].some(key => params.has(key));
  let p = params.get('platform') ?? (shared ? null : store('zbt-platform')) ?? 'desktop';
  let c = params.get('channel') ?? (shared ? null : store('zbt-channel')) ?? 'release';
  if (!ps.includes(p)) p = 'desktop';
  if (!cs.includes(c)) c = 'release';

  const pickers = $$<HTMLLabelElement>('[data-target-picker]');
  const requested = params.get('target') ?? (shared ? null : store('zbt-target')) ?? '';
  let target = $$<HTMLOptionElement>('[data-target-picker] option').some((o) => o.value === requested) ? requested : '';
  const apply = (persist: boolean) => {
    let selected: HTMLOptionElement | undefined;
    for (const picker of pickers) {
      picker.hidden = p !== 'desktop' || picker.dataset.targetPicker !== c;
      if (picker.hidden) continue;
      const select = $<HTMLSelectElement>('select', picker)!;
      selected = Array.from(select.options).find((o) => o.value === target) ?? select.options[0];
      select.value = selected.value;
    }
    const variant = selected?.dataset.variant;
    const k = `${p}/${c}${variant ? '@' + variant : ''}`;
    overviewBuild = featureBuild(p, c, variant);
    for (const a of $$<HTMLAnchorElement>('.fcard-name a')) a.hash = overviewBuild;
    for (const b of pBtns) b.setAttribute('aria-pressed', String(b.dataset.platform === p));
    for (const b of cBtns) b.setAttribute('aria-pressed', String(b.dataset.channel === c));
    for (const el of $$('.status-block [data-k]')) el.hidden = el.dataset.k !== k;
    for (const el of $$('.status-block [data-p]')) el.hidden = el.dataset.p !== p;
    if (!persist) return;
    store('zbt-platform', p);
    store('zbt-channel', c);
    store('zbt-target', target);
    const url = new URL(location.href);
    url.searchParams.set('platform', p);
    url.searchParams.set('channel', c);
    if (selected) url.searchParams.set('target', selected.value || 'default');
    else url.searchParams.delete('target');
    history.replaceState(null, '', url);
  };
  for (const picker of pickers) {
    const select = $<HTMLSelectElement>('select', picker)!;
    select.addEventListener('change', () => { target = select.value; apply(true); });
  }
  for (const b of pBtns) b.addEventListener('click', () => { p = b.dataset.platform ?? 'desktop'; apply(true); });
  for (const b of cBtns) b.addEventListener('click', () => { c = b.dataset.channel ?? 'release'; apply(true); });
  apply(false);
}

/** Releases page: platform filter. Set by releaseFilter(); reveals a release the filter hides. */
let revealRelease: ((el: HTMLElement) => boolean) | null = null;

function releaseFilter(): void {
  const btns = $$<HTMLButtonElement>('.rfilter');
  if (!btns.length) return;
  const empty = $('#rel-empty');
  let current = btns.find((b) => b.getAttribute('aria-pressed') === 'true')?.dataset.platform ?? '';
  const set = (p: string) => {
    current = p;
    for (const b of btns) b.setAttribute('aria-pressed', String((b.dataset.platform ?? '') === p));
    let shown = 0;
    for (const v of $$('.rel-v')) {
      v.hidden = Boolean(p) && v.dataset.platform !== p;
      if (!v.hidden) shown += 1;
    }
    if (empty) empty.hidden = shown > 0;
  };
  for (const b of btns) b.addEventListener('click', () => set(b.dataset.platform ?? ''));
  revealRelease = (el) => {
    const rel = el.closest<HTMLElement>('.rel-v');
    if (!rel) return false;
    const next = filterForTarget(current, rel.dataset.platform);
    if (next === current) return false;
    set(next);
    return true;
  };
}

/**
 * Make the element a fragment names visible: switch a Releases filter that hides it and open a
 * <details>. Returns the element and whether anything had to change.
 */
function revealTarget(id: string | null): { el: HTMLElement; changed: boolean } | null {
  const el = id ? document.getElementById(id) : null;
  if (!el) return null;
  let changed = revealRelease?.(el) ?? false;
  if (el instanceof HTMLDetailsElement && !el.open) {
    el.open = true;
    changed = true;
  }
  return { el, changed };
}

// ---------------------------------------------------------------------------
// Site search (index built at build time, same origin; results rendered as text)
// ---------------------------------------------------------------------------

function search(): void {
  const dlg = $<HTMLDialogElement>('#search-dlg');
  const q = $<HTMLInputElement>('#sd-q');
  const list = $<HTMLUListElement>('#sd-results');
  const status = $('#sd-status');
  const total = $('#sd-total');
  const batchSize = 40;
  if (!dlg || !q || !list || typeof dlg.showModal !== 'function') return;
  let active = -1;
  const loader = createIndexLoader<SearchEntry>(async () => {
    const res = await fetch(`${document.body.dataset.base ?? '/'}assets/search.json`);
    if (!res.ok) throw new Error(`search index: HTTP ${res.status}`);
    return res.json();
  }, isSearchEntry);

  // Keep native links and focus in the query field, while making virtual keyboard selection audible.
  const announce = (text: string) => { if (status) status.textContent = text; };

  const note = (text: string, cls = '') => {
    const li = document.createElement('li');
    li.className = cls ? `sd-none ${cls}` : 'sd-none';
    li.textContent = text;
    list.append(li);
    return li;
  };
  const render = (limit = batchSize) => {
    list.replaceChildren();
    list.scrollTop = 0;
    if (total) {
      total.hidden = true;
      total.replaceChildren();
    }
    active = -1;
    announce('');
    if (loader.state === 'failed') {
      // Never shown as "nothing matches": the index itself is missing.
      const li = note('Search is unavailable: the search index could not be loaded. ', 'sd-error');
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'sd-retry';
      retry.textContent = 'Try again';
      retry.addEventListener('click', () => void refresh());
      li.append(retry);
      announce('Search is unavailable. Use Try again or press Enter to retry.');
      return;
    }
    if (!tokens(q.value).length) return;
    if (loader.state !== 'ready' || !loader.entries) {
      note('Loading the search index…');
      announce('Loading the search index.');
      return;
    }
    const ranked = rankSearch(loader.entries, q.value, loader.entries.length).filter((e) => safeHref(e.u));
    const hits = ranked.slice(0, limit);
    const version = queryVersion(q.value);
    if (version && !ranked.some(e => e.k === 'Build')) {
      const message = `No tracked build matches “${q.value.trim()}”. Check the exact version, platform and channel.`;
      note(message);
      if (!hits.length) { announce(message); return; }
    }
    if (!hits.length) {
      note(`Nothing matches “${q.value.trim()}”. Try an issue number or a shorter word.`);
      announce(`No results for “${q.value.trim()}”.`);
      return;
    }
    const build = searchBuild(loader.entries);
    for (const e of hits) {
      const safe = safeHref(e.u);
      if (!safe) continue;
      const li = document.createElement('li');
      const a = document.createElement('a');
      if (e.k === 'Build') a.className = 'sd-build';
      a.href = e.k === 'Feature' && build && safe.startsWith('/') && !safe.includes('#') ? safe + '#' + build : safe;
      a.setAttribute('aria-label', `${e.k}: ${e.t}${e.s ? `. ${e.s}` : ''}`);
      if (/^https:/.test(safe)) {
        a.target = '_blank';
        a.rel = 'noopener noreferrer nofollow';
      }
      a.addEventListener('click', (ev) => activate(a, ev));
      const k = document.createElement('span');
      k.className = 'sd-k';
      k.textContent = e.k;
      const t = document.createElement('span');
      t.className = 'sd-t';
      t.textContent = e.t;
      const sub = document.createElement('span');
      sub.className = 'sd-s';
      sub.textContent = e.s;
      a.append(k, t, sub);
      li.append(a);
      list.append(li);
    }
    const links = $$<HTMLAnchorElement>('a', list);
    const count = links.length;
    const truncated = count < ranked.length;
    if (truncated) {
      if (total) {
        total.hidden = false;
        total.textContent = `Showing ${count} of ${ranked.length} results`;
        if (ranked.some((e) => e.k === 'Work')) {
          const work = document.createElement('a');
          work.href = `${document.body.dataset.base ?? '/'}work/?${new URLSearchParams({ q: q.value.trim() })}`;
          work.textContent = 'Search Work';
          total.append(work);
        }
      }
      const more = document.createElement('button');
      more.type = 'button';
      more.textContent = `Show ${Math.min(batchSize, ranked.length - count)} more results`;
      more.addEventListener('click', () => render(limit + batchSize));
      const li = document.createElement('li');
      li.className = 'sd-more';
      li.append(more);
      list.append(li);
    }
    if (limit > batchSize) links[limit - batchSize]?.focus();
    announce(`${truncated ? `Showing ${count} of ${ranked.length}` : count} result${count === 1 ? '' : 's'} for “${q.value.trim()}”. Use the Up and Down arrow keys to choose a result and Enter to open it.`);
  };
  /** Load (or retry) the index, showing the state before and after. */
  const refresh = async () => {
    const pending = loader.load();
    render();
    await pending;
    render();
  };
  /**
   * A result was chosen. Close the dialog so the destination is not left under it. For a target
   * on this page, make it visible now (e.g. switch a Releases filter that hides it), before the
   * browser's own fragment navigation scrolls to it; that also covers choosing the fragment the
   * page is already on, which fires no hashchange.
   */
  const activate = (a: HTMLAnchorElement, ev: MouseEvent) => {
    if (ev.defaultPrevented || (ev.button ?? 0) !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
    if (a.target === '_blank') return; // opens in another tab; keep the search open here
    const id = samePageFragment(a.href, location.href);
    if (dlg.open) dlg.close();
    if (id !== null) revealTarget(id);
  };
  const move = (delta: number) => {
    const links = $$<HTMLAnchorElement>('a', list);
    active = nextIndex(active, delta, links.length);
    if (active < 0) return;
    links.forEach((l, i) => l.classList.toggle('is-active', i === active));
    announce(`${active + 1} of ${links.length}. ${links[active].getAttribute('aria-label') ?? links[active].textContent}. Press Enter to open.`);
    links[active].scrollIntoView({ block: 'nearest' });
  };
  const open = async () => {
    if (!dlg.open) dlg.showModal();
    q.focus();
    q.select();
    await refresh();
  };
  for (const el of $$('[data-search-open]')) el.addEventListener('click', (e) => { e.preventDefault(); void open(); });
  for (const el of $$('[data-search-close]')) el.addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  dlg.addEventListener('close', () => { if (!dlg.open) announce(''); });
  q.addEventListener('input', () => render());
  q.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (e.key === 'Enter') {
      if (loader.state === 'failed') { e.preventDefault(); void refresh(); return; }
      const links = $$<HTMLAnchorElement>('a', list);
      const target = links[active] ?? links[0];
      if (target) { e.preventDefault(); target.click(); }
    }
  });
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); void open(); }
  });
  (window as unknown as { zbtOpenSearch: () => void }).zbtOpenSearch = () => void open();
}

/** Close the mobile menu after navigation, on Escape and on outside clicks. */
function menu(): void {
  const m = $<HTMLDetailsElement>('.menu');
  if (!m) return;
  document.addEventListener('click', (e) => { if (m.open && !m.contains(e.target as Node)) m.open = false; });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && m.open) { m.open = false; (m.querySelector('summary') as HTMLElement | null)?.focus(); } });
}

/**
 * Follow the URL fragment on load and on every later change: open a <details> it names and
 * reveal a release that the platform filter hides. A malformed fragment (e.g. "#%ZZ") is looked
 * up as written and never throws.
 */
function hashTargets(): void {
  // Old overview links (#cap-<feature>) now live on the feature pages.
  const legacy = location.hash.match(/^#cap-([a-z0-9-]+)$/);
  if (legacy && document.body.dataset.page === 'home') {
    location.replace(`${document.body.dataset.base ?? '/'}features/${legacy[1]}/`);
    return;
  }
  const sync = () => {
    const id = hashId(location.hash);
    const r = revealTarget(id);
    if (document.body.dataset.page === 'compatibility') {
      const notice = $('#build-unavailable');
      if (notice) notice.hidden = true;
      const url = new URL(location.href);
      // Bound redirects to one hop even when the two HTML pages were cached
      // on opposite sides of a rollout. Never silently land on a newer tag.
      const moved = url.searchParams.get('moved') === id && !!id;
      if (moved) {
        url.searchParams.delete('moved');
        history.replaceState(null, '', url);
      }
      const match = id?.match(compatibilityId);
      if (match && !r) {
        const prefix = (document.body.dataset.base ?? '/') + 'compatibility/';
        const current = $('[data-current-builds]')?.dataset.currentBuilds?.split(' ').includes(match[0]);
        const destination = current ? prefix : prefix + match[1] + '/' + match[2] + '/';
        if (!moved && url.pathname.replace(/index\.html$/, '') !== destination) {
          url.pathname = destination;
          url.searchParams.set('moved', match[0]);
          location.replace(url.href);
          return;
        }
        if (notice) {
          const platform = match[1] === 'ios' ? 'iOS' : match[1] === 'android' ? 'Android' : 'Desktop';
          const channel = match[2][0].toUpperCase() + match[2].slice(1);
          notice.textContent = `Evidence for ${platform} ${channel} ${match[3].replaceAll('-', '.')} is unavailable in this snapshot. Other builds may differ.`;
          notice.hidden = false;
          notice.scrollIntoView();
        }
      }
    }
    // The browser cannot scroll to a target that was hidden when the fragment changed.
    if (r?.changed) r.el.scrollIntoView();
  };
  window.addEventListener('hashchange', sync);
  sync();
}

// ---------------------------------------------------------------------------
// "New since your last visit": a per-browser marker, never shown on stale data
// ---------------------------------------------------------------------------

function newSinceLastVisit(): void {
  const fresh = $<HTMLAnchorElement>('.fresh');
  const gen = fresh?.dataset.generated;
  if (!fresh || !gen) return;
  let prev = '';
  try {
    // The previous visit's data time is fixed for this browsing session so every page agrees.
    const held = sessionStorage.getItem('zbt-prev-seen');
    prev = held ?? localStorage.getItem('zbt-seen') ?? '';
    if (held === null) sessionStorage.setItem('zbt-prev-seen', prev);
    const last = localStorage.getItem('zbt-seen');
    if (!last || last < gen) localStorage.setItem('zbt-seen', gen);
  } catch {
    return; // storage unavailable: show no markers rather than guess
  }
  if (!prev) return; // first visit: nothing is "new" yet
  if (fresh.classList.contains('is-stale') || fresh.classList.contains('has-failing') || fresh.classList.contains('has-stale') || $('.run-failed-banner')) return;
  const fresh_ = $$('[data-detected]').filter((el) => (el.dataset.detected ?? '') > prev);
  for (const el of fresh_) {
    el.classList.add('is-new');
    const tag = $('.new-tag', el);
    if (tag) tag.hidden = false;
  }
  if (!fresh_.length) return;
  const scope = $('#change-feed') ? ' on this page' : document.body.dataset.page === 'home' ? ' here' : '';
  for (const c of $$('.new-count')) {
    c.textContent = `${fresh_.length} new${scope} since your last visit`;
    c.hidden = false;
  }
}

// ---------------------------------------------------------------------------
// Generic list filtering (work, changes, reports)
// ---------------------------------------------------------------------------

interface FilterSpec {
  form: string;
  list: string;
  item: string;
  count: string;
  empty: string;
  noun: [string, string];
  /** control id -> how it matches */
  controls: { id: string; param: string; defaultMatch?: boolean; match: (el: HTMLElement, value: string) => boolean }[];
  radios?: { name: string; param: string; match: (el: HTMLElement, value: string) => boolean };
  sort?: { id: string; param: string };
}

function setupFilter(spec: FilterSpec): void {
  const form = $<HTMLFormElement>(spec.form);
  const list = $(spec.list);
  if (!form || !list) return;
  const items = $$<HTMLElement>(spec.item, list);
  const count = $(spec.count);
  const empty = $(spec.empty);
  const params = new URLSearchParams(location.search);
  for (const c of spec.controls) {
    const el = document.getElementById(c.id) as HTMLInputElement | HTMLSelectElement | null;
    const v = params.get(c.param);
    if (el && v !== null) el.value = v;
  }
  if (spec.radios) {
    const v = params.get(spec.radios.param);
    if (v !== null) for (const r of $$<HTMLInputElement>(`input[name="${spec.radios.name}"]`, form)) r.checked = r.value === v;
  }
  if (spec.sort) {
    const el = document.getElementById(spec.sort.id) as HTMLSelectElement | null;
    const v = params.get(spec.sort.param);
    if (el && v) el.value = v;
  }

  let previousSort = 'updated';
  const apply = () => {
    let shown = 0;
    const url = new URL(location.href);
    const active: [FilterSpec['controls'][number], string][] = [];
    for (const c of spec.controls) {
      const el = document.getElementById(c.id) as HTMLInputElement | HTMLSelectElement | null;
      const v = (el?.value ?? '').trim();
      if (v) {
        active.push([c, v]);
        url.searchParams.set(c.param, v);
      } else {
        if (c.defaultMatch) active.push([c, '']);
        url.searchParams.delete(c.param);
      }
    }
    let radioVal = '';
    if (spec.radios) {
      radioVal = $$<HTMLInputElement>(`input[name="${spec.radios.name}"]`, form).find((r) => r.checked)?.value ?? '';
      if (radioVal) url.searchParams.set(spec.radios.param, radioVal);
      else url.searchParams.delete(spec.radios.param);
    }
    for (const it of items) {
      let ok = active.every(([c, v]) => c.match(it, v));
      if (ok && spec.radios && radioVal) ok = spec.radios.match(it, radioVal);
      if (it.hidden === ok) it.hidden = !ok;
      if (ok) shown += 1;
    }
    if (spec.sort) {
      const el = document.getElementById(spec.sort.id) as HTMLSelectElement | null;
      const mode = el?.value ?? '';
      if (mode && mode !== 'updated') url.searchParams.set(spec.sort.param, mode);
      else url.searchParams.delete(spec.sort.param);
      const key = (x: HTMLElement) => (mode === 'created' ? x.dataset.created ?? '' : mode === 'number' ? String(Number(x.dataset.number ?? 0)).padStart(8, '0') : x.dataset.updated ?? '');
      if (previousSort !== mode) {
        const sorted = [...items].sort((a, b) => key(b).localeCompare(key(a)));
        for (const s of sorted) list.appendChild(s);
        previousSort = mode;
      }
    }
    if (count) count.textContent = `${shown} of ${items.length} ${items.length === 1 ? spec.noun[0] : spec.noun[1]}`;
    if (empty) empty.hidden = shown !== 0;
    history.replaceState(null, '', url);
  };
  form.addEventListener('input', apply);
  form.addEventListener('change', apply);
  form.addEventListener('submit', (e) => e.preventDefault());
  form.addEventListener('reset', () => setTimeout(apply, 0));
  apply();
}

const textMatch = (el: HTMLElement, v: string) => {
  const hay = el.dataset.text ?? '';
  return tokens(v).every((t) => hay.includes(t));
};

function filters(): void {
  const workQuery = $<HTMLInputElement>('#wq');
  const workMatch = (el: HTMLElement, value: string) => {
    const key = workReference(value);
    return key && el.dataset.refs !== undefined ? hasReference(el.dataset.refs, key) : textMatch(el, value);
  };
  setupFilter({
    form: '#work-filters',
    list: '#work-list',
    item: '.wrow',
    count: '#work-count',
    empty: '#work-empty',
    noun: ['group', 'groups'],
    controls: [
      { id: 'wq', param: 'q', match: workMatch },
      { id: 'wstage', param: 'stage', match: (el, v) => el.dataset.stage === v },
      { id: 'wtopic', param: 'topic', match: (el, v) => el.dataset.topic === v },
      { id: 'wkind', param: 'kind', match: (el, v) => el.dataset.kind === v },
      { id: 'wplat', param: 'platform', match: (el, v) => (el.dataset.platforms ?? '').split(' ').includes(v) },
      { id: 'wstate', param: 'state', match: (el, v) => el.dataset.state === v },
      { id: 'wrel', param: 'relevance', defaultMatch: true, match: (el, v) => {
        if (v) return v === 'all' || el.dataset.relevance === v;
        if (el.dataset.relevance !== 'context') return true;
        // The text control already checked membership. Hidden context may
        // surface only for an exact identifier, never an ordinary word.
        return Boolean(workReference(workQuery?.value ?? ''));
      } },
    ],
    sort: { id: 'wsort', param: 'sort' },
  });
  setupFilter({
    form: '#report-filters',
    list: '#report-list',
    item: '.report',
    count: '#report-count',
    empty: '#report-empty',
    noun: ['thread', 'threads'],
    controls: [
      { id: 'rq', param: 'q', match: textMatch },
      { id: 'rlink', param: 'link', match: (el, v) => el.dataset.linked === v },
    ],
  });
}

function keyboard(): void {
  document.addEventListener('keydown', (e) => {
    const target = e.target as HTMLElement;
    const typing = target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
    if (e.key === '/' && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      const filter = $<HTMLInputElement>('.filters input[type="search"]');
      if (filter) filter.focus();
      else (window as unknown as { zbtOpenSearch?: () => void }).zbtOpenSearch?.();
    }
    if (e.key === 'Escape' && target instanceof HTMLInputElement && target.type === 'search' && target.value) {
      target.value = '';
      target.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
}

/** Each step is independent: one that throws (unexpected markup, blocked storage, odd URLs) cannot stop the rest. */
function init(): void {
  runIsolated(
    [
      ['freshness', watchFreshness],
      ['dependency columns', dependencyColumns],
      ['capability selector', capabilitySelector],
      ['release filter', releaseFilter],
      ['fragment targets', hashTargets],
      ['list filters', filters],
      ['activity', () => setupActivity(newSinceLastVisit)],
      ['new since last visit', newSinceLastVisit],
      ['search', search],
      ['menu', menu],
      ['keyboard', keyboard],
    ],
    (name, err) => console.error(`tracker: ${name} setup failed`, err),
  );
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
