# Zcash × Brave Wallet Tracker

A personal, automatically refreshed public tracker for Zcash support in Brave Wallet:
what public evidence supports on each platform and channel, what is being built, what is blocked,
and what changed. The tracker does not connect to a wallet or perform transactions.

**Live site:** https://ianonymous3000.github.io/zcash-brave-wallet-tracker/
**Personal project, not an official Brave product.** Not affiliated with Electric Coin Co. or the Zcash Foundation. Public sources only.

## What it answers

| Question | Where |
| --- | --- |
| What works on my platform, what is ahead in Beta/Nightly, what are the known issues? | Overview (platform, channel and desktop target, feature cards, known issues, readiness) |
| What evidence supports each action on a particular build? | Features → feature page (status per build, release notes, help articles, open issues, all evidence) |
| Which Zcash network upgrades does my build support? | [NU support](https://ianonymous3000.github.io/zcash-brave-wallet-tracker/compatibility/) compares builds and links to the evidence behind each decision. Search for an upgrade or a version. |
| What did each Brave release change for Zcash? | Releases (release-note lines by platform and version; current version of every channel) |
| What features, bugs, fixes and proposals are in progress? | Work (context is available through filters and exact references) |
| Which issues and pull requests belong together? | Work item page (key facts, issue → PRs → uplifts → builds → release notes) |
| What changed since the last update, and why does it matter? | Activity (with “new since your last visit” markers) |
| Which upstream changes could affect Brave, and has Brave adopted them? | Upstream |
| What do users report? | Community (labeled as reported behavior) |
| How fresh is the data, what failed, what is unknown? | Sources |

Search (`/` or ⌘K/Ctrl+K) covers features, work items, releases, community reports, upgrades, ZIPs, servers, dependencies and advisories. Try `brave-core#41583`, `ZIP 280` or `Zaino`. The search index ships with the static site.
Activity shows 40 groups per page. Filters search the full retained feed. The archive works without JavaScript.
History is capped at 365 days or the latest 2,500 events, whichever is shorter. Related evidence can appear as one group.
Individual records and the withdrawal ledger are available as `data/events.json` and `data/corrections.json`.

## How it works

```
GitHub Actions (every 2 h by cron and a timer, built-in GITHUB_TOKEN)
  └─ check out + synchronize     adopt newer data only when the source tree is unchanged
  └─ npm run check               typecheck + tests before collection
  └─ node src/ingest/run.ts       collectors → data/sources/*.json (last good data kept per source)
       └─ src/derive/*            relationships, statuses, capabilities, change events
                                  → data/derived/site.json, data/history/events.json
  └─ node src/site/build.ts       static HTML (one page per work group) → dist/
  └─ verify publication           compare cards and detail badges with JSON, check internal search destinations
  └─ verify receipt               match generation, attempt, source and output hashes, status and run history
  └─ scan dist/ and data/         block publication on sensitive patterns or incomplete scans
  └─ git commit + push data/      auditable history of the published refresh
  └─ deploy to GitHub Pages       served from a CDN; page views never trigger crawls
  └─ report refresh outcome       fail the job on a failed refresh or over-window stale sources
```

### Sources (all public)

| Collector | Source | Notes |
| --- | --- | --- |
| `github-items` | brave/brave-browser issues, brave/brave-core PRs | label `feature/web3/wallet/zcash`, keyword searches (paginated, window-split past 1,000 hits), commit history of `components/brave_wallet/browser/zcash`, one hop of strong relationships; canonical details via GraphQL |
| `brave-releases` | GitHub releases of brave-browser | channel parsed from the release **name** (the `prerelease` flag is unreliable) |
| `brave-versions` | versions.brave.com pointers | versions per platform and channel, with desktop builds grouped by distinct tag |
| `brave-changelogs` | `CHANGELOG_DESKTOP.md`, `CHANGELOG_DESKTOP_ARCHIVE.md`, `CHANGELOG_ANDROID.md`, `CHANGELOG_iOS.md` | read at an exact commit; lines kept as append-only evidence with permalinks |
| `build-inclusion` | brave-core tags | is a merged PR's commit an ancestor of each current build's tag (compare API; monotonic bounds, cached) |
| `brave-flags` | `components/brave_wallet/common/features.cc` + source checks at each build's tag | platform defaults, Meld ZEC recognition and ZIP 317 constant and formula checks |
| `brave-deps` | `third_party/rust/chromium_crates_io/Cargo.lock`, root `DEPS`, Zcash `Cargo.toml` | resolved crate versions and the librustzcash fork pin at each tag |
| `wallet-builds` | Exact Brave Core tags and their pinned librustzcash source | transaction formats, branch ID assignment, recipient prefixes, light-client fields and library declarations |
| `upstream` | Zcash Foundation activation reports, crates.io, zcash/lightwalletd, zcash/lightwallet-protocol, zingolabs/zaino, zcash/zips, zcash/librustzcash, Zebra | releases, fork lag, ZIPs and additional indexed deployments, explicit settlement evidence and light-client protocol fields |
| `advisories` | GitHub Advisory Database, repository advisories, RustSec | compared with Brave's resolved versions |
| `watch` | zakura-core/zakura, zakura-core/wallet-libraries | watch topics; Brave adoption checked in its own lockfile/DEPS |
| `brave-services` | brave/gate3, brave/brave-variations | server-side switches: Zcash swap/bridge routing (`SWAP_DISABLED_CHAINS`) and field-trial studies that set Zcash features, with whether each applies to current builds |
| `community` | community.brave.app (Discourse JSON) | masked titles, matched terms and numeric topic links. Cross-links to public GitHub issues |
| `docs` | support.brave.app (Zendesk JSON API), brave.com pages | Zcash statements with content hashes |

### Has anyone tested the wallet?

On [NU support](https://ianonymous3000.github.io/zcash-brave-wallet-tracker/compatibility/), expand a current build to see public mainnet QA. Submission and mined confirmation are separate outcomes. The tracker distinguishes transparent, shielded and `tu` sends, receipt, scanning, restore, shielding, unshielding and migration. A missing observation leaves that action unverified.

Each build derives `data/wallet-actions.json` from the version pointers, active upgrade and manually reviewed entries in [config/wallet-qa.ts](config/wallet-qa.ts). Add a public Brave QA comment only when it identifies the tested version, platform, target, channel, mainnet upgrade, action, outcome and test time. Record the review time and any prerequisites. Omit transaction IDs, addresses, amounts and recovery details. Results never carry across builds, targets or upgrades. The register can be empty.

### How to read network upgrade support

The tracker compares Desktop, Android and iOS across Release, Beta and Nightly. Current builds follow Brave’s version pointers. Desktop targets with different tags get separate rows. An App Store marketing version needs a trusted build mapping and a matching iOS package before the tracker checks a tag.

* **Support announced** and **Reported unsupported** require an explicit final Brave release note for the exact platform, version and upgrade. Contradictory statements get **Conflicting evidence**. A draft note can help identify an iOS build but cannot confirm support.
* **Limited evidence** covers specific features or transaction code. Beta and Nightly rely on code checks. Branch IDs, library declarations and activation heights alone cannot show whether a send succeeds. **Unverified** leaves that question open.
* **Version history** includes standard Brave packages from the retained GitHub releases (up to 400 days) and indexed stable changelog versions from the Zcash era. A package can precede the store rollout. Unmapped tags are listed separately. Neither proximity to another version nor a higher version carries a verdict forward.
* Each refresh checks current tags first and processes up to eight more tags from the archive. Completed checks are reused for the same tag, parser version and matching known pin. Incomplete reads retry. **Tag check pending** keeps the queue visible. Older source layouts can limit available evidence.
* The Foundation feed and dated sources can confirm activation while the ZIP index still reports an earlier settlement. Deployment proposals are separate. The tracker never connects to a wallet or submits transactions.
* `data/compatibility.json` contains the generation time, rules version, upgrades, current builds, history and coverage gaps. Each build includes per-upgrade decisions, reasons and evidence links. Before deployment, the publication check verifies the build inventory, source citations and rendered rows across all ten pages.

## Decisions that affect reliability and maintenance

1. **GitHub Actions + Pages, data committed to the repo.** No servers, no new accounts, no cost for a
   public repo. The repository history is the audit log of every refresh, and committing on each run
   keeps scheduled workflows from being auto-disabled for inactivity.
2. **Only the built-in `GITHUB_TOKEN`.** Collection uses public sources and the built-in token scoped to this public repository. References to non-public
   repositories are additionally dropped at ingestion and checked by the publication secret scan.
3. **Per-source isolation with last-good data.** Each collector writes its own envelope; a failure keeps the
   previous envelope, records the error, and the site shows the source's age (computed in the browser, so a
   stale build still reads as stale). A failed refresh remains visible even when its retained data can be
   built, validated and deployed; the workflow then reports the failure.
4. **Deterministic extraction only.** No AI service. Status and "why it matters" text come from documented
   rules and templates filled with captured facts.
5. **Facts kept separate.** Issue state, PR state, build presence, release notes, QA labels and milestones
   are stored and shown independently. Beta/Nightly evidence is build-level only; Stable claims need the
   platform's own release notes.
6. **Honest change history.** Events carry the source's own timestamp and a separate detection time, and are
   marked *backfilled* or *observed*. Facts without a source timestamp (build inclusion, flag defaults, capability
   cells) are found by diffing refreshes; a `DERIVE_RULES_VERSION` bump suppresses those diffs for one run so that
   tracker changes are never reported as source changes. Events later found to be tracker-caused are withdrawn
   through `config/retractions.ts` (auditable), not deleted silently. Release-note evidence is append-only.
7. **Upgrade evidence.** Mainnet settlement needs an explicit ZIP index statement. Testnet activation
   needs its own evidence. A scheduled height never automatically proves activation. Reviewed context in
   `src/lib/network-upgrades.ts` is dated and links to the supporting sources. Protocol declarations
   and library versions do not verify deployed wallet behavior.
8. **Build-specific decisions.** Each feature cell records its rule version, action, tag, matching
   version pointers and reason. Source dates and verification dates are separate and can be unknown.
   Desktop summaries and historical comparisons use the lowest listed version. Target-specific cards
   and work details distinguish alternate versions. Release-note drafts remain in the audit trail
   when superseded. A missing check never proves absence.
9. **Static, self-contained site.** Fonts are self-hosted and the CSP is `default-src 'self'`: no third-party
   requests, which matters for a privacy-focused audience. Fetched text is always escaped.

## Local development

Use Node.js 24.24.0, npm and Python 3.15.2 to match the main CI checks. Set `GATE3_ORACLE_PYTHON` if needed.

```bash
npm ci
npm run check                        # typecheck + unit tests
npm run build                        # offline, using the saved generation
npm run verify:publication           # cross-check the resulting static site
npm run scan:secrets -- dist data
npm run benchmark                    # separate timing checks
npm run review:evidence              # maintenance questions, in JSON
npm run serve                        # http://localhost:4173/zcash-brave-wallet-tracker/
```

Useful environment variables:

| Variable | Purpose |
| --- | --- |
| `TRACKER_DATA_DIR` | write/read data somewhere other than `data/` (keep local experiments out of git) |
| `TRACKER_OUT_DIR` | build output directory |
| `TRACKER_BASE_PATH` | base path (default `/zcash-brave-wallet-tracker/`; use `/` for a custom domain) |
| `TRACKER_FAULT` | **local only** fault injection, e.g. `community.brave.app:503,crates.io:timeout,api.github.com:ratelimit`; refused in GitHub Actions |

For isolated experimentation, copy `data/` to a scratch directory and set `TRACKER_DATA_DIR` to that copy.
Use `node src/ingest/run.ts --only=community` to run one collector. GitHub GraphQL needs authentication.
The standard build, tests, verification and editorial review require no tokens and no source refresh.

**Privacy note for local runs.** A personal token may be able to read private repositories (for example if you
belong to the Brave org). The collectors only fetch items from public repositories and drop references to
anything else, but published data should still come only from the GitHub Actions refresh (built-in
`GITHUB_TOKEN`, public data only). For local experiments, point `TRACKER_DATA_DIR` at a scratch directory and
do not commit what it produces.

## Operations

* **Monitor the published generation.** Run `npm run --silent monitor:freshness` on a scheduler
  independent of Actions for a separate check. Exit 0 means at most six hours old, 2 means overdue
  and 1 means unavailable or invalid. The read-only `freshness.yml` check runs hourly at minute 43.
  The [macOS observer](docs/monitoring.md) adds a 15-minute check, an offline heartbeat, local notifications
  and 14-day elapsed freshness and coverage reports. Installation is optional and local.
  Both GitHub schedules can be delayed. The monitor checks the generation age. Individual retained
  records and failed reads are reported separately by the refresh job and Sources page.
* **Review changes.** `npm run --silent review:evidence` lists deployment changes, dependency gaps,
  conflicting documentation and manual review reminders. The 30-day review interval is an editorial
  reminder. It has no effect on the site’s feature or activation decisions.
* **Replay rule changes.** A build can re-evaluate a prior generation with matching source envelopes
  and snapshot without writing to `data/` or advancing the generation time. Mismatched generations
  stop the replay. A successful refresh then persists the new rules and dated evidence. Inspect
  `data/corrections.json` under the build output for withdrawn event IDs and reasons.
* **Check generation integrity.** `data/generation.json` binds captured inputs, derived files and the run record.
  The workflow checks the expected attempt and exit code before committing, after a rebase and before upload.
  A failed derivation or total outage preserves the last complete generation. If a write is interrupted, the
  builder refuses the incomplete snapshot and the next refresh recovers from the local journal.
* **Support privacy.** Keep only matched terms from community post bodies, including retained older records.
  Review reported content manually if an identifier escapes masking. Removing a value from the current
  tree does not remove it from older Git history.

* **Deploy retry.** `actions/deploy-pages` occasionally reports "Found 0 artifact(s)" right after upload;
  the workflow waits 90 s and retries once, and fails visibly if the retry fails. Data is committed before
  the deploy, so a failed deployment leaves a repository record and the previous live deployment.
* **Queued refreshes.** Immediately after checkout, the workflow fetches its event branch and adopts the
  current tip only when every tracked path outside `data/` is unchanged. This carries forward an earlier
  refresh's data before collecting again. A source, configuration, dependency or test change stops the run
  before installation and collection; dispatch a new run from the updated revision.
* **Refresh outcomes.** A partial source outage within the six-hour staleness window can publish and exit
  successfully while showing its failed reads. The refresh process exits 1 when every selected source fails
  or derivation fails, and 2 when a source remains stale beyond that window. Eligible collected or retained
  data is still built, scanned, committed and deployed before the workflow reports that refresh failure.
  A build, publication verification, secret scan or push failure blocks deployment; a failed deploy keeps the previous live site.
* **Push retries.** A rejected data push is retried after rebase only when the source tree is unchanged.
  The exact rebased data is rebuilt, verified and rescanned before another push. A conflict or changed source stops
  publication and requires a fresh run.
* **Rate limits.** Collectors have individual request budgets. Blocked or deferred GitHub reads can
  require multiple runs. Inspect source limitations and the oldest retained record in Sources.
* **Auditing the data.** Every published refresh has a commit (`data: refresh (<trigger>, run <id>)`), so `git log -p data/`
  shows exactly what changed when.

## Refresh and deployment

* Workflow: `.github/workflows/refresh.yml` — schedule `17 */2 * * *` plus manual "Run workflow".
* Scheduled starts can be delayed or skipped by GitHub Actions. From 15 to 29 December 2026 it started
  about 3.5 of the 12 planned refreshes a day, and about 4 of 24 for the hourly age check, so a more
  frequent cron does not help. The Sources page reports actual run intervals and data ages; the two-hour
  schedule is not a guarantee of two-hour freshness.
* `.github/workflows/refresh-timer.yml` starts refreshes that the scheduler misses. Each finished refresh
  sets a timer for the next one, and each scheduled age check starts a refresh when the latest is at least
  110 minutes old. `scripts/refresh-due.ts` makes that decision, so extra wake-ups do not add refreshes.
* **One-time setup for the timer:** Settings → Environments → New environment → name it `refresh-timer`,
  select **Wait timer**, enter **115** and save. Waiting uses no runner. Without this setup only the age
  checks start missed refreshes. The timer still depends on GitHub Actions being available.
* To stop automatic refreshes, disable the `refresh` workflow in the Actions tab. To stop only the timer,
  disable `refresh-timer`.
* Permissions: `contents: write` (commit data), `pages: write`, `id-token: write` (Pages deploy). Separate
  jobs that never read outside sources hold `actions: write` to start the timer and the next refresh.
* Pages: Settings → Pages → Source: **GitHub Actions**.
* `ci.yml` runs typecheck, tests and a build on code pushes (bot data commits do not trigger it).

To change cadence, edit the cron, `SITE.refreshEveryMinutes` in `config/tracker.ts` and the environment's
wait timer (5 minutes under the cadence) together.

## Changing coverage

* Search terms, labels, code paths, vocabulary: `config/tracker.ts`
* Topics: `config/topics.ts` (ordered keyword rules)
* Capability rows and their evidence: `config/capabilities.ts`
* Upstream crates, servers, ZIPs, advisory repositories: `config/upstream.ts`
* Withdrawn events and historical capability evidence live in `config/retractions.ts` and `config/activity-provenance.ts`.

When you change derivation logic (capability rules, source checks, build-presence rules), bump
`DERIVE_RULES_VERSION` in `src/derive/changes.ts`.

## Known gaps

See the Sources & freshness page for the live list. In short: private roadmaps and internal discussion
are invisible; Stable release notes exist only per platform and Stable only; flag defaults are
compile-time (runtime variations are not public); the iOS App Store exposes a marketing version, not
a build; ancestry does not detect reverts; the software behind Brave's Zcash proxy is not public;
Meld's ZEC provider coverage is decided at runtime; X/Discord/Telegram/Reddit are not monitored.

## License

MIT for the code. Collected data is quoted from the linked public sources for reference.
