// Compatibility belongs to an exact platform, release channel and tag.
// A network event or the version of a dependency alone cannot establish wallet behavior.
import type { Channel, Platform } from './types.ts';

export type NuVerdict = 'announced' | 'unsupported' | 'partial' | 'conflict' | 'unknown';
export const NU_LABELS: Record<NuVerdict, string> = {
  announced: 'Support announced', unsupported: 'Reported unsupported',
  partial: 'Limited evidence', conflict: 'Conflicting evidence', unknown: 'Unverified',
};
export interface WalletProof {
  label: string;
  url: string;
  checkedAt: string | null;
}
export interface WalletDecision {
  nu: string;
  status: NuVerdict;
  reason: string;
  detail?: string;
  evidence: WalletProof[];
}
export interface WalletBuild {
  id: string;
  platform: Platform;
  channel: Channel;
  version: string | null;
  tag: string | null;
  targets: string[];
  source: string | null;
  basis: string;
  retained: boolean;
  retainedSince?: string;
  /** Observed limitations of this exact tag, including older source layouts. */
  gaps?: string[];
  /** GitHub's package classification, independent of the channel name. */
  prerelease?: boolean;
  /** An archived source check or retry is scheduled. */
  pending?: boolean;
  retrying?: boolean;
  checkedAt: string | null;
  protocol?: { names: string[]; url: string; checkedAt: string };
  decisions: WalletDecision[];
}
export interface WalletCompatibility {
  current: WalletBuild[];
  history: WalletBuild[];
  focus: string | null;
  upgrades: string[];
  pendingTags: number;
  unmappedTags: string[];
}
export const walletId = (platform: Platform, channel: Channel, version: string | null) =>
  'nu-' + platform + '-' + channel + '-' + (version ?? 'unknown').replaceAll('.', '-');
export const walletPath = (b: Pick<WalletBuild, 'platform' | 'channel' | 'id'>, historical = false) =>
  'compatibility/' + (historical ? b.platform + '/' + b.channel + '/' : '') + '#' + b.id;
