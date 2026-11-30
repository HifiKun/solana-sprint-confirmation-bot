// Confirmation-filter paper-trading bot for agent-fun/replay/v2.
//
// Wire: the harness sends a `hello` line, then one `batch` per slot window,
// then `done`. We answer every batch with exactly one reply carrying our
// `orders` (echoing the batch `seq`), and nothing on `hello` or `done`.
// The vendor shim in vendor/makefun-bot.ts owns that wire; strategy.ts is
// only the decision logic, and main.ts only wires it into runBot.
//
// What the kit's dev data taught (128k events, 1123 mints, 24h window):
//  - Buying the launch burst does not work: the first trade lands in the
//    same slot as creation, the price already jumps ~+46% on average within
//    the 2-slot fill latency, and every early-entry variant (momentum chase,
//    first-trade snipe, scale-in, dip buy, buy-and-hold) loses money on dev.
//  - What survives is confirmation: wait ~300 slots after a mint's first
//    trade, then buy only coins that held up — price >= 1.5x their first
//    price, buy SOL >= 2x sell SOL, price within 10% of its peak so far, at
//    least 15 trades. That filter is near breakeven on dev while looser
//    variants lose 2-4x more per coin.
//  - Slippage is left wide open (10000 bps, as the house equal-weight
//    baseline does): a tight band rejects fills exactly on the fast moves
//    that matter, so orders fill only on dead coins.
//  - Exits are tight: stop loss -3%, trailing stop 5% below the peak since
//    entry, stale exit after a hold limit, immediate exit on CompleteEvent.
//  - Two legs share the position cap. The alpha leg (strict filter, up to
//    0.10 SOL per coin) chases the near-breakeven edge. The filler leg
//    (loose filter, 0.015 SOL per coin, only while fewer than 3 positions
//    are committed) exists to clear the guardrail of round trips on >= 20
//    distinct coins; each filler coin costs only a little expected loss.
//  - One buy per mint, ever: after a mint is bought or skipped it is never
//    re-entered, so there is no rebuy churn.
//  - Fully deterministic: every decision comes from the slot, the batch seq,
//    the events, the marks and the account. No clock, no environment, no
//    randomness, so the two grading executions produce identical action logs.

import type { Batch, Bot, BotState, OrderInput } from './vendor/makefun-bot.ts';

// ---- tunables --------------------------------------------------------------
export interface Params {
  maxSlippageBps: number;
  alphaDelaySlots: number;
  alphaMinHoldNum: number;
  alphaMinHoldDen: number;
  alphaDomNum: number;
  alphaDomDen: number;
  alphaNearPeakNum: number;
  alphaNearPeakDen: number;
  alphaMinTrades: number;
  alphaMaxAgeSlots: number;
  alphaStakeLamports: bigint;
  alphaMinBuyLamports: bigint;
  fillerMinHoldNum: number;
  fillerMinHoldDen: number;
  fillerDomNum: number;
  fillerDomDen: number;
  fillerNearPeakNum: number;
  fillerNearPeakDen: number;
  fillerMinTrades: number;
  fillerStakeLamports: bigint;
  fillerMaxCommitted: number;
  stopLossBps: number;
  trailingBps: number;
  alphaMaxHoldSlots: number;
  fillerMaxHoldSlots: number;
}

export const DEFAULT_PARAMS: Params = {
  maxSlippageBps: 10000, // never refuse a fill for a price move
  alphaDelaySlots: 300, // wait this long after first trade, then judge
  alphaMinHoldNum: 15, // price >= 1.5x first price (as /10) — sweep: stricter hold beats 1.3x on dev
  alphaMinHoldDen: 10,
  alphaDomNum: 2, // buy SOL >= 2x sell SOL
  alphaDomDen: 1,
  alphaNearPeakNum: 9, // price >= 90% of max so far (as /10)
  alphaNearPeakDen: 10,
  alphaMinTrades: 15, // sweep: 15 trades beats 10 on dev
  alphaMaxAgeSlots: 900, // stop considering after this age
  alphaStakeLamports: 100_000_000n, // 0.10 SOL ceiling per coin
  alphaMinBuyLamports: 12_000_000n, // 0.012 SOL floor per buy
  fillerMinHoldNum: 10, // price >= 1.0x first price
  fillerMinHoldDen: 10,
  fillerDomNum: 3, // buy SOL >= 1.5x sell SOL (as /2)
  fillerDomDen: 2,
  fillerNearPeakNum: 85, // price >= 85% of max so far (as /100)
  fillerNearPeakDen: 100,
  fillerMinTrades: 5,
  fillerStakeLamports: 15_000_000n, // 0.015 SOL per coin
  fillerMaxCommitted: 3, // filler only while <3 positions committed
  stopLossBps: -300, // -3%
  trailingBps: 500, // sell 5% below the peak since entry — sweep: tighter trail beats 8% on dev
  alphaMaxHoldSlots: 6000,
  fillerMaxHoldSlots: 1500,
};

// ---- per-mint tape ---------------------------------------------------------
interface Tape {
  firstSlot: number;
  firstPrice: number; // SOL per token at first sight
  lastPrice: number;
  maxPrice: number;
  buySol: bigint;
  sellSol: bigint;
  trades: number;
  complete: boolean;
  decided: boolean; // bought or skipped for good: never re-enter
  leg: 'alpha' | 'filler' | null; // which leg holds it, for the stale exit
}

interface Held {
  entryPrice: number; // cost_lamports / token_amount of the position
  peakPrice: number;
  sinceSlot: number;
}

function priceOf(vsol: bigint, vtok: bigint): number {
  if (vtok === 0n) return 0;
  return Number(vsol) / Number(vtok);
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<string, Tape>();
  const held = new Map<string, Held>();

  function onBatch(state: BotState, batch: Batch): OrderInput[] {
    const orders: OrderInput[] = [];
    const slot = batch.slot;

    // Fold this batch's events into the tape before deciding.
    for (const ev of batch.events) {
      if (ev.event === 'CreateEvent') {
        if (!tapes.has(ev.mint)) {
          const pr = priceOf(BigInt(ev.virtual_sol_reserves), BigInt(ev.virtual_token_reserves));
          tapes.set(ev.mint, {
            firstSlot: slot,
            firstPrice: pr,
            lastPrice: pr,
            maxPrice: pr,
            buySol: 0n,
            sellSol: 0n,
            trades: 0,
            complete: false,
            decided: false,
            leg: null,
          });
        }
      } else if (ev.event === 'TradeEvent') {
        let t = tapes.get(ev.mint);
        const pr = priceOf(BigInt(ev.virtual_sol_reserves), BigInt(ev.virtual_token_reserves));
        if (t === undefined) {
          t = {
            firstSlot: slot,
            firstPrice: pr,
            lastPrice: pr,
            maxPrice: pr,
            buySol: 0n,
            sellSol: 0n,
            trades: 0,
            complete: false,
            decided: false,
            leg: null,
          };
          tapes.set(ev.mint, t);
        }
        t.lastPrice = pr;
        if (pr > t.maxPrice) t.maxPrice = pr;
        t.trades += 1;
        if (ev.is_buy) t.buySol += BigInt(ev.sol_amount);
        else t.sellSol += BigInt(ev.sol_amount);
      } else {
        // CompleteEvent: the curve migrated, its tradable life is over.
        const t = tapes.get(ev.mint);
        if (t !== undefined) t.complete = true;
      }
    }

    // Refresh marks: latest reserves are the freshest price for every mint.
    for (const m of batch.marks) {
      const t = tapes.get(m.mint);
      if (t !== undefined) {
        t.lastPrice = priceOf(BigInt(m.virtual_quote_reserves), BigInt(m.virtual_token_reserves));
        if (t.lastPrice > t.maxPrice) t.maxPrice = t.lastPrice;
      }
    }

    // Sync held positions with the account the harness reports: entry price
    // from cost/token, peak tracked from entry, slot counted from first sight.
    const nowHeld = new Set<string>();
    for (const [mint, pos] of state.positions) {
      nowHeld.add(mint);
      const tokens = pos.token_amount;
      const cost = pos.cost_lamports;
      const entry = tokens > 0n ? Number(cost) / Number(tokens) : 0;
      const prev = held.get(mint);
      if (prev === undefined) {
        held.set(mint, { entryPrice: entry, peakPrice: entry, sinceSlot: slot });
      } else {
        const tape = tapes.get(mint);
        const cur = tape !== undefined && tape.lastPrice > 0 ? tape.lastPrice : prev.peakPrice;
        if (cur > prev.peakPrice) prev.peakPrice = cur;
      }
    }
    for (const mint of [...held.keys()]) {
      if (!nowHeld.has(mint)) held.delete(mint);
    }

    // ---- exits first: sell every position that hit a rule ------------------
    for (const [mint, h] of held) {
      const tape = tapes.get(mint);
      const cur = tape !== undefined ? tape.lastPrice : 0;
      if (cur <= 0 || h.entryPrice <= 0) continue;
      const gainBps = Math.round(((cur - h.entryPrice) / h.entryPrice) * 10000);
      const offPeakBps = Math.round(((h.peakPrice - cur) / h.peakPrice) * 10000);
      const maxHold =
        tape !== undefined && tape.leg === 'filler' ? p.fillerMaxHoldSlots : p.alphaMaxHoldSlots;
      const stale = slot - h.sinceSlot >= maxHold;
      const done = tape !== undefined && tape.complete;
      if (gainBps <= p.stopLossBps || offPeakBps >= p.trailingBps || stale || done) {
        const pos = state.positions.get(mint);
        if (pos !== undefined && pos.token_amount > 0n) {
          orders.push({
            side: 'sell',
            mint,
            token_amount: pos.token_amount,
            max_slippage_bps: p.maxSlippageBps,
          });
        }
      }
    }

    // ---- entries: judge each young mint once, alpha leg first --------------
    const maxPositions = state.hello.caps.max_open_positions;
    const maxOrders = state.hello.caps.max_orders_per_batch;
    if (orders.length < maxOrders) {
      const cands: { mint: string; t: Tape }[] = [];
      for (const [mint, t] of tapes) {
        if (t.decided || t.complete) continue;
        if (held.has(mint) || state.positions.has(mint)) continue;
        const age = slot - t.firstSlot;
        if (age < p.alphaDelaySlots || age > p.alphaMaxAgeSlots) continue;
        if (t.firstPrice <= 0 || t.lastPrice <= 0 || t.maxPrice <= 0) continue;
        cands.push({ mint, t });
      }
      cands.sort((a, b) => a.t.firstSlot - b.t.firstSlot);
      for (const { mint, t } of cands) {
        if (orders.length >= maxOrders) break;
        const committed =
          state.committedPositionCount() + orders.filter((o) => o.side === 'buy').length;
        if (committed >= maxPositions) break;
        if (state.freeCashLamports() < p.alphaMinBuyLamports + state.txFeeLamports()) break;

        const heldUp =
          t.lastPrice * p.alphaMinHoldDen >= t.firstPrice * p.alphaMinHoldNum &&
          t.buySol * BigInt(p.alphaDomDen) >= t.sellSol * BigInt(p.alphaDomNum) &&
          t.lastPrice * p.alphaNearPeakDen >= t.maxPrice * p.alphaNearPeakNum &&
          t.trades >= p.alphaMinTrades;
        const fillerOk =
          t.lastPrice * p.fillerMinHoldDen >= t.firstPrice * p.fillerMinHoldNum &&
          t.buySol * BigInt(p.fillerDomDen) >= t.sellSol * BigInt(p.fillerDomNum) &&
          t.lastPrice * p.fillerNearPeakDen >= t.maxPrice * p.fillerNearPeakNum &&
          t.trades >= p.fillerMinTrades;

        let stake: bigint | null = null;
        let leg: 'alpha' | 'filler' | null = null;
        if (heldUp) {
          stake = p.alphaStakeLamports;
          leg = 'alpha';
        } else if (fillerOk && committed < p.fillerMaxCommitted) {
          stake = p.fillerStakeLamports;
          leg = 'filler';
        }
        if (stake === null || leg === null) continue;
        // Size to the per-mint cap: the whole cap up to the stake. A fresh
        // curve holds no real SOL, so the cap only opens once trades arrive.
        const cap = state.maxBuyLamports(mint);
        const size = cap < stake ? cap : stake;
        if (size < p.alphaMinBuyLamports) continue;
        if (state.freeCashLamports() < size + state.txFeeLamports()) continue;
        t.decided = true;
        t.leg = leg;
        orders.push({
          side: 'buy',
          mint,
          quote_lamports: size,
          max_slippage_bps: p.maxSlippageBps,
        });
      }
      // Age out undecided candidates so the tape does not grow forever: a
      // mint that never qualified by 900 slots is skipped for good.
      for (const [, t] of tapes) {
        if (!t.decided && slot - t.firstSlot > p.alphaMaxAgeSlots) t.decided = true;
      }
    }

    return orders;
  }

  return { onBatch };
}
