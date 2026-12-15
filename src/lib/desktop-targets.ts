import type { ChannelVersion } from './types.ts';
import { compareVersions } from './util.ts';

export const DESKTOP_OS = ['windows-x64', 'windows-x86', 'windows-arm64', 'macos-x64', 'macos-arm64', 'linux-x64', 'linux-arm64'] as const;
const labels: Record<string, string> = { windows: 'Windows', macos: 'macOS', linux: 'Linux' };

export interface DesktopTarget {
  os: string;
  label: string;
  version: string;
  url: string;
  carried: boolean;
}

/** Distinct published targets. A retired pointer's last known value is not a current build. */
export function desktopTargets(c: ChannelVersion): DesktopTarget[] {
  if (c.platform !== 'desktop') return [];
  return DESKTOP_OS.flatMap((os) => {
    const key = `${c.channel}-${os}`;
    const version = c.detail?.[key];
    if (!version || !/^\d+\.\d+\.\d+$/.test(version) || c.notPublishedPointers?.includes(key) || c.unavailablePointers?.includes(key)) return [];
    const [system, arch] = os.split('-');
    return [{ os, label: `${labels[system]} ${arch}`, version, url: `https://versions.brave.com/latest/${key}.version`, carried: Object.hasOwn(c.carriedPointers ?? {}, key) }];
  });
}

/** Keep the regular channel cell first for backward compatibility. Enrich the set of checked
 * builds with every other distinct desktop version without making one request per CPU. */
export function expandBuildTargets(current: ChannelVersion[]): ChannelVersion[] {
  return current.flatMap((c) => {
    const targets = desktopTargets(c);
    const others = [...new Set(targets.map((t) => t.version))].filter((v) => v !== c.version).sort(compareVersions);
    return [c, ...others.map((version) => {
      const same = targets.filter((t) => t.version === version);
      const first = same.find((t) => !t.carried) ?? same[0];
      return {
        channel: c.channel, platform: c.platform, version, tag: `v${version}`, publishedAt: null,
        basis: same.map((t) => t.label + (t.carried ? ' (last known)' : '')).join(', '), url: first.url,
      };
    })];
  });
}

export function desktopLines(current: ChannelVersion[]): Record<string, string> {
  const byLine = new Map<string, Set<string>>();
  for (const c of expandBuildTargets(current)) {
    if (c.platform !== 'desktop') continue;
    const line = c.version.split('.').slice(0, 2).join('.');
    const channels = byLine.get(line) ?? new Set<string>();
    channels.add({ release: 'Release', beta: 'Beta', nightly: 'Nightly' }[c.channel]);
    byLine.set(line, channels);
  }
  return Object.fromEntries([...byLine].map(([line, channels]) => [line, [...channels].join(' / ')]));
}
