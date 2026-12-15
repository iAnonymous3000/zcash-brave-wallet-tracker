// Before v18 the event ledger saved only a status pair. These 11 pairs of public
// refresh commits recover all 60 original records (including later retractions).
// For each event the two statuses were checked against snapshot.json and site.json
// at the producing commit and its parent. Only exact event ids are eligible.
// Do not extend this table for new events. Their evidence travels in the snapshot.
interface ArchivePair {
  before: string;
  after: string;
  recorded: string;
  rules: number;
  /** Event id -> [feature id, earlier version, later version]. Two-part iOS versions are marketing versions. */
  cells: Record<string, [string, string, string]>;
  beforeIssue?: number;
  afterIssue?: number;
  gate3?: { id: string; before: string; after: string };
}

export const ACTIVITY_PROVENANCE: Record<string, ArchivePair> = {
  '2026-10-10T23:35:20.505Z': {
    before: '6c8a12cf7e97da04a80fdbe03d2c4c744dc23fa2', after: '6a2c96a7f87ed06c94798ba13d0609e747d03ed1',
    recorded: '2026-10-10T18:37:57.169Z', rules: 16,
    cells: {
      '490ee23727dfe87f': ['memos', '1.96.61', '1.97.56'],
      '98d87c24e75cbfb7': ['migration', '1.96.61', '1.97.56'],
      'df7fab6f6c0e8686': ['ironwood', '1.96.61', '1.97.56'],
    },
  },
  '2026-10-21T23:21:46.760Z': {
    before: 'a324338870c26c67cbf671b78bf678f5c338c3df', after: '23f99325b3913e86f6f2936ca1849a7370f71573',
    recorded: '2026-10-21T18:40:56.720Z', rules: 17,
    beforeIssue: 59758,
    cells: {
      '1affd92d13cf23c7': ['sync', '1.96.62', '1.97'],
      '1e4f70cfb842d8d5': ['addresses', '1.96.62', '1.97'],
      '2294005586c53e90': ['ironwood', '1.96.62', '1.97'],
      '3d78bc45b8f000b0': ['shielding', '1.96.62', '1.97'],
      '786ea1e9241aa092': ['migration', '1.96.62', '1.97'],
      '87a9781a6e219a28': ['testnet', '1.96.62', '1.97'],
      'a733a26f20e2bb01': ['memos', '1.96.62', '1.97'],
      'bb757e6b73692124': ['buy', '1.96.62', '1.97'],
      'df4f4d26f879051e': ['fees', '1.96.62', '1.97'],
    },
  },
  '2026-10-26T15:13:42.118Z': {
    before: '60bf841a96aa1f443f5c4198cee2646c96b70049', after: 'd40adefc9765caa8639dc9443f56379bcd8e8942',
    recorded: '2026-10-26T07:49:30.503Z', rules: 17,
    gate3: { id: 'dd1cae73a5600341', before: 'https://github.com/brave/gate3/blob/f259a2a794777ef1a4a6994b79a486ec89853993/app/api/swap/constants.py#L18', after: 'https://github.com/brave/gate3/blob/7748e701ec8b2f79842fad0a541b2a12015a7ede/app/api/swap/constants.py#L11' },
    cells: {
      '038a0f11a82af507': ['bridge', '1.97.59', '1.97.59'],
      '12116653e6e95d96': ['bridge', '1.98.47', '1.98.47'],
      '4b25f3874e6cefa1': ['bridge', '1.100.5', '1.100.5'],
      '621919fcf185d469': ['bridge', '1.98.60', '1.98.60'],
      '701ea78d75126adb': ['bridge', '1.100.7', '1.100.7'],
      'ad1526cb1e446161': ['bridge', '1.100.5', '1.100.5'],
      'd0856267c462ac41': ['bridge', '1.99.44', '1.99.44'],
      'd6126533b69b810d': ['bridge', '1.97', '1.97'],
      'ecce076341db4b7d': ['bridge', '1.98.52', '1.98.52'],
    },
  },
  '2026-10-27T20:43:20.385Z': {
    before: '4195fd550d4bd7da5bdda0005a39199e987f976b', after: '171419c4a5e749cf730836c50dfea77c988491ef',
    recorded: '2026-10-27T14:33:35.413Z', rules: 17,
    cells: {
      '0feb6085d8a16ea9': ['buy', '1.100.7', '1.100.37'],
      'c091aed2eb5e7344': ['buy', '1.100.5', '1.100.36'],
    },
  },
  '2026-10-29T19:39:48.458Z': {
    before: 'bac4faabd2dee0b7ccf78f38e0362200c462e73f', after: '53640bcba2941e78301c397d877eeed154465009',
    recorded: '2026-10-29T05:50:46.468Z', rules: 17,
    cells: {
      '32021f4146d59cf8': ['buy', '1.99.44', '1.100.44'],
      '62f3546ee9f09335': ['buy', '1.98.52', '1.100.44'],
      'd6ed0c04058514a3': ['buy', '1.99.44', '1.100.44'],
    },
  },
  '2026-10-29T23:58:27.116Z': {
    before: '53640bcba2941e78301c397d877eeed154465009', after: 'e47ddaad2e86c44f40ceb758c8a57778b90c14f4',
    recorded: '2026-10-29T19:39:48.458Z', rules: 17,
    cells: {
      '889ea449f41848af': ['buy', '1.100.5', '1.101.4'],
    },
  },
  '2026-11-14T06:25:21.564Z': {
    before: '15c6d757feeeda883cd297618ae954e6829c6fa6', after: 'f6f3df3ca0f8c5e5eed37753182399d0eca740f2',
    recorded: '2026-11-13T23:36:13.033Z', rules: 17,
    afterIssue: 61851,
    cells: {
      '0a4fe3e3ad2ff4bf': ['addresses', '1.98', '1.98.64'],
      '11d7fa5af67c3e70': ['ironwood', '1.98', '1.98.64'],
      '330431dddea02765': ['migration', '1.98', '1.98.64'],
      '41f4aaa4191f0630': ['shielding', '1.98', '1.98.64'],
      '4636b5226eda018e': ['bridge', '1.98', '1.98.64'],
      '5b79d5ac2dddc004': ['memos', '1.98', '1.98.64'],
      '9de6f65407da005d': ['testnet', '1.98', '1.98.64'],
      'cfc7e84db28745c5': ['sync', '1.98', '1.98.64'],
      'e6d2efa0c67da579': ['buy', '1.98', '1.98.64'],
      'e8240ee7935b2256': ['fees', '1.98', '1.98.64'],
    },
  },
  '2026-11-18T17:17:40.774Z': {
    before: '485c836d2f4792c6c99b5db0fabeafaa7fb9d99a', after: '307cb528adeebe118d41db8b32f996fd09cf70db',
    recorded: '2026-11-18T07:30:47.074Z', rules: 17,
    cells: {
      'c32d3ec00ddc762c': ['buy', '1.99.57', '1.100.58'],
    },
  },
  '2026-11-19T00:24:33.476Z': {
    before: '307cb528adeebe118d41db8b32f996fd09cf70db', after: '80d0733a008c5e5741f1f050e340c67ffa056915',
    recorded: '2026-11-18T17:17:40.774Z', rules: 17,
    beforeIssue: 61851,
    cells: {
      '05464c222638d312': ['buy', '1.98.64', '1.99'],
      '15a28ac0eaf3a1be': ['shielding', '1.98.64', '1.99'],
      '1d30a72b0c7d2817': ['addresses', '1.98.64', '1.99'],
      '2aee4e1e99e79f4d': ['migration', '1.98.64', '1.99'],
      '3f1c7f09aabea0d6': ['bridge', '1.98.64', '1.99'],
      '56cb56661219c893': ['sync', '1.98.64', '1.99'],
      '574031188a62aa6e': ['ironwood', '1.98.64', '1.99'],
      '645768b9178a502b': ['fees', '1.98.64', '1.99'],
      '675d84340d67ecee': ['testnet', '1.98.64', '1.99'],
      'd41f9bcc35310bdd': ['memos', '1.98.64', '1.99'],
    },
  },
  '2026-11-24T17:47:58.086Z': {
    before: '33e505b4eb42b9388202f374e58d5cf8ae675233', after: '4a11dfc30925eb8eb601dd3f5bc630489a3289bc',
    recorded: '2026-11-24T04:50:25.267Z', rules: 17,
    cells: {
      'd1f78c3ba068df37': ['buy', '1.99.57', '1.100.58'],
    },
  },
  '2026-12-11T05:53:54.465Z': {
    before: '7366d9ca0db0c71281a53589518cf658cfa91f28', after: '925adbee10ec8c81e901cc6c5f8b6cf8caa952e4',
    recorded: '2026-12-10T10:25:43.908Z', rules: 17,
    afterIssue: 62702,
    cells: {
      '03e27c711869aaa2': ['buy', '1.100', '1.100.61'],
      '132bda372eb2c6c8': ['addresses', '1.100', '1.100.61'],
      '152f106a5f57ba55': ['bridge', '1.100', '1.100.61'],
      '1e80f0b24c95d3fa': ['shielding', '1.100', '1.100.61'],
      '1f3b44b794dc89b7': ['testnet', '1.100', '1.100.61'],
      'c1791ee69480a133': ['fees', '1.100', '1.100.61'],
      'ed14522fb980b9be': ['migration', '1.100', '1.100.61'],
      'f0da830a87a35511': ['sync', '1.100', '1.100.61'],
      'f82d2c8ed8aaa660': ['ironwood', '1.100', '1.100.61'],
      'ff21daf6452b3e3a': ['memos', '1.100', '1.100.61'],
    },
  },
};
