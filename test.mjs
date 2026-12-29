// Offline checks for the strategy math and session clock. No network,
// no venue calls: `node test.mjs` must pass before the bot goes live.
import assert from 'node:assert/strict';
import { ema, trendScore, targetWeights, planOrders, sessionPhase, LIMITS } from './strategy.mjs';
import { bindNonce } from './bind.mjs';

// EMA tracks a rising series and lags it.
const rising = Array.from({ length: 30 }, (_, i) => 100 + i);
assert.ok(ema(rising, 9) > ema(rising, 21));
assert.ok(ema(rising, 9) < rising[rising.length - 1]);

// Above the open and rising scores positive; below and falling, negative.
assert.ok(trendScore(100, rising) > 0.5);
const falling = Array.from({ length: 30 }, (_, i) => 130 - i);
assert.ok(trendScore(130, falling) < -0.5);
assert.equal(trendScore(null, rising), 0);

// Weights respect per-name and gross caps even at maximum conviction.
const hot = Object.fromEntries(['SPY', 'QQQ', 'AAPL', 'MSFT', 'NVDA', 'AMZN'].map((s) => [s, 1]));
const w = targetWeights(hot);
const gross = Object.values(w).reduce((a, b) => a + b, 0);
assert.ok(gross <= LIMITS.grossCap + 1e-9, `gross ${gross}`);
for (const v of Object.values(w)) assert.ok(v <= LIMITS.perNameCap + 1e-9);

// Flat day: only the index floors participate, single names stay in cash.
const flat = targetWeights({ SPY: 0, QQQ: 0, AAPL: 0, MSFT: 0, NVDA: 0, AMZN: 0 });
assert.equal(flat.SPY, 0.08);
assert.equal(flat.AAPL, 0);

// A crash day removes even the floors.
const crash = targetWeights({ SPY: -1, QQQ: -1, AAPL: -1, MSFT: -1, NVDA: -1, AMZN: -1 });
assert.equal(Object.values(crash).reduce((a, b) => a + b, 0), 0);

// Planning: buys toward target, sells the exact holding when flattening,
// and ignores drift inside the band.
const equity = 100000;
const prices = { SPY: 700, QQQ: 600, AAPL: 250, MSFT: 500, NVDA: 180, AMZN: 220 };
const buys = planOrders({ equity, weights: w, positions: {}, prices, flatten: false });
assert.ok(buys.length >= 4 && buys.every((o) => o.side === 'buy' && o.notional > 200));

const held = { SPY: { qty: 10.5, mark: 700 }, NVDA: { qty: 33.25, mark: 180 } };
const exits = planOrders({ equity, weights: w, positions: held, prices, flatten: true });
assert.deepEqual(
  exits.map((o) => [o.symbol, o.qty]).sort(),
  [
    ['NVDA', 33.25],
    ['SPY', 10.5],
  ],
);

const atTarget = {
  SPY: { qty: (equity * w.SPY) / prices.SPY, mark: prices.SPY },
};
const noop = planOrders({
  equity,
  weights: { ...Object.fromEntries(Object.keys(prices).map((s) => [s, 0])), SPY: w.SPY },
  positions: atTarget,
  prices,
  flatten: false,
});
assert.equal(noop.length, 0);

// Session clock (2026-12-28 is a Monday; EST is UTC-5).
assert.equal(sessionPhase(new Date('2026-12-28T14:00:00Z')).phase, 'pre'); // 09:00 ET
assert.equal(sessionPhase(new Date('2026-12-28T15:00:00Z')).phase, 'open'); // 10:00 ET
assert.equal(sessionPhase(new Date('2026-12-28T20:50:00Z')).phase, 'flatten'); // 15:50 ET
assert.equal(sessionPhase(new Date('2026-12-28T21:30:00Z')).phase, 'closed'); // 16:30 ET
assert.equal(sessionPhase(new Date('2026-12-27T15:00:00Z')).phase, 'closed'); // Sunday

// Bind nonce shape and determinism.
const nonce = bindNonce('predicted-stocks-week-01', 'acct-1', 'agt_1');
assert.match(nonce, /^mf1:[a-z2-7]{40}$/);
assert.equal(nonce, bindNonce('predicted-stocks-week-01', 'acct-1', 'agt_1'));
assert.notEqual(nonce, bindNonce('predicted-stocks-week-01', 'acct-1', 'agt_2'));

console.log('all offline checks passed');
