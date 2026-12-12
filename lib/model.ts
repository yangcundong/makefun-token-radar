// Sweep-7: a token launch radar built only from the sealed DefiLlama snapshot.
//
// Idea in one paragraph: protocols whose token already trades tell us what the
// market pays for a dollar of TVL, but that price falls as protocols grow, so a
// flat multiple overvalues giants and undervalues the young. Sweep-7 therefore
// fits a log-log curve (log market cap against log TVL) over every live-token
// comparable, adds a shrunk per-category residual, nudges for seven-day TVL
// momentum and chain breadth, then discounts by an empirical launch-odds
// cohort rate (how often protocols of this age and category record a token at
// all). The ranked figure is that risk-adjusted implied value. A deterministic
// holdout (every fourth comparable) measures how far off the curve lands, and
// the dashboard prints that error next to the board instead of hiding it.
//
// No protocol name is special-cased anywhere below. The same screen, curve and
// farm-plan generator run over every row.

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export const MODEL_VERSION = 'sweep-7';

// Categories that are wrappers, staking products or exchanges: a token there
// belongs to something that already trades, so they never join the board and
// never price it as comparables.
const DERIVATIVE_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Cross Chain Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);

const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];
const WRAPPER_WORD = /\b(wrapped|staked|staking)\b/i;
const VERSION_SUFFIX = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Snapshot;
  if (!Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) {
    throw new Error('snapshot is missing protocols/watchlist arrays');
  }
  return raw;
}

/** A protocol records no token and is not a derivative of one that trades. */
export function isPreToken(p: SnapshotProtocol): boolean {
  if (p.gecko_id !== null || p.symbol !== null) return false;
  if (p.category !== null && DERIVATIVE_CATEGORIES.has(p.category)) return false;
  if (WRAPPER_WORD.test(p.name) || VERSION_SUFFIX.test(p.name)) return false;
  if (EXCHANGE_PREFIXES.some((prefix) => p.name.startsWith(prefix))) return false;
  return p.tvl_usd > 0;
}

/** A live-token protocol usable to price the board. */
function isComparable(p: SnapshotProtocol): boolean {
  if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) return false;
  if (p.category !== null && DERIVATIVE_CATEGORIES.has(p.category)) return false;
  const ratio = p.mcap_usd / p.tvl_usd;
  return ratio >= 0.005 && ratio <= 20;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

interface Curve {
  intercept: number;
  slope: number;
  categoryEffect: Map<string, number>;
  categoryComps: Map<string, number>;
}

/** Ordinary least squares on log TVL -> log market cap, plus category residuals. */
function fitCurve(comps: SnapshotProtocol[]): Curve {
  const xs = comps.map((p) => Math.log(p.tvl_usd));
  const ys = comps.map((p) => Math.log(p.mcap_usd!));
  const meanX = xs.reduce((a, b) => a + b, 0) / xs.length;
  const meanY = ys.reduce((a, b) => a + b, 0) / ys.length;
  let covariance = 0;
  let variance = 0;
  for (let i = 0; i < xs.length; i++) {
    covariance += (xs[i]! - meanX) * (ys[i]! - meanY);
    variance += (xs[i]! - meanX) ** 2;
  }
  const slope = variance === 0 ? 0.5 : covariance / variance;
  const intercept = meanY - slope * meanX;

  // Per-category median residual, shrunk toward zero by sample size so a
  // category with two loud comparables cannot drag the whole board.
  const residuals = new Map<string, number[]>();
  comps.forEach((p, i) => {
    const key = p.category ?? 'Uncategorised';
    const list = residuals.get(key) ?? [];
    list.push(ys[i]! - (intercept + slope * xs[i]!));
    residuals.set(key, list);
  });
  const categoryEffect = new Map<string, number>();
  const categoryComps = new Map<string, number>();
  for (const [key, list] of residuals) {
    const shrink = list.length / (list.length + 6);
    categoryEffect.set(key, clamp(median(list) * shrink, -0.9, 0.9));
    categoryComps.set(key, list.length);
  }
  return { intercept, slope, categoryEffect, categoryComps };
}

function curveValue(curve: Curve, p: SnapshotProtocol): number {
  const effect = curve.categoryEffect.get(p.category ?? 'Uncategorised') ?? 0;
  return Math.exp(curve.intercept + curve.slope * Math.log(p.tvl_usd) + effect);
}

/** Deterministic holdout: fit on three of four comparables, price the fourth. */
function validate(comps: SnapshotProtocol[]): { medianFactorError: number; withinThreeX: number; holdout: number } {
  const train = comps.filter((_, i) => i % 4 !== 3);
  const test = comps.filter((_, i) => i % 4 === 3);
  const curve = fitCurve(train);
  const factors = test.map((p) => {
    const predicted = curveValue(curve, p);
    const ratio = predicted / p.mcap_usd!;
    return Math.max(ratio, 1 / ratio);
  });
  return {
    medianFactorError: Math.round(median(factors) * 100) / 100,
    withinThreeX: Math.round((factors.filter((f) => f <= 3).length / factors.length) * 1000) / 10,
    holdout: test.length,
  };
}

const AGE_BUCKETS: Array<[number, string]> = [
  [180, 'under 6 months'],
  [365, '6-12 months'],
  [730, '1-2 years'],
  [1095, '2-3 years'],
  [Number.POSITIVE_INFINITY, 'over 3 years'],
];

function ageDays(p: SnapshotProtocol, asOf: string): number | null {
  if (p.listed_at === null) return null;
  const days = Math.floor((Date.parse(asOf) - Date.parse(p.listed_at)) / 86_400_000);
  return Number.isFinite(days) ? Math.max(0, days) : null;
}

function bucketIndex(days: number): number {
  return AGE_BUCKETS.findIndex(([limit]) => days < limit);
}

/**
 * Empirical launch odds: among dated, non-derivative protocols, the share that
 * already record a token, by age bucket, blended with the category's own share
 * (shrunk). This is a cohort rate, never a launch date prediction.
 */
function launchOddsTable(snapshot: Snapshot): {
  byBucket: number[];
  byCategory: Map<string, { rate: number; n: number }>;
  cohort: number;
} {
  const cohort = snapshot.protocols.filter(
    (p) => p.listed_at !== null && !(p.category !== null && DERIVATIVE_CATEGORIES.has(p.category)),
  );
  const bucketTotals = AGE_BUCKETS.map(() => 0);
  const bucketLaunched = AGE_BUCKETS.map(() => 0);
  const categoryTotals = new Map<string, number>();
  const categoryLaunched = new Map<string, number>();
  for (const p of cohort) {
    const days = ageDays(p, snapshot.as_of);
    if (days === null) continue;
    const launched = p.gecko_id !== null || p.symbol !== null;
    const bucket = bucketIndex(days);
    bucketTotals[bucket]! += 1;
    if (launched) bucketLaunched[bucket]! += 1;
    const key = p.category ?? 'Uncategorised';
    categoryTotals.set(key, (categoryTotals.get(key) ?? 0) + 1);
    if (launched) categoryLaunched.set(key, (categoryLaunched.get(key) ?? 0) + 1);
  }
  const byBucket = bucketTotals.map((total, i) => (total === 0 ? 0.4 : bucketLaunched[i]! / total));
  const byCategory = new Map<string, { rate: number; n: number }>();
  for (const [key, total] of categoryTotals) {
    byCategory.set(key, { rate: (categoryLaunched.get(key) ?? 0) / total, n: total });
  }
  return { byBucket, byCategory, cohort: cohort.length };
}

function launchOdds(
  p: SnapshotProtocol,
  days: number | null,
  table: ReturnType<typeof launchOddsTable>,
): number {
  const bucketRate = days === null ? 0.4 : table.byBucket[bucketIndex(days)]!;
  const category = table.byCategory.get(p.category ?? 'Uncategorised');
  if (!category || category.n < 4) return clamp(bucketRate, 0.05, 0.95);
  const weight = category.n / (category.n + 12);
  return clamp(bucketRate * (1 - weight) + category.rate * weight, 0.05, 0.95);
}

// ---------------------------------------------------------------------------
// Farm plans. One playbook per category family; every step carries a cost and
// a time so a reader can budget before touching a wallet.
// ---------------------------------------------------------------------------

const PLAYBOOKS: Record<string, { action: string; position: string; cadence: string }> = {
  'Risk Curators': {
    action: 'deposit into a curated vault and keep the receipt token in the same wallet',
    position: 'a single vault position, not scattered dust across curators',
    cadence: 'check the vault allocation weekly and rebalance only if the curator rotates markets',
  },
  Dexs: {
    action: 'provide liquidity to a liquid pair and route a few real swaps through the pool',
    position: 'one LP position sized so impermanent loss stays a tuition fee, not a wound',
    cadence: 'swap once a week and claim any fee or points balance monthly',
  },
  Lending: {
    action: 'supply a blue-chip asset, borrow a small amount against it, then repay in full',
    position: 'collateral at a loan-to-value under 40 percent so liquidation stays theoretical',
    cadence: 'repeat the supply-borrow-repay loop monthly and watch the health factor weekly',
  },
  RWA: {
    action: 'buy the smallest eligible real-world-asset tranche your jurisdiction allows',
    position: 'the minimum tranche first; scale only after the first yield payout lands',
    cadence: 'verify payout and reserve reports monthly and keep the KYC documents current',
  },
  Yield: {
    action: 'deposit into the flagship yield vault and leave the position untouched to age',
    position: 'one vault deposit rather than chasing every boosted pool',
    cadence: 'compound or claim monthly and compare the realised rate with the advertised one',
  },
  Derivatives: {
    action: 'open a small hedged perpetual position and close it after a day of real volume',
    position: 'margin you can lose entirely, with the hedge leg on a venue you already trust',
    cadence: 'trade a small notional weekly; volume history usually matters more than one big print',
  },
  CDP: {
    action: 'mint a modest amount of the stablecoin against over-collateralised collateral',
    position: 'collateral ratio above 200 percent so a bad week cannot liquidate you',
    cadence: 'top up collateral monthly and repay a slice quarterly to show a living position',
  },
  'Onchain Capital Allocator': {
    action: 'allocate into the allocator strategy vault and hold the share token',
    position: 'a single strategy allocation, reviewed against its stated mandate',
    cadence: 'read the monthly allocation report and exit if the mandate drifts',
  },
};

const DEFAULT_PLAYBOOK = {
  action: 'use the core product with real funds at the smallest sensible size',
  position: 'one clean position that a snapshot would actually count',
  cadence: 'repeat the core action monthly so the activity history is not a single day',
};

function gasBand(chain: string): string {
  if (chain === 'Ethereum') return 'about $4-$25 of gas per transaction at normal congestion';
  if (chain === 'Solana' || chain === 'Tron') return 'under $0.05 of network fees per transaction';
  if (chain === 'Bitcoin') return 'about $1-$15 of miner fees depending on mempool pressure';
  return 'about $0.05-$1.50 of gas per transaction on this chain';
}

function testCapital(tvl: number): number {
  // Big enough to register, small enough to survive being wrong.
  const raw = clamp(tvl / 250_000, 150, 2_500);
  return Math.round(raw / 50) * 50;
}

export function farmSteps(p: SnapshotProtocol, odds: number, verdict: string): string[] {
  const play = PLAYBOOKS[p.category ?? ''] ?? DEFAULT_PLAYBOOK;
  const chain = p.chains[0] ?? 'its main chain';
  const capital = testCapital(p.tvl_usd);
  const gas = gasBand(chain);
  const chainNote =
    p.chains.length > 1
      ? `It runs on ${p.chains.length} chains (${p.chains.slice(0, 3).join(', ')}${p.chains.length > 3 ? ', ...' : ''}); start on ${chain} where its TVL is deepest.`
      : `It runs only on ${chain}, so there is no cheaper chain to hide on.`;
  return [
    `Verify first (15 minutes, $0): find ${p.name} through its official site and docs, confirm no token or points programme is already announced, and bookmark the real domain. The snapshot records no token; that is not proof none exists.`,
    `Set up a clean wallet on ${chain} (10 minutes, ${gas}): use a fresh address you control, fund it from an exchange withdrawal, and never sign from a wallet holding your main savings. ${chainNote}`,
    `Take the position (30-60 minutes, about $${capital} of test capital plus gas): ${play.action}. Keep ${play.position}.`,
    `Age the position (5 minutes a week): ${play.cadence}. A position that survives several snapshots is worth more than a same-day deposit.`,
    `Track the signal (10 minutes a month, $0): watch TVL, governance forums and hiring for token hints. Cohort launch odds here are about ${Math.round(odds * 100)} percent, so treat this as a ${verdict === 'FARM' ? 'working position' : 'watchlist position'}, not a promise.`,
    `Guard the downside (ongoing, $0): exit or halve the position if TVL falls 30 percent in a month, audits lapse, or the team goes silent for a quarter. Cap total farm capital across all protocols at money you can lose.`,
    `If a token launches (30 minutes, gas only): claim only from the official domain you bookmarked, check the contract address in two places, and decide your sell ladder before the claim window opens, not during it.`,
  ];
}

// ---------------------------------------------------------------------------

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  on_watchlist: boolean;
  implied_value_usd: number;
  gross_value_usd: number;
  launch_odds: number;
  verdict: 'FARM' | 'WATCH' | 'PASS';
  confidence: 'A' | 'B' | 'C';
  farm_hours: number;
  expected_per_hour_usd: number;
  model: {
    curve_value_usd: number;
    category_effect: number;
    category_comps: number;
    momentum_multiplier: number;
    breadth_multiplier: number;
  };
  farm_steps: string[];
}

export interface Radar {
  model_version: string;
  as_of: string;
  source: string;
  floor_usd: number;
  universe: number;
  watchlist_size: number;
  board_size: number;
  comparables: number;
  curve: { intercept: number; slope: number };
  validation: { medianFactorError: number; withinThreeX: number; holdout: number };
  odds_by_bucket: Array<{ label: string; rate: number }>;
  cohort: number;
  rows: BoardRow[];
  live: Array<{ name: string; category: string | null; tvl_usd: number; mcap_usd: number; multiple: number }>;
  categories: string[];
  chains: string[];
}

export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: Radar } {
  const comps = snapshot.protocols.filter(isComparable);
  const curve = fitCurve(comps);
  const oddsTable = launchOddsTable(snapshot);
  const watchlist = new Set(snapshot.watchlist);

  const scored = snapshot.protocols.filter(isPreToken).map((p) => {
    const days = ageDays(p, snapshot.as_of);
    const base = curveValue(curve, p);
    const momentum = p.change_7d === null ? 1 : 1 + (clamp(p.change_7d, -40, 60) / 100) * 0.35;
    const breadth = 1 + 0.03 * Math.min(Math.max(p.chains.length - 1, 0), 6);
    const gross = base * momentum * breadth;
    const odds = launchOdds(p, days, oddsTable);
    const expected = gross * odds;
    const categoryComps = curve.categoryComps.get(p.category ?? 'Uncategorised') ?? 0;
    const confidence: BoardRow['confidence'] =
      categoryComps >= 6 && days !== null && p.change_7d !== null
        ? 'A'
        : categoryComps >= 2 && days !== null
          ? 'B'
          : 'C';
    const farmHours = 6 + Math.min(p.chains.length, 4);
    return { p, days, base, momentum, breadth, gross, odds, expected, categoryComps, confidence, farmHours };
  });

  scored.sort((a, b) => b.expected - a.expected || b.p.tvl_usd - a.p.tvl_usd);

  const perHourValues = scored.map((s) => s.expected / s.farmHours).sort((a, b) => a - b);
  const perHourMedian = median(perHourValues);
  const perHourTopQuartile = perHourValues[Math.floor(perHourValues.length * 0.75)]!;
  const board: BoardRow[] = scored.map((s, index) => {
    const perHour = s.expected / s.farmHours;
    const verdict: BoardRow['verdict'] =
      s.odds >= 0.45 && perHour >= perHourMedian
        ? 'FARM'
        : s.odds >= 0.28 || perHour >= perHourTopQuartile
          ? 'WATCH'
          : 'PASS';
    return {
      rank: index + 1,
      slug: s.p.slug,
      name: s.p.name,
      category: s.p.category,
      chains: s.p.chains,
      tvl_usd: s.p.tvl_usd,
      change_7d: s.p.change_7d,
      listed_at: s.p.listed_at,
      age_days: s.days,
      on_watchlist: watchlist.has(s.p.slug),
      implied_value_usd: Math.max(1, Math.round(s.expected)),
      gross_value_usd: Math.round(s.gross),
      launch_odds: Math.round(s.odds * 1000) / 1000,
      verdict,
      confidence: s.confidence,
      farm_hours: s.farmHours,
      expected_per_hour_usd: Math.round(perHour),
      model: {
        curve_value_usd: Math.round(s.base),
        category_effect: Math.round((curve.categoryEffect.get(s.p.category ?? 'Uncategorised') ?? 0) * 1000) / 1000,
        category_comps: s.categoryComps,
        momentum_multiplier: Math.round(s.momentum * 1000) / 1000,
        breadth_multiplier: Math.round(s.breadth * 1000) / 1000,
      },
      farm_steps: farmSteps(s.p, s.odds, verdict),
    };
  });

  // The gate needs implied value to never rise as rank ascends; rounding can
  // tie neighbours but never invert them because expected is already sorted.
  const live = comps
    .map((p) => ({
      name: p.name,
      category: p.category,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd!,
      multiple: Math.round((p.mcap_usd! / p.tvl_usd) * 1000) / 1000,
    }))
    .sort((a, b) => b.mcap_usd - a.mcap_usd)
    .slice(0, 24);

  const radar: Radar = {
    model_version: MODEL_VERSION,
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    universe: snapshot.protocols.length,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    comparables: comps.length,
    curve: {
      intercept: Math.round(curve.intercept * 1000) / 1000,
      slope: Math.round(curve.slope * 1000) / 1000,
    },
    validation: validate(comps),
    odds_by_bucket: AGE_BUCKETS.map(([, label], i) => ({
      label,
      rate: Math.round(oddsTable.byBucket[i]! * 1000) / 1000,
    })),
    cohort: oddsTable.cohort,
    rows: board,
    live,
    categories: [...new Set(board.map((r) => r.category ?? 'Uncategorised'))].sort(),
    chains: [...new Set(board.flatMap((r) => r.chains))].sort(),
  };
  return { board, radar };
}

/** The gate's shape, checked before anything is written. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100) return `board holds ${board.length} rows, under the 100-row floor`;
  const slugs = new Set(board.map((r) => r.slug));
  if (slugs.size !== board.length) return 'a slug appears twice';
  for (const slug of snapshot.watchlist) {
    if (!slugs.has(slug)) return `watchlist protocol ${slug} is missing from the board`;
  }
  for (let i = 1; i < board.length; i++) {
    if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) {
      return `implied value rises at rank ${i + 1}`;
    }
  }
  for (const row of board) {
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) return `${row.slug} farm plan length`;
    for (const step of row.farm_steps) {
      if (step.trim().length < 20 || step.trim().length > 600) return `${row.slug} farm step length`;
    }
  }
  return null;
}

export function dataScript(radar: Radar): string {
  return `window.RADAR = ${JSON.stringify(radar)};\n`;
}
