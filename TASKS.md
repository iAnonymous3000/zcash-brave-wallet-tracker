# TASKS — Zcash × Brave Wallet tracker

Concise working checklist. `[x]` done · `[~]` in progress · `[ ]` open · `[!]` blocked.

## 0. Orientation
- [x] Inspect folder (only BUILD_PROMPT.md existed; kept local, git-ignored) and tooling (node 24, gh OAuth, no wrangler login)
- [x] Spot-check primary sources (labels, #56872, #51665, #59532, releases, changelogs, features.cc, Cargo.toml, Discourse, Zendesk)
- [x] Hosting: new public GitHub repo + GitHub Pages + scheduled Actions with built-in GITHUB_TOKEN (no PAT)

## 1. Environment probe & research
- [x] Probe workflow on Actions runner: GitHub REST/GraphQL/search, Discourse, brave.com, crates.io, raw, zips OK; support HTML Cloudflare-challenged → Zendesk JSON API on support.brave.app
- [x] Research fan-out (8 agents + adversarial verifiers): conventions, key issues, releases/channels, deps/protocol, platforms/swaps, upstream watch, off-GitHub, inventory
- [x] Integrated verified rules: channel from release name; versions.brave.com per-platform pointers; uplift/duplicate/QA conventions; Cargo.lock + DEPS fork pin; iOS marketing version; repo advisories

## 2. Ingestion (deterministic)
- [x] HTTP layer: retries/backoff, GitHub rate limits, per-source budgets, token only to api.github.com
- [x] GitHub discovery (label, search, code path, strong links) + GraphQL details; private refs dropped/redacted
- [x] Relationships: issue↔PR, uplifts, duplicates, epics; relevance levels (direct / mention / linked); meta issues excluded
- [x] Releases, versions.brave.com, changelogs (commit-pinned, append-only evidence)
- [x] Build inclusion via tag ancestry (monotonic bounds, budgeted, resumable)
- [x] Flags + source checks at channel tags; deps at tags; upstream crates/releases/ZIPs/fork lag; advisories (global + repo + RustSec)
- [x] Capability matrix (platform × channel, evidence, not-verified, contrary docs)
- [x] Community (Discourse), docs (Zendesk API, brave.com), watch topics
- [x] Change events (timeline + diffs), bounded history, per-source freshness, last-good preservation

## 3. Site
- [x] Static generator (escaped templates), CSP, self-hosted fonts, base path, 404
- [x] Overview (build picker + capability table with per-build detail + latest changes + readiness), Tracked work, item details, Changes, Upstream, Community reports, Sources & freshness
- [x] Redesign for builders (dark only, IBM Plex Sans/Mono, glyph+label statuses, build picker, "new since your last visit" markers that never show on stale data); verified at 1280 and 375 px, stale fixture, 0 broken links
- [x] One-stop redesign for ZEC users, Brave Wallet devs and PMs: plain-language statuses (in-build never reads as available), feature pages, Releases page, known issues with separate issue/fix facts, site-wide search, menu below 1180 px; no page-level sideways scroll at 360–1440 px (98 page/width checks), stale fixture, 0 broken links
- [x] Independent review (45 findings: ingestion, derivation, site/client) fixed over three adversarially verified rounds plus a final pass: partial reads never erase last-good data or read as success; unknown stays unknown (advisories, gate3, build presence, studies); history rebuilds keep first-seen dates; CI turns red on lasting staleness; tests use frozen data (guarded); iOS release-notes issues trusted only from Brave's release-notes author; gate3 read by a strict constants allowlist cross-checked against Python's own parser (0 violations); changelogs parsed with markdown-it 15.0.2; 508 tests
- [x] Browser verification: search/filters (URL-synced), "/" + Esc keyboard, empty state, detail pages, mobile 375px (no page overflow on 9 page types), light/dark contrast, headings/labels/IDs
- [x] Server-side signals: gate3 swap routing (Zcash disabled), brave-variations studies (none apply to Chromium 155 builds); NU7 readiness (Brave fork lacks final branch ID)
- [x] Capability prerequisites (no cell more available than its prerequisite)

## 4. Tests & verification
- [x] Unit tests (44): parsers, HTTP failures, relevance/privacy, relations/status, capabilities (+prerequisites), events/history (+rules version, retractions), orchestrator outage/recovery, source checks, evidence
- [x] Cross-checked 158 live claims against primary sources (20 verifier batches + independent recheck of every flag): 129 correct first pass; 27 confirmed problems → all addressed (iOS build via release-notes issue, Unshield/Shield mapping, memos need Ironwood, testnet/bridge on iOS, branch-name links, comment duplicates, feature-branch carriers, unknown-not-absent build presence, since-version prerequisites, wording) except fixes that land via unlinked refactors (#53219, #53223) — undetectable; documented on item pages
- [x] Fault-injection run (isolated, local): community 503 + crates.io timeout → last-good data kept, "2 sources failing", Failed rows with errors; stale fixture → browser-computed stale banner
- [x] History integrity: found tracker-caused diff events in production; added rules-version guard + auditable retractions
- [x] 2026-10-09 audit revalidation and fixes: incompatible source schemas stay unavailable; failed derivation retains one render generation; carried service evidence ages correctly; dependency, advisory, carrier and prerelease claims preserve uncertainty; literal Markdown/C++ text cannot become evidence; study/filter and gate3 annotation boundaries remain conservative; malformed bookkeeping fails before collection; writes advance freshness only after storage; explicit removals survive carry-forward; malformed search indexes retry and keyboard selection is announced; preview stays within its output root and loopback; publication builds/scans before push and rechecks rebased data. Discarded the indented nested-list claim and the claim that undefined Python annotations always fail.
- [x] Fix verification: independent core and delivery reviews; typecheck and 609/609 tests (including frozen-data static/runtime guards and Python oracle); build from committed data, 458 pages, 13,443 internal links and 2,748 assets with no crawl findings; secret scans clean (486 publication files, 601 default files); current 435 groups, 126 capability cells, 17 advisory views and 14 crate cards unchanged; Brave keyboard search exposes result count/selection and opens the chosen page. No live source refresh, new mobile pass or actual screen-reader session in this verification.

## 5. Deploy & prove operation
- [x] Push code, enable Pages (Actions), dispatched refreshes with GITHUB_TOKEN succeed (all sources OK; ~260 requests steady state)
- [x] Observe scheduled refreshes succeed and a real upstream change appear live: [scheduled Actions run 38000363944](https://github.com/iAnonymous3000/zcash-brave-wallet-tracker/actions/runs/38000363944), recorded as `94bc91180434`, detected brave-browser#59828 on 2026-10-09 at 22:40 UTC; its observed event is published with the upstream creation time 19:30:13 UTC. Scheduled Actions run [38270342652](https://github.com/iAnonymous3000/zcash-brave-wallet-tracker/actions/runs/38270342652) also succeeded on 2026-10-12.
- [x] Direct routes load unauthenticated (200; unknown path → 404 page); secret scan in workflow (clean)
- [x] Handoff documentation prepared (2026-10-12): release-note scope and source provenance are explained, operations match the workflow's publication order and failure conditions, and scheduled-operation evidence is linked above. Changes require passing checks and review before publication; deployment and live verification are recorded in the pull request and Actions runs.
- [ ] Send the verified handoff to the Brave team; team delivery has not been sent.

## 6. Evidence and reliability follow-up

- [x] Version 18 corrects unsupported Meld, network, advisory and release-removal claims. The build can replay a matching older generation offline and publish the withdrawal ledger.
- [x] Preserve build and action provenance, compare distinct desktop targets, and separate evidence dates from verification dates. Show individual retained records and update age warnings in an open tab.
- [x] Separate deterministic checks from timing benchmarks. Verify published JSON against HTML and search destinations on both the initial build and the data-only retry. Check public generation age in a separate read-only workflow.
- [x] Keep bulk context available via exact references and filters, group related Activity entries, support paginated history and cross-page filters, minimize community excerpts and expand upstream monitoring.
- [ ] After release, compare the public generation and representative pages with the reviewed build. Check the first authenticated GitHub collection, alternate build tags, recovered issue relationships, an observed source change and a later scheduled recovery.
- [ ] Evaluate the six-hour freshness target over 14 continuous days. Aim for at least 95% of the interval within target. Review overdue periods against independent observations and report unobserved intervals separately.

## 7. Network upgrades by wallet build

- [x] Separate mainnet activation, settlement and proposals. Preserve evidence dates on historical builds.
- [x] Compare exact platform and channel builds, including separate desktop targets, across upgrades. Link results from Overview, Releases, Upstream and search.
- [x] Collect tagged wallet source and platform release notes, rotate through the archive and retry incomplete checks. Label queued builds and unmatched tags.
- [x] Check per-build decisions, links and evidence against the published HTML and JSON on every refresh.

## 8. Reliability and wallet evidence

- [x] Match exact builds across search, bookmarks, Overview and history. Preserve target selection and expose stale readings on mobile.
- [x] Apply platform defaults to testnet claims, separate inferred links from confirmed fixes, and identify draft iOS mappings.
- [x] Reject mixed or incomplete generations. Exercise interrupted writes, failed reads, contradictory notes and missing build pointers.
- [x] Separate reviewed action results from release announcements and code evidence. Export coverage by exact target and upgrade.
- [x] Prioritize current tags, retry incomplete archive reads fairly and expose the backlog. Minimize stored community text.
- [ ] Reconcile new public mainnet QA with the exact target and upgrade as it becomes available.
- [ ] Review the independent observer after a full 14-day window, including unsampled time and any delayed notifications.
