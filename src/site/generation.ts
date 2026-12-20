import { sanitizeCommunityHistory, sanitizeCommunityTopics } from '../lib/community-privacy.ts';
import { deriveSnapshot, SOURCE_SCHEMAS, type SiteData } from '../derive/index.ts';
import { DERIVE_RULES_VERSION, type Snapshot } from '../derive/changes.ts';
import type { ChangeEvent, SourceEnvelope } from '../lib/types.ts';
import { dataPath, readJson } from '../lib/store.ts';

/**
 * Render a committed generation under updated rules without contacting upstream, persisting
 * local evidence, or claiming a fresh observation. Current generations always use the embedded
 * render inputs. Older pre-snapshot builds retain build.ts's guarded legacy loader.
 */
export function renderGeneration(site: SiteData, events: ChangeEvent[]): { site: SiteData; events: ChangeEvent[] } {
  if (site.renderInputs && events.some(e => !(Date.parse(e.detectedAt) <= Date.parse(site.generatedAt)))) {
    throw new Error('Activity records have invalid detection times or postdate the stored generation.');
  }
  if (site.rulesVersion === DERIVE_RULES_VERSION || !site.renderInputs) {
    const community = sanitizeCommunityTopics(site.community);
    return { site: { ...site, community }, events: sanitizeCommunityHistory(events, community) };
  }
  const snapshot = readJson<Snapshot | null>(dataPath('derived', 'snapshot.json'), null);
  if (!snapshot || snapshot.at !== site.generatedAt || !Number.isFinite(Date.parse(site.generatedAt))) {
    throw new Error('Cannot re-evaluate older rules without their matching snapshot. The previous build has been preserved.');
  }
  if (snapshot.rulesVersion && snapshot.rulesVersion > DERIVE_RULES_VERSION) {
    throw new Error('This build predates the rules used for the snapshot. Use matching or newer tracker code.');
  }
  if (site.rulesVersion != null && site.rulesVersion !== snapshot.rulesVersion) {
    throw new Error('Cannot replay different rules revisions for site and snapshot.');
  }
  // On a failed refresh some envelopes may already belong to the next generation. Never
  // silently combine those inputs with the old snapshot, status timestamps or change log.
  const status = Object.fromEntries(site.sources.map((s) => [s.id, s]));
  const replay = deriveSnapshot({
    now: site.generatedAt, trigger: 'replay', status,
    get<T>(id: string) {
      const env = readJson<SourceEnvelope<T> | null>(dataPath('sources', id + '.json'), null);
      if (!env && !status[id]?.lastSuccessAt) return null;
      if (env && env.schema !== SOURCE_SCHEMAS.get(id)) {
        throw new Error('Incompatible cached schema for ' + id + '. A successful refresh is required before replay.');
      }
      if (!env?.retrievedAt || env.sourceId !== id || !Number.isFinite(Date.parse(env.retrievedAt)) ||
          Date.parse(env.retrievedAt) > Date.parse(site.generatedAt) ||
          (status[id]?.lastSuccessAt && Date.parse(env.retrievedAt) < Date.parse(status[id].lastSuccessAt!))) {
        throw new Error('Cannot replay a mismatched source generation for ' + id + '. A successful refresh is required.');
      }
      return env;
    },
  }, snapshot, events);
  replay.site.mode = site.mode;
  return { site: replay.site, events: sanitizeCommunityHistory(replay.events, replay.site.community) };
}
