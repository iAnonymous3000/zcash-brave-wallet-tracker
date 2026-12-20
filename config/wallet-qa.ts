import type { DESKTOP_OS } from '../src/lib/desktop-targets.ts';
import type { Channel } from '../src/lib/types.ts';

// Keep independent observations separate. A submitted send can expire before it is mined.
export const WALLET_ACTIONS = {
  'send-transparent': 'Transparent send submitted',
  'confirm-transparent': 'Transparent send mined',
  'send-shielded': 'Shielded send submitted',
  'confirm-shielded': 'Shielded send mined',
  'send-tu': 'Send to a tu address submitted',
  'confirm-tu': 'Send to a tu address mined',
  'receive-transparent': 'Transparent funds received',
  'receive-shielded': 'Shielded funds received',
  scan: 'Balance scanned',
  restore: 'Wallet restored',
  shield: 'Transparent funds shielded',
  unshield: 'Funds unshielded',
  migrate: 'Orchard to Ironwood migration completed',
} as const;
export type WalletAction = keyof typeof WALLET_ACTIONS;
export type WalletQa = {
  channel: Channel;
  tag: string;
  network: 'mainnet';
  nu: string;
  action: WalletAction;
  result: 'pass' | 'fail';
  testedAt: string;
  reviewedAt: string;
  url: string;
  scope: string;
} & (
  | { platform: 'desktop'; target: typeof DESKTOP_OS[number] }
  | { platform: 'android'; target: 'android' }
  | { platform: 'ios'; target: 'ios' }
);

// Manually reviewed public Brave QA comments only. Require explicit upgrade, build,
// target, actual test time and outcome. Describe relevant prerequisites and receiver
// or pool in scope. Never copy wallet identifiers. Labels and mocks do not qualify.
export const WALLET_QA: readonly WalletQa[] = [];
