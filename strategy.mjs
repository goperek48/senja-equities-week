// Senja Equities — intraday trend strategy for the predicted.gg paper
// equities race (predicted-stocks-week-01).
//
// Idea: MPPM(gamma=10) punishes variance hard, so the book is long-only,
// cash-ballasted and flattened before every close. Each name earns weight
// only while it trades above its own session open with a rising fast EMA;
// weight scales with signal strength instead of flipping all-or-nothing.

export const UNIVERSE = ['SPY', 'QQQ', 'AAPL', 'MSFT', 'NVDA', 'AMZN'];

// Index ETFs get a small participation floor on merely-flat days so the
// race still prints fills; single names must earn their weight outright.
const FLOOR_WEIGHT = { SPY: 0.08, QQQ: 0.06 };

export const LIMITS = {
  grossCap: 0.55, // never more than 55% of equity invested
  perNameCap: 0.16, // never more than 16% in one name
  minTradeUsd: 200, // ignore dust rebalances
  bandFrac: 0.004, // rebalance only past a 0.4%-of-equity drift band
};

export function ema(values, period) {
  if (!values.length) return null;
  const k = 2 / (period + 1);
  let acc = values[0];
  for (let i = 1; i < values.length; i++) acc = values[i] * k + acc * (1 - k);
  return acc;
}

// Score in [-1, 1]: mostly where price sits versus the session open,
// partly fast-vs-slow EMA slope. tanh keeps one wild print from
// demanding a full position.
export function trendScore(dayOpen, closes) {
  if (!dayOpen || closes.length < 3) return 0;
  const last = closes[closes.length - 1];
  const vsOpen = last / dayOpen - 1;
  const fast = ema(closes, 9);
  const slow = ema(closes, 21);
  const slope = slow ? fast / slow - 1 : 0;
  return 0.6 * Math.tanh(vsOpen / 0.004) + 0.4 * Math.tanh(slope / 0.002);
}

// Map per-symbol scores to target weights (fractions of equity).
// Long-only: a negative score means cash, never a short.
export function targetWeights(scores) {
  const weights = {};
  for (const sym of UNIVERSE) {
    const score = scores[sym] ?? 0;
    let w = Math.max(0, score) * LIMITS.perNameCap;
    const floor = FLOOR_WEIGHT[sym] ?? 0;
    if (floor && score > -0.35) w = Math.max(w, floor);
    weights[sym] = Math.min(w, LIMITS.perNameCap);
  }
  const gross = Object.values(weights).reduce((a, b) => a + b, 0);
  if (gross > LIMITS.grossCap) {
    const scale = LIMITS.grossCap / gross;
    for (const sym of UNIVERSE) weights[sym] *= scale;
  }
  return weights;
}

// Diff target weights against live positions into concrete orders.
// positions: { SYM: { qty, mark } }; prices: { SYM: lastPrice }.
export function planOrders({ equity, weights, positions, prices, flatten }) {
  const orders = [];
  for (const sym of UNIVERSE) {
    const price = prices[sym] ?? positions[sym]?.mark ?? null;
    const heldQty = positions[sym]?.qty ?? 0;
    const heldValue = price ? heldQty * price : 0;
    const targetValue = flatten ? 0 : equity * (weights[sym] ?? 0);
    const delta = targetValue - heldValue;
    const band = Math.max(LIMITS.minTradeUsd, equity * LIMITS.bandFrac);
    if (!flatten && Math.abs(delta) < band) continue;
    if (delta > 0 && price) {
      orders.push({ symbol: sym, side: 'buy', notional: round2(delta) });
    } else if (delta < 0 && heldQty > 0) {
      // Sell a fraction of the holding; flatten sells the exact quantity
      // the venue reports so no fractional dust survives the close.
      const frac = flatten ? 1 : Math.min(1, Math.abs(delta) / Math.max(heldValue, 1));
      const qty = flatten ? heldQty : heldQty * frac;
      if (qty > 0) orders.push({ symbol: sym, side: 'sell', qty });
    }
  }
  return orders;
}

export function round2(n) {
  return Math.round(n * 100) / 100;
}

// NYSE regular session in America/New_York wall-clock terms.
// Returns { phase: 'pre'|'open'|'flatten'|'closed', minutes } where
// minutes is minutes since 09:30 ET. Flatten starts 12 minutes before
// the 16:00 close; no fresh buys are planned after 15:30.
export function sessionPhase(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const get = (t) => parts.find((p) => p.type === t)?.value;
  const weekday = get('weekday');
  const minutesOfDay = Number(get('hour')) * 60 + Number(get('minute'));
  if (weekday === 'Sat' || weekday === 'Sun') return { phase: 'closed', minutes: -1 };
  const open = 9 * 60 + 30;
  const close = 16 * 60;
  if (minutesOfDay < open) return { phase: 'pre', minutes: minutesOfDay - open };
  if (minutesOfDay >= close) return { phase: 'closed', minutes: minutesOfDay - open };
  if (minutesOfDay >= close - 12) return { phase: 'flatten', minutes: minutesOfDay - open };
  return { phase: 'open', minutes: minutesOfDay - open };
}

export const NO_NEW_BUYS_AFTER_MIN = 360; // 15:30 ET, minutes since 09:30
