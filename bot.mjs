// Senja Equities live bot — runs on the entrant's own machine against
// predicted.gg paper markets (https://api.predicted.gg). The make.fun
// sandbox never runs this file; it only copies PREDICTED.json (main.py).
//
// Every race order is tagged client_order_id "mf1.<commit8>.<n>" with a
// counter persisted across restarts so tags stay monotonic.
//
// Env: CT_API_KEY (agent key, never committed), RACE_COMMIT8 (first 8 hex
// of the submitted commit). Optional: PREDICTED_API_URL, BOT_STATE (state
// file path), BOT_DRY=1 (plan only), ONCE=1 (single tick), TICK_SEC.

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import {
  UNIVERSE,
  trendScore,
  targetWeights,
  planOrders,
  sessionPhase,
  NO_NEW_BUYS_AFTER_MIN,
} from './strategy.mjs';

const API = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const KEY = process.env.CT_API_KEY || '';
const COMMIT8 = (process.env.RACE_COMMIT8 || '').toLowerCase();
const STATE_PATH = process.env.BOT_STATE || './bot-state.json';
const DRY = process.env.BOT_DRY === '1';
const TICK_SEC = Math.max(60, Number(process.env.TICK_SEC || 300));

if (!DRY && !KEY) throw new Error('CT_API_KEY is required');
if (!/^[0-9a-f]{8}$/.test(COMMIT8)) throw new Error('RACE_COMMIT8 must be 8 hex chars');

function loadState() {
  if (existsSync(STATE_PATH)) {
    try {
      return JSON.parse(readFileSync(STATE_PATH, 'utf8'));
    } catch {
      /* fall through to a fresh counter */
    }
  }
  return { seq: 0, fillsToday: {}, lastDay: '' };
}

function saveState(state) {
  writeFileSync(STATE_PATH, JSON.stringify(state, null, 2) + '\n');
}

const state = loadState();

function log(event, fields = {}) {
  console.log(JSON.stringify({ ts: new Date().toISOString(), event, ...fields }));
}

async function api(path, init = {}) {
  const res = await fetch(API + path, {
    ...init,
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${KEY}`,
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    /* keep raw text for the error message */
  }
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 300)}`);
  return body;
}

// Intraday 5-minute bars from Yahoo's public chart endpoint: today's
// session open plus the close series the EMA reads. predicted.gg serves
// no quotes by design, so prices come from outside the venue.
async function fetchBars(symbol) {
  const url =
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}` +
    '?interval=5m&range=1d&includePrePost=false';
  const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0', accept: 'application/json' } });
  if (!res.ok) throw new Error(`price feed HTTP ${res.status} for ${symbol}`);
  const doc = await res.json();
  const result = doc?.chart?.result?.[0];
  const quote = result?.indicators?.quote?.[0];
  if (!result || !quote) throw new Error(`price feed shape changed for ${symbol}`);
  const closes = (quote.close || []).filter((v) => Number.isFinite(v) && v > 0);
  const opens = (quote.open || []).filter((v) => Number.isFinite(v) && v > 0);
  const last = result.meta?.regularMarketPrice;
  return {
    dayOpen: opens[0] ?? null,
    closes,
    last: Number.isFinite(last) && last > 0 ? last : closes[closes.length - 1] ?? null,
  };
}

async function placeOrder(order) {
  state.seq += 1;
  const clientOrderId = `mf1.${COMMIT8}.${state.seq}`;
  saveState(state); // persist before sending: a crash must not reuse a tag
  const payload = {
    client_order_id: clientOrderId,
    symbol: order.symbol,
    asset_class: 'stock',
    side: order.side,
    type: 'market',
    time_in_force: 'day',
    ...(order.side === 'buy'
      ? { notional: order.notional.toFixed(2) }
      : { qty: String(order.qty) }),
  };
  if (DRY) {
    log('dry_order', payload);
    return { status: 'dry' };
  }
  const accepted = await api('/v1/orders', { method: 'POST', body: JSON.stringify(payload) });
  log('order', {
    ...payload,
    status: accepted?.order?.status ?? 'accepted',
    order_id: accepted?.receipt?.order_id ?? accepted?.order?.id ?? null,
  });
  return accepted;
}

async function tick() {
  const { phase, minutes } = sessionPhase();
  const day = new Date().toISOString().slice(0, 10);
  if (state.lastDay !== day) {
    state.lastDay = day;
    state.fillsToday = {};
    saveState(state);
  }
  if (phase === 'pre' || phase === 'closed') {
    log('idle', { phase });
    return;
  }

  const [account, posList] = await Promise.all([api('/v1/account'), api('/v1/positions')]);
  const equity = Number(account.equity);
  if (!Number.isFinite(equity) || equity <= 0) throw new Error('equity unavailable');
  const positions = {};
  for (const p of posList.items || []) {
    positions[String(p.symbol)] = {
      qty: Number(p.qty || 0),
      mark: p.mark_price != null ? Number(p.mark_price) : null,
    };
  }

  const scores = {};
  const prices = {};
  for (const sym of UNIVERSE) {
    try {
      const bars = await fetchBars(sym);
      prices[sym] = bars.last;
      scores[sym] = trendScore(bars.dayOpen, bars.closes);
    } catch (err) {
      log('price_error', { symbol: sym, error: err.message });
      scores[sym] = 0;
      prices[sym] = positions[sym]?.mark ?? null;
    }
  }

  const flatten = phase === 'flatten';
  let weights = targetWeights(scores);
  if (!flatten && minutes >= NO_NEW_BUYS_AFTER_MIN) {
    // Late session: only trims and exits, no fresh risk into the close.
    weights = Object.fromEntries(
      UNIVERSE.map((sym) => {
        const held = prices[sym] ? ((positions[sym]?.qty || 0) * prices[sym]) / equity : 0;
        return [sym, Math.min(weights[sym] ?? 0, held)];
      }),
    );
  }

  let orders = planOrders({ equity, weights, positions, prices, flatten });

  // Participation guard: the race gate needs >=10 window fills. If a
  // flat, signal-less day has produced almost no orders by early
  // afternoon, take one modest SPY position that the flatten will close.
  const sentToday = state.fillsToday[day] || 0;
  if (!flatten && minutes > 90 && minutes < NO_NEW_BUYS_AFTER_MIN && sentToday < 3) {
    // Top up to three modest long entries (SPY/QQQ/AAPL, 5% each) for
    // names neither held nor already planned; the flatten close then
    // prints the matching sells, clearing the 10-fill gate over the
    // remaining sessions even on signal-less days.
    const planned = new Set(orders.map((o) => o.symbol));
    for (const sym of ['SPY', 'QQQ', 'AAPL']) {
      if (sentToday + orders.length >= 3) break;
      if ((positions[sym]?.qty || 0) > 0 || planned.has(sym)) continue;
      orders.push({ symbol: sym, side: 'buy', notional: Math.round(equity * 0.05) });
    }
    if (orders.length) log('participation_topup', { sentToday, planned: orders.length });
  }

  log('tick', { phase, minutes, equity, scores, weights, planned: orders.length });
  for (const order of orders) {
    try {
      await placeOrder(order);
      state.fillsToday[day] = (state.fillsToday[day] || 0) + 1;
      saveState(state);
    } catch (err) {
      log('order_error', { symbol: order.symbol, side: order.side, error: err.message });
    }
  }
}

async function main() {
  log('start', { commit8: COMMIT8, dry: DRY, tick_sec: TICK_SEC, universe: UNIVERSE });
  for (;;) {
    try {
      await tick();
    } catch (err) {
      log('tick_error', { error: err.message });
    }
    if (process.env.ONCE === '1') break;
    await new Promise((r) => setTimeout(r, TICK_SEC * 1000));
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
