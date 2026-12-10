// SprintScalper — a selective early-momentum scalper for the pump.fun 6h paper replay.
//
// Idea: most launches die, but a launch that is still young, already has real SOL in
// the curve, is being bought by several distinct wallets, and has lifted its price a
// little (not a lot) often keeps drifting up for a few minutes. We buy a small ticket
// into that drift and leave fast: a modest take-profit, a tighter stop, a trailing
// exit once a move is well in profit, and a hard time stop so capital recycles into
// the next launch instead of riding a coin to zero.
//
// Guardrails shaping the parameters:
//  - buys are capped at 1% of a coin's real SOL reserve, so a 0.10 SOL ticket needs
//    ~10 SOL already in the curve; on smaller curves we take the cap (never below
//    0.015 SOL, safely over the 0.01 SOL round-trip minimum);
//  - at most 5 positions may be open (harness cap), we use all 5 but only one
//    entry per coin, ever — re-entering a coin we already scalped adds no distinct
//    round trip and usually means chasing;
//  - at least 20 distinct round trips are needed to rank, so if entries are lagging
//    the elapsed window the entry filter relaxes in steps rather than finishing
//    under the bar;
//  - curve fees (~1.25% a side) plus tx fees mean tiny moves lose money: the
//    take-profit sits well above round-trip cost and we never scalp for 2-3%.
//
// Deterministic: decisions depend only on batch contents and slot numbers.

import { LAMPORTS_PER_SOL, runBot, type OrderInput } from './vendor/makefun-bot.ts';

const TARGET_LAMPORTS = LAMPORTS_PER_SOL / 10n; // 0.10 SOL ticket when the cap allows
const MIN_TICKET_LAMPORTS = 15_000_000n; // 0.015 SOL floor (round-trip bar is 0.01)
const MAX_CONCURRENT = 5;
const BUY_SLIPPAGE_BPS = 300;
const SELL_SLIPPAGE_BPS = 600;
const STOP_SLIPPAGE_BPS = 1_500; // getting out of a falling coin matters more than price

const TAKE_PROFIT = 1.15; // +15% estimated net of curve fees
const STOP_LOSS = 0.93; // -7%: most early-momentum entries that dip this far keep falling
const TRAIL_ARM = 1.20; // trailing exit arms once up 20%
const TRAIL_GIVEBACK = 0.90; // ...and fires on a 10% fall from the peak value
const MAX_HOLD_SLOTS = 600; // ~4 minutes at 400ms slots, then recycle the slot
const MAX_ENTRIES = 60; // fee bleed is real: never take more than 60 tickets
const STALE_SLOTS = 300; // no trade on a held coin for ~2 minutes: leave

interface Coin {
  createdSlot: number | null;
  firstPrice: number; // virtual quote / virtual token at first sight
  trades: number;
  buys: number;
  sells: number;
  buyers: Set<string>;
  recent: boolean[]; // last up-to-12 trade directions, true = buy
  lastTradeSlot: number;
  entered: boolean;
}

interface Held {
  entrySlot: number;
  peakRatio: number;
  sellPending: boolean;
}

const coins = new Map<string, Coin>();
const held = new Map<string, Held>();
let firstSlot = -1;
let entriesMade = 0;

function priceOf(virtualQuote: bigint, virtualToken: bigint): number {
  if (virtualToken === 0n) return 0;
  return Number(virtualQuote) / Number(virtualToken);
}

/** Estimated SOL back from selling `tokens` into the curve, after ~1.25% curve fees. */
function sellEstimate(virtualQuote: bigint, virtualToken: bigint, tokens: bigint): number {
  const vq = Number(virtualQuote);
  const vt = Number(virtualToken);
  const t = Number(tokens);
  if (vt + t <= 0) return 0;
  return (vq * t) / (vt + t) * 0.9875;
}

await runBot({
  onBatch(state, batch) {
    if (firstSlot < 0) firstSlot = batch.slot;
    const elapsed = batch.slot - firstSlot;
    const orders: OrderInput[] = [];
    const maxOrders = state.hello.caps.max_orders_per_batch;

    // ---- learn from this batch's events ----
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        if (!coins.has(e.mint)) {
          coins.set(e.mint, {
            createdSlot: e.slot,
            firstPrice: priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves)),
            trades: 0, buys: 0, sells: 0, buyers: new Set(), recent: [],
            lastTradeSlot: e.slot, entered: false,
          });
        }
      } else if (e.event === 'TradeEvent') {
        let c = coins.get(e.mint);
        if (!c) {
          c = {
            createdSlot: null,
            firstPrice: priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves)),
            trades: 0, buys: 0, sells: 0, buyers: new Set(), recent: [],
            lastTradeSlot: e.slot, entered: false,
          };
          coins.set(e.mint, c);
        }
        c.trades += 1;
        c.lastTradeSlot = e.slot;
        if (e.is_buy) { c.buys += 1; c.buyers.add(e.user); } else { c.sells += 1; }
        c.recent.push(e.is_buy);
        if (c.recent.length > 12) c.recent.shift();
      }
    }

    // ---- clear sell-pending flags for positions that are gone ----
    for (const mint of [...held.keys()]) {
      if (!state.positions.has(mint)) {
        const stillPending = [...state.pending.values()].some((p) => p.order.mint === mint);
        if (!stillPending) held.delete(mint);
      }
    }

    // ---- exits first: they free position slots and cash ----
    for (const [mint, pos] of state.positions) {
      if (orders.length >= maxOrders) break;
      const curve = state.curves.get(mint);
      if (!curve || curve.complete) continue;
      let h = held.get(mint);
      if (!h) { h = { entrySlot: batch.slot, peakRatio: 1, sellPending: false }; held.set(mint, h); }
      if (h.sellPending) continue;
      if ([...state.pending.values()].some((p) => p.order.mint === mint && p.order.side === 'sell')) continue;

      const cost = Number(pos.cost_lamports);
      if (cost <= 0) continue;
      const value = sellEstimate(curve.virtual_quote_reserves, curve.virtual_token_reserves, pos.token_amount);
      const ratio = value / cost;
      if (ratio > h.peakRatio) h.peakRatio = ratio;

      const c = coins.get(mint);
      const recentSells = c ? c.recent.filter((b) => !b).length : 0;
      const sellPressure = c !== undefined && c.recent.length >= 8 && recentSells >= 6;

      let reason: string | null = null;
      let slippage = SELL_SLIPPAGE_BPS;
      if (ratio <= STOP_LOSS) { reason = 'stop'; slippage = STOP_SLIPPAGE_BPS; }
      else if (h.peakRatio >= TRAIL_ARM && ratio <= h.peakRatio * TRAIL_GIVEBACK) reason = 'trail';
      else if (ratio >= TAKE_PROFIT && sellPressure) reason = 'tp-pressure';
      else if (ratio >= 1.30) reason = 'tp-big';
      else if (batch.slot - h.entrySlot >= MAX_HOLD_SLOTS) { reason = 'time'; slippage = STOP_SLIPPAGE_BPS; }
      else if (c && batch.slot - c.lastTradeSlot >= STALE_SLOTS && ratio < 1.05) reason = 'stale';
      else if (sellPressure && ratio < 1.0) { reason = 'pressure'; slippage = STOP_SLIPPAGE_BPS; }

      if (reason) {
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: slippage });
        h.sellPending = true;
      }
    }

    // ---- entries ----
    // Relaxation ladder: 6h is ~54,000 slots. If distinct entries are behind the
    // pace needed for 20 round trips, loosen the filter instead of missing the bar.
    const paceNeeded = 20 * Math.min(1, elapsed / 40_000);
    const behind = entriesMade < paceNeeded - 2;
    const desperate = elapsed > 30_000 && entriesMade < 16;

    const minTrades = desperate ? 4 : behind ? 5 : 7;
    const minBuyers = desperate ? 3 : behind ? 4 : 6;
    const minRealSol = desperate ? 0.8 : behind ? 1.0 : 1.2;
    const maxAgeSlots = desperate ? 2_000 : 1_000; // very early: <= ~7 min old
    const minLift = desperate ? 0.98 : 1.02; // barely lifted yet: buy before the crowd
    const maxLift = desperate ? 1.6 : 1.35; // not already pumped

    let slotsFree = Math.min(MAX_CONCURRENT, state.hello.caps.max_open_positions)
      - state.committedPositionCount();
    let free = state.freeCashLamports();
    const tx = state.txFeeLamports();

    // Rank candidates by buy pressure so the best of the batch gets the slots.
    const candidates: { mint: string; score: number }[] = [];
    for (const e of batch.events) {
      if (e.event !== 'TradeEvent' || !e.is_buy) continue;
      const c = coins.get(e.mint);
      if (!c || c.entered || c.createdSlot === null) continue;
      if (state.positions.has(e.mint)) continue;
      if (batch.slot - c.createdSlot > maxAgeSlots) continue;
      if (c.trades < minTrades || c.buyers.size < minBuyers) continue;
      const curve = state.curves.get(e.mint);
      if (!curve || curve.complete) continue;
      const realSol = Number(curve.real_quote_reserves) / 1e9;
      if (realSol < minRealSol || realSol > 60) continue; // >60 SOL is late-curve territory
      const lift = c.firstPrice > 0
        ? priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves) / c.firstPrice
        : 0;
      if (lift < minLift || lift > maxLift) continue;
      const recentBuys = c.recent.filter(Boolean).length;
      if (c.recent.length >= 8 && recentBuys < 6) continue; // buy-heavy recent flow
      if (state.maxBuyLamports(e.mint) < MIN_TICKET_LAMPORTS) continue;
      const score = recentBuys * 2 + c.buyers.size + Math.min(realSol, 20) / 4 - Math.abs(lift - 1.35) * 4;
      candidates.push({ mint: e.mint, score });
    }
    candidates.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));

    const seen = new Set<string>();
    for (const cand of candidates) {
      if (orders.length >= maxOrders || slotsFree <= 0) break;
      if (entriesMade >= MAX_ENTRIES && !desperate) break;
      if (seen.has(cand.mint)) continue;
      seen.add(cand.mint);
      const cap = state.maxBuyLamports(cand.mint);
      const amount = cap < TARGET_LAMPORTS ? cap : TARGET_LAMPORTS;
      if (amount < MIN_TICKET_LAMPORTS) continue;
      if (free < amount + tx) continue;
      orders.push({ side: 'buy', mint: cand.mint, quote_lamports: amount, max_slippage_bps: BUY_SLIPPAGE_BPS });
      const c = coins.get(cand.mint);
      if (c) c.entered = true;
      held.set(cand.mint, { entrySlot: batch.slot, peakRatio: 1, sellPending: false });
      entriesMade += 1;
      free -= amount + tx;
      slotsFree -= 1;
    }

    // ---- prune dead coins so the map stays small over 6 hours ----
    if (coins.size > 4_000) {
      for (const [mint, c] of coins) {
        if (!state.positions.has(mint) && batch.slot - c.lastTradeSlot > 6_000) coins.delete(mint);
      }
    }

    return orders;
  },
});
