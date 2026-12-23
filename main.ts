// Clean channel breakout bot for hourly Solana bars.
//
// Idea: in a 72 hour final window, a fresh break of the prior day's high is
// the cleanest evidence that buyers are actually in control of a name. This
// bot only pays full size for that evidence. Every four hours it looks for
// symbols closing at or above their trailing 18 hour high with a positive
// 24 hour return, ranks them by breakout strength per unit of hourly noise,
// and holds at most four, sized inversely to volatility under the weight
// cap. Breadth sets total exposure: one breakout is a probe, four or more
// is a market. With no breakout at all it keeps a smaller stake in the two
// strongest positive trends, and otherwise sits in cash rather than riding
// a broad slide just to match buy and hold.
//
// Mechanics that matter here: orders decided on bar k fill at bar k+1 open,
// and a sell's proceeds cannot fund a buy in the same reply, so rotation is
// two step. Overweight positions are trimmed on the decision bar and the
// stored targets are bought on the next bar. A 4% of equity no trade band
// keeps small target drift from churning through fees. Everything is a pure
// function of bars seen so far: no clock, no randomness, no network.

import { runBars, type OrderInput } from './vendor/makefun-bars.ts';

const REBALANCE_EVERY = 8; // bars between breakout scans; hourly churn eats fees
const CHANNEL = 18; // trailing high window, hours
const TREND = 24; // return window that must agree, hours
const MAX_HOLDINGS = 4;
const WEIGHT_CAP = 0.24; // just under the 25% cap, leaving drift room
const BAND = 0.06; // ignore target changes smaller than this share
const SLIPPAGE_BPS = 500; // bound only; modelled cost is far below this
const INITIAL_EXPOSURE = 0.45; // even spread before any history exists

interface Series {
  closes: number[];
  highs: number[];
}

const series = new Map<string, Series>();
let started = false;
let pending: Map<string, number> | null = null;

function logReturn(closes: number[], barsAgo: number): number | null {
  if (closes.length <= barsAgo) return null;
  const now = closes[closes.length - 1]!;
  const then = closes[closes.length - 1 - barsAgo]!;
  if (!(now > 0) || !(then > 0)) return null;
  return Math.log(now / then);
}

// Hourly noise: standard deviation of the last day of log returns, with bad
// prints skipped so one broken bar cannot poison the sizing.
function hourlyVol(closes: number[]): number {
  const rets: number[] = [];
  for (let i = Math.max(1, closes.length - 24); i < closes.length; i++) {
    const a = closes[i - 1]!;
    const b = closes[i]!;
    if (a > 0 && b > 0) {
      const r = Math.log(b / a);
      if (Number.isFinite(r)) rets.push(r);
    }
  }
  if (rets.length < 3) return 0.01;
  const mean = rets.reduce((s, r) => s + r, 0) / rets.length;
  const variance = rets.reduce((s, r) => s + (r - mean) * (r - mean), 0) / rets.length;
  return Math.max(Math.sqrt(variance), 0.003);
}

interface Candidate {
  symbol: string;
  score: number;
  vol: number;
  trend: number;
  breakout: boolean;
}

function scan(symbols: string[]): Candidate[] {
  const out: Candidate[] = [];
  for (const symbol of symbols) {
    const s = series.get(symbol);
    if (!s || s.closes.length < CHANNEL + 1) continue;
    const close = s.closes[s.closes.length - 1]!;
    const priorHigh = Math.max(...s.highs.slice(-CHANNEL - 1, -1));
    const trend = logReturn(s.closes, TREND) ?? logReturn(s.closes, CHANNEL) ?? 0;
    const vol = hourlyVol(s.closes);
    const breakout = close > priorHigh && trend > 0;
    // Breakout strength per unit noise, with trend agreement as a tiebreak
    // in the same units so a stale spike ranks below a fresh push.
    const score = (Math.log(close / priorHigh) + 0.5 * trend) / (vol * 4);
    out.push({ symbol, score, vol, trend, breakout });
  }
  out.sort((a, b) => b.score - a.score || (a.symbol < b.symbol ? -1 : 1));
  return out;
}

function targetWeights(symbols: string[]): Map<string, number> {
  const ranked = scan(symbols);
  const breakouts = ranked.filter((c) => c.breakout).slice(0, MAX_HOLDINGS);
  let chosen = breakouts;
  let exposure = Math.min(0.96, 0.42 + 0.18 * breakouts.length);
  if (chosen.length === 0) {
    // No fresh highs: a smaller stake in the strongest positive trends
    // keeps some upside participation without pretending it is a breakout.
    chosen = ranked.filter((c) => c.trend > 0).slice(0, 3);
    exposure = 0.55;
  }
  const targets = new Map<string, number>();
  if (chosen.length === 0) return targets;
  const inv = chosen.map((c) => 1 / c.vol);
  const total = inv.reduce((s, x) => s + x, 0);
  chosen.forEach((c, i) => {
    targets.set(c.symbol, Math.min(WEIGHT_CAP, (exposure * inv[i]!) / total));
  });
  return targets;
}

await runBars({
  onBatch(state, batch) {
    for (const bar of batch.bars) {
      const info = state.symbols.get(bar.symbol);
      if (!info) continue;
      const scale = 10 ** info.price_scale;
      let s = series.get(bar.symbol);
      if (!s) {
        s = { closes: [], highs: [] };
        series.set(bar.symbol, s);
      }
      s.closes.push(Number(bar.c) / scale);
      s.highs.push(Number(bar.h) / scale);
      if (s.closes.length > 200) {
        s.closes.splice(0, s.closes.length - 200);
        s.highs.splice(0, s.highs.length - 200);
      }
    }
    if (state.warmingUp) return [];
    const symbols = [...state.symbols.keys()].sort();
    const equity = Number(state.equity);
    if (!(equity > 0)) return [];
    const orders: OrderInput[] = [];

    const buyToTargets = (targets: Map<string, number>) => {
      let cash = Number(state.cash);
      for (const symbol of symbols) {
        const target = (targets.get(symbol) ?? 0) * equity;
        const held = state.positions.get(symbol);
        const heldValue = held ? Number(state.value(symbol, held.qty)) : 0;
        const gap = target - heldValue;
        if (gap <= BAND * equity) continue;
        const room = Number(state.weightRoom(symbol));
        const spend = Math.min(gap, cash * 0.995, room);
        if (spend < equity * 0.005) continue;
        orders.push({
          side: 'buy',
          symbol,
          notional_quote_units: BigInt(Math.floor(spend)),
          max_slippage_bps: SLIPPAGE_BPS,
        });
        cash -= spend;
      }
    };

    // Second step of a rotation: yesterday's trims have settled into cash.
    if (pending) {
      const targets = pending;
      pending = null;
      buyToTargets(targets);
      return orders;
    }

    if (!started) {
      started = true;
      const each = INITIAL_EXPOSURE / symbols.length;
      buyToTargets(new Map(symbols.map((s) => [s, each])));
      return orders;
    }

    const tradableSeq = state.seq - state.warmupBars;
    if (tradableSeq % REBALANCE_EVERY !== 0) return [];
    const targets = targetWeights(symbols);
    let trimmed = false;
    for (const symbol of symbols) {
      const held = state.positions.get(symbol);
      if (!held || held.qty === 0n) continue;
      const heldValue = Number(state.value(symbol, held.qty));
      const target = (targets.get(symbol) ?? 0) * equity;
      if (heldValue - target <= BAND * equity) continue;
      const sellValue = heldValue - target;
      const qty = (held.qty * BigInt(Math.floor(sellValue))) / BigInt(Math.max(1, Math.floor(heldValue)));
      if (qty <= 0n) continue;
      orders.push({ side: 'sell', symbol, qty, max_slippage_bps: SLIPPAGE_BPS });
      trimmed = true;
    }
    if (trimmed) {
      pending = targets;
      return orders;
    }
    buyToTargets(targets);
    return orders;
  },
});
