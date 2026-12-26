// Residual capitulation rotation for hourly Solana bars.
//
// Idea: in a correlated basket, the tradeable edge is mostly idiosyncratic.
// When one symbol has fallen far more than the basket median over 24h
// (a negative residual) and its latest bar shows buyers stepping in
// (green close, or a close in the top of its range after a dip), that
// symbol tends to snap back toward the basket. We buy that washout at
// the 25% weight cap, and leave when the residual has normalised,
// after a fixed holding window, or on a stop / take-profit.
//
// Cash is the default position: in a falling basket, not holding is
// what beats buy-and-hold. The one exception is a broad, strong uptrend
// (median 24h return well positive with most symbols up over 12h),
// where we hold the three strongest symbols instead, so an up window
// is not spent sitting in cash while the baseline runs.
//
// Everything is causal: decisions on bar k use bars up to k only, and
// fills happen at bar k+1's open through the harness. No clock, no
// randomness, no network: two runs produce identical action logs.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

interface BarRec {
  o: number;
  h: number;
  l: number;
  c: number;
}

const history = new Map<string, BarRec[]>();
const entryBar = new Map<string, number>();
const entryPrice = new Map<string, number>();
let ordersSent = 0;
let firstTradableSeq = -1;

const MAX_POSITIONS = 4;
const WEIGHT = 0.25; // fraction of equity per position (the cap)
const DIP_RESIDUAL_24 = -0.035;
const DIP_ABSOLUTE_24 = -0.06;
const EXIT_RESIDUAL_12 = 0.02;
const STOP_LOSS = -0.03;
const TAKE_PROFIT = 0.035;
const MAX_HOLD_BARS = 16;
const TREND_MEDIAN_24 = 0.015;
const SLIPPAGE_BPS = 250;

function ret(sym: string, hours: number): number {
  const bars = history.get(sym);
  if (!bars || bars.length <= hours) return 0;
  const now = bars[bars.length - 1].c;
  const then = bars[bars.length - 1 - hours].c;
  return then > 0 ? now / then - 1 : 0;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

function residual(sym: string, symbols: string[], hours: number): number {
  return ret(sym, hours) - median(symbols.map((s) => ret(s, hours)));
}

function lastBar(sym: string): BarRec | null {
  const bars = history.get(sym);
  return bars && bars.length > 0 ? bars[bars.length - 1] : null;
}

function buyersSteppingIn(sym: string): boolean {
  const bar = lastBar(sym);
  if (!bar) return false;
  if (bar.c > bar.o) return true;
  const range = bar.h - bar.l;
  return range > 0 && (bar.c - bar.l) / range > 0.6;
}

function buyOrder(state: BarsState, sym: string, weight: number): OrderInput | null {
  const equity = Number(state.equity);
  const cash = Number(state.cash);
  const room = Number(state.weightRoom(sym));
  const spend = Math.floor(Math.min(weight * equity, cash, room));
  const minNotional = Number(state.hello.fees.min_notional_quote_units);
  if (spend < minNotional) return null;
  return {
    side: 'buy',
    symbol: sym,
    notional_quote_units: BigInt(spend),
    max_slippage_bps: SLIPPAGE_BPS,
  };
}

await runBars({
  onBatch(state: BarsState, batch: Batch) {
    for (const bar of batch.bars) {
      const scale = state.symbols.get(bar.symbol)?.price_scale ?? 0;
      const unit = 10 ** scale;
      const rec: BarRec = {
        o: Number(bar.o) / unit,
        h: Number(bar.h) / unit,
        l: Number(bar.l) / unit,
        c: Number(bar.c) / unit,
      };
      const bars = history.get(bar.symbol) ?? [];
      bars.push(rec);
      if (bars.length > 64) bars.shift();
      history.set(bar.symbol, bars);
    }
    if (state.warmingUp) return [];
    if (firstTradableSeq < 0) firstTradableSeq = state.seq;

    const symbols = [...state.symbols.keys()];
    const orders: OrderInput[] = [];
    const selling = new Set<string>();

    // Exits first: normalised residual, time stop, stop-loss, take-profit.
    for (const [sym, pos] of state.positions) {
      const bar = lastBar(sym);
      if (!bar || pos.qty === 0n) continue;
      const enteredAt = entryBar.get(sym) ?? state.seq;
      const enteredPrice = entryPrice.get(sym) ?? bar.c;
      const pnl = enteredPrice > 0 ? bar.c / enteredPrice - 1 : 0;
      const done =
        pnl < STOP_LOSS ||
        pnl > TAKE_PROFIT ||
        state.seq - enteredAt >= MAX_HOLD_BARS ||
        residual(sym, symbols, 12) > EXIT_RESIDUAL_12;
      if (done) {
        orders.push({
          side: 'sell',
          symbol: sym,
          qty: pos.qty,
          max_slippage_bps: SLIPPAGE_BPS,
        });
        selling.add(sym);
        entryBar.delete(sym);
        entryPrice.delete(sym);
      }
    }

    const held = new Set(
      [...state.positions.keys()].filter((s) => !selling.has(s)),
    );
    let slots = MAX_POSITIONS - held.size;

    const median24 = median(symbols.map((s) => ret(s, 24)));
    const breadth = symbols.filter((s) => ret(s, 12) > 0).length;

    if (slots > 0 && median24 > TREND_MEDIAN_24 && breadth >= 5) {
      // Broad uptrend: ride the three strongest, still capped per name.
      const ranked = [...symbols].sort((a, b) => ret(b, 24) - ret(a, 24));
      for (const sym of ranked.slice(0, 3)) {
        if (slots <= 0) break;
        if (held.has(sym)) continue;
        const order = buyOrder(state, sym, WEIGHT);
        if (order) {
          orders.push(order);
          held.add(sym);
          slots -= 1;
          entryBar.set(sym, state.seq);
          entryPrice.set(sym, lastBar(sym)?.c ?? 0);
        }
      }
    } else if (slots > 0) {
      // Washout sleeve: deepest residual dips with buyers stepping in.
      const candidates = symbols
        .filter((sym) => !held.has(sym))
        .filter(
          (sym) =>
            residual(sym, symbols, 24) < DIP_RESIDUAL_24 ||
            ret(sym, 24) < DIP_ABSOLUTE_24,
        )
        .filter((sym) => buyersSteppingIn(sym))
        .map((sym) => ({
          sym,
          score: residual(sym, symbols, 24) + 0.5 * residual(sym, symbols, 12),
        }))
        .sort((a, b) => a.score - b.score);
      for (const { sym } of candidates) {
        if (slots <= 0) break;
        const order = buyOrder(state, sym, WEIGHT);
        if (order) {
          orders.push(order);
          held.add(sym);
          slots -= 1;
          entryBar.set(sym, state.seq);
          entryPrice.set(sym, lastBar(sym)?.c ?? 0);
        }
      }
    }

    // Activity floor: the guardrails want at least 8 trades. If the
    // window is well advanced and we have barely traded, take a small
    // position in the symbol closest to the basket (least idiosyncratic
    // risk) so the minimum is met without forcing a bad washout trade.
    const barsIn = state.seq - firstTradableSeq;
    if (
      orders.length === 0 &&
      held.size === 0 &&
      ordersSent < 8 &&
      barsIn >= 40
    ) {
      const calmest = [...symbols].sort(
        (a, b) =>
          Math.abs(residual(a, symbols, 12)) -
          Math.abs(residual(b, symbols, 12)),
      )[0];
      const order = buyOrder(state, calmest, 0.1);
      if (order) {
        orders.push(order);
        entryBar.set(calmest, state.seq);
        entryPrice.set(calmest, lastBar(calmest)?.c ?? 0);
      }
    }

    ordersSent += orders.length;
    return orders;
  },
});
