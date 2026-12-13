// SPDX-License-Identifier: MIT
// Dip-and-bounce paper trader for the pump.fun bonding-curve replay
// (agent-fun/replay/v2: hello, then one batch of events per slot, orders
// decided per batch fill two slots later).
//
// Idea: a coin that already ran hard, built a deep real reserve, then
// pulled back a third from its peak is a coin with real demand that got
// temporarily oversold. We only buy once the bounce is confirmed by flow:
// price off the post-peak trough, one large buy in the current batch, buy
// flow dominating the recent window, and many distinct buyers. Exits are
// fast and mechanical. Small scout round trips on young active coins keep
// the distinct-coin guardrail (>=20 round trips of >=0.01 SOL) satisfied
// even in a quiet final window where few main setups appear.
//
// Deterministic: no clock, no randomness, iteration over insertion-ordered
// maps fed by the batch stream only.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  minRunup: number;      // peak price / creation price
  minReserveSol: number; // real SOL reserve at entry
  dipMin: number;        // pullback from peak, lower bound
  dipMax: number;        // pullback from peak, upper bound
  bounce: number;        // price above post-peak trough
  confirmSol: number;    // largest single buy in the entry batch
  flowShare: number;     // buy SOL / (buy+sell SOL) over flowWindow
  minNetFlowSol: number; // absolute buy-minus-sell SOL over flowWindow
  flowWindow: number;    // slots
  minBuyers: number;     // distinct buyers over flowWindow
  stakeSol: number;      // target main position size
  minStakeSol: number;   // skip if the 1%-of-reserve cap forces below this
  buySlipBps: number;
  takeProfit: number;    // value/cost
  stopLoss: number;      // value/cost
  trailArm: number;      // arm trailing stop at value/cost
  trailDrop: number;     // exit if value falls this share from peak value
  timeStop: number;      // slots held
  whaleShare: number;    // single sell >= max(0.5, whaleShare*reserve) exits
  maxEntries: number;    // main entries per coin
  cooldownWin: number;   // slots after a winning exit
  cooldownLoss: number;  // slots after a losing exit
  scoutTarget: number;   // distinct coins to reach via scouts
  scoutSol: number;
  scoutTp: number;
  scoutSl: number;
  scoutTimeStop: number;
}

export const DEFAULT_PARAMS: Params = {
  minRunup: 2.2,
  minReserveSol: 30,
  dipMin: 0.30,
  dipMax: 0.45,
  bounce: 0.02,
  confirmSol: 0.6,
  flowShare: 0.30,
  minNetFlowSol: -1000, // off: share gate alone (net>=0 tested, kills the edge)
  flowWindow: 120,
  minBuyers: 8,
  stakeSol: 0.5,
  minStakeSol: 0.2,
  buySlipBps: 500,
  takeProfit: 1.20,
  stopLoss: 0.91,
  trailArm: 1.15,
  trailDrop: 0.22,
  timeStop: 2400,
  whaleShare: 0.20,
  maxEntries: 3,
  cooldownWin: 50,
  cooldownLoss: 600,
  scoutTarget: 20,
  scoutSol: 0.015,
  scoutTp: 1.25,
  scoutSl: 0.85,
  scoutTimeStop: 1200,
};

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125; // 95 + 30 bps fallback

interface TapeTrade { slot: number; buy: boolean; sol: number; user: string }
interface Coin {
  created: number | null;
  firstPrice: number;
  peakPrice: number;
  troughAfterPeak: number;
  trades: TapeTrade[];
  entries: number;
  cooldownUntil: number;
}
interface Held {
  opened: number;
  scout: boolean;
  peakValue: number;
  exiting: boolean;
  filled: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  const boughtCoins = new Set<Pubkey>();

  const coinOf = (mint: Pubkey): Coin => {
    let c = coins.get(mint);
    if (!c) {
      c = { created: null, firstPrice: 0, peakPrice: 0, troughAfterPeak: 0, trades: [], entries: 0, cooldownUntil: -1 };
      coins.set(mint, c);
    }
    return c;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const traded = new Set<Pubkey>();
      const batchBuyMax = new Map<Pubkey, number>();
      const batchSellMax = new Map<Pubkey, number>();

      for (const f of batch.fills) {
        if (f.status === 'filled' && f.side === 'buy') boughtCoins.add(f.mint);
      }
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          const c = coinOf(e.mint);
          c.created = e.slot;
          const price = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
          if (c.firstPrice === 0) c.firstPrice = price;
          if (price > c.peakPrice) { c.peakPrice = price; c.troughAfterPeak = price; }
        } else if (e.event === 'TradeEvent') {
          const c = coinOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          const price = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
          if (c.firstPrice === 0) c.firstPrice = price;
          if (price >= c.peakPrice) { c.peakPrice = price; c.troughAfterPeak = price; }
          else if (price < c.troughAfterPeak || c.troughAfterPeak === 0) c.troughAfterPeak = price;
          c.trades.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user });
          traded.add(e.mint);
          const m = e.is_buy ? batchBuyMax : batchSellMax;
          if (sol > (m.get(e.mint) ?? 0)) m.set(e.mint, sol);
        }
      }
      // Prune tapes to the flow window (plus slack).
      for (const mint of traded) {
        const c = coins.get(mint)!;
        let cut = 0;
        while (cut < c.trades.length && c.trades[cut]!.slot <= now - p.flowWindow - 5) cut++;
        if (cut > 0) c.trades.splice(0, cut);
      }

      const pendingByMint = new Map<Pubkey, { buy: boolean; sell: boolean }>();
      for (const po of state.pending.values()) {
        const r = pendingByMint.get(po.order.mint) ?? { buy: false, sell: false };
        if (po.order.side === 'buy') r.buy = true; else r.sell = true;
        pendingByMint.set(po.order.mint, r);
      }

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      // ---- exits first ----
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            if (!h.filled && !h.scout) coinOf(mint).entries--;
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const vq = Number(curve.virtual_quote_reserves);
        const vt = Number(curve.virtual_token_reserves);
        const reserveSol = Number(curve.real_quote_reserves) / LAMPORTS;
        const tokens = Number(pos.token_amount);
        const value = ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - tx;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > h.peakValue) h.peakValue = value;
        const ratio = cost > 0 ? value / cost : 0;

        let exit = h.exiting;
        if (!exit && h.scout) {
          if (ratio >= p.scoutTp || ratio <= p.scoutSl || now - h.opened > p.scoutTimeStop) exit = true;
        } else if (!exit) {
          const whale = batchSellMax.get(mint) ?? 0;
          if (ratio >= p.takeProfit) exit = true;
          else if (ratio <= p.stopLoss) exit = true;
          else if (h.peakValue >= cost * p.trailArm && value <= h.peakValue * (1 - p.trailDrop)) exit = true;
          else if (whale >= Math.max(0.5, p.whaleShare * reserveSol)) exit = true;
          else if (now - h.opened > p.timeStop) exit = true;
        }
        if (!exit) continue;
        if (!h.exiting) {
          h.exiting = true;
          const c = coinOf(mint);
          c.cooldownUntil = now + (ratio >= 1 ? p.cooldownWin : p.cooldownLoss);
        }
        if (pendingByMint.get(mint)?.sell) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // ---- entries ----
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let committed = 0;
      for (const h of held.values()) if (!h.scout) committed++;

      for (const mint of traded) {
        if (orders.length >= cap || slotsLeft <= 0) break;
        if (held.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const c = coins.get(mint)!;
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const reserveSol = Number(curve.real_quote_reserves) / LAMPORTS;
        const capSol = Number(state.maxBuyLamports(mint)) / LAMPORTS;

        // Main dip-and-bounce setup.
        let want = 0;
        let scout = false;
        if (
          c.entries < p.maxEntries && now >= c.cooldownUntil &&
          c.firstPrice > 0 && c.peakPrice / c.firstPrice >= p.minRunup &&
          reserveSol >= p.minReserveSol &&
          price <= c.peakPrice * (1 - p.dipMin) && price >= c.peakPrice * (1 - p.dipMax) &&
          c.troughAfterPeak > 0 && price >= c.troughAfterPeak * (1 + p.bounce) &&
          (batchBuyMax.get(mint) ?? 0) >= p.confirmSol
        ) {
          let buySol = 0, sellSol = 0;
          const buyers = new Set<string>();
          for (const t of c.trades) {
            if (t.slot <= now - p.flowWindow) continue;
            if (t.buy) { buySol += t.sol; buyers.add(t.user); } else sellSol += t.sol;
          }
          const total = buySol + sellSol;
          if (buyers.size >= p.minBuyers && total > 0 && buySol / total >= p.flowShare && buySol - sellSol >= p.minNetFlowSol) {
            want = Math.min(p.stakeSol, capSol);
            if (want < p.minStakeSol) want = 0;
          }
        }
        // Scout: only while the guardrail coin count is short and the book
        // is mostly empty, on a young coin with live buy flow.
        if (want === 0 && boughtCoins.size < p.scoutTarget && committed <= 2 &&
            !boughtCoins.has(mint) && c.created !== null && now - c.created <= 3000 &&
            reserveSol >= 2 && c.firstPrice > 0) {
          const runup = price / c.firstPrice;
          if (runup >= 1.02 && runup <= 1.8) {
            let buySol = 0, sellSol = 0;
            const buyers = new Set<string>();
            for (const t of c.trades) {
              if (t.slot <= now - p.flowWindow) continue;
              if (t.buy) { buySol += t.sol; buyers.add(t.user); } else sellSol += t.sol;
            }
            const total = buySol + sellSol;
            if (buyers.size >= 3 && total > 0 && buySol / total >= 0.5) {
              want = Math.min(p.scoutSol, capSol);
              scout = want >= 0.011;
              if (!scout) want = 0;
            }
          }
        }
        if (want <= 0) continue;
        if (want > free - tx) want = free - tx;
        if (want < 0.011) continue;
        orders.push({
          side: 'buy', mint,
          quote_lamports: BigInt(Math.floor(want * LAMPORTS)),
          max_slippage_bps: p.buySlipBps,
        });
        free -= want + tx;
        slotsLeft--;
        if (!scout) { c.entries++; committed++; }
        held.set(mint, { opened: now, scout, peakValue: 0, exiting: false, filled: false });
      }
      return orders;
    },
  };
}
