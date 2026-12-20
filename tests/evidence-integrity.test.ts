import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BRAVE_DEPS_KEY } from '../config/upstream.ts';
import { parseForkPin } from '../src/ingest/sources/deps.ts';
import { sanitizeCommunityTopics, maskTransferDetails } from '../src/lib/community-privacy.ts';
import type { CommunityTopic } from '../src/lib/types.ts';

test('only an unambiguous active fork dependency can identify the source tree', () => {
  const sha = '1'.repeat(40);
  const pin = `  '${BRAVE_DEPS_KEY}': 'https://github.com/brave/librustzcash.git@${sha}', # fixed tree`;
  assert.deepEqual(parseForkPin('#' + pin + '\n' + pin), { repo: 'brave/librustzcash', sha, comment: 'fixed tree' });
  for (const bad of ['#' + pin, pin + '\n' + pin, pin.replace(sha, sha.slice(1)), pin.replace(sha, 'HEAD'), pin.replace(', #', ' + variable #')])
    assert.equal(parseForkPin(bad), null);
});

test('cached public reports retain a matched term and a numeric link without quoting the post', () => {
  const raw: CommunityTopic = { id: 7, url: 'https://community.brave.app/t/private-slug/7',
    excerpt: 'I sent 7.4321 ZEC to someone. Freeform prose goes here.',
    title: 'Sent 1,020.03 ZEC to example@example.com via https://example.org',
    tags: ['100 zatoshis'], categoryId: 131, categoryName: 'Wallet', createdAt: '2026-10-01', lastPostedAt: null,
    postsCount: 1, replyCount: 0, views: null, closed: false, archived: false, hasAcceptedAnswer: false,
    githubRefs: [], matchedTerms: ['zec'], retrievedAt: '2026-10-02' };
  const clean = sanitizeCommunityTopics([raw]);
  assert.equal(clean[0].excerpt, 'zec');
  assert.equal(clean[0].url, 'https://community.brave.app/t/7');
  assert.doesNotMatch(JSON.stringify(clean), /private-slug|7\.4321|1,020|100 zat|example|someone|prose/i);
  assert.deepEqual(sanitizeCommunityTopics(clean), clean);
  assert.equal(maskTransferDetails('ZEC 0.12345'), '[amount omitted] ZEC');
});
