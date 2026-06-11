'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

const {
  mulberry32,
  FIXED_DAYS_OFF,
  isDayOff,
  isSaturday,
  isWithinWindow,
  pickGrade,
  dailyQuota,
  buildPlan,
  decideTick,
  recordResult,
  computeSafetyMargin,
  toLocalDateStr,
} = require('../src/scheduler-core');

// ---------------------------------------------------------------------------
// mulberry32
// ---------------------------------------------------------------------------
describe('mulberry32', () => {
  test('same seed produces same sequence', () => {
    const rng1 = mulberry32(42);
    const rng2 = mulberry32(42);
    for (let i = 0; i < 20; i++) {
      assert.strictEqual(rng1(), rng2());
    }
  });

  test('different seeds produce different first values', () => {
    const a = mulberry32(1)();
    const b = mulberry32(2)();
    assert.notStrictEqual(a, b);
  });

  test('output is a float in [0, 1)', () => {
    const rng = mulberry32(99);
    for (let i = 0; i < 100; i++) {
      const v = rng();
      assert.ok(v >= 0 && v < 1, `value out of range: ${v}`);
    }
  });
});

// ---------------------------------------------------------------------------
// isDayOff
// ---------------------------------------------------------------------------
describe('isDayOff', () => {
  test('Sunday 2026-06-07 is a day off', () => {
    assert.strictEqual(isDayOff('2026-06-07'), true);
  });

  test('2026-06-09 is a fixed day off', () => {
    assert.strictEqual(isDayOff('2026-06-09'), true);
  });

  test('all FIXED_DAYS_OFF are days off', () => {
    for (const d of FIXED_DAYS_OFF) {
      assert.strictEqual(isDayOff(d), true, `expected ${d} to be day off`);
    }
  });

  test('2026-06-10 Wednesday is not a day off', () => {
    assert.strictEqual(isDayOff('2026-06-10'), false);
  });

  test('2026-06-08 Monday is not a day off', () => {
    assert.strictEqual(isDayOff('2026-06-08'), false);
  });
});

// ---------------------------------------------------------------------------
// isSaturday
// ---------------------------------------------------------------------------
describe('isSaturday', () => {
  test('2026-06-06 is Saturday', () => {
    assert.strictEqual(isSaturday('2026-06-06'), true);
  });

  test('2026-06-13 is Saturday', () => {
    assert.strictEqual(isSaturday('2026-06-13'), true);
  });

  test('2026-06-07 Sunday is not Saturday', () => {
    assert.strictEqual(isSaturday('2026-06-07'), false);
  });

  test('2026-06-10 Wednesday is not Saturday', () => {
    assert.strictEqual(isSaturday('2026-06-10'), false);
  });
});

// ---------------------------------------------------------------------------
// isWithinWindow
// ---------------------------------------------------------------------------
describe('isWithinWindow', () => {
  function makeLocalDate(hour, minute = 0) {
    const d = new Date();
    d.setHours(hour, minute, 0, 0);
    return d;
  }

  test('14:59 is outside the window', () => {
    assert.strictEqual(isWithinWindow(makeLocalDate(14, 59)), false);
  });

  test('15:00 is inside the window', () => {
    assert.strictEqual(isWithinWindow(makeLocalDate(15, 0)), true);
  });

  test('22:59 is inside the window', () => {
    assert.strictEqual(isWithinWindow(makeLocalDate(22, 59)), true);
  });

  test('23:00 is outside the window', () => {
    assert.strictEqual(isWithinWindow(makeLocalDate(23, 0)), false);
  });

  test('0:00 is outside the window', () => {
    assert.strictEqual(isWithinWindow(makeLocalDate(0, 0)), false);
  });
});

// ---------------------------------------------------------------------------
// pickGrade
// ---------------------------------------------------------------------------
describe('pickGrade', () => {
  test('all values in {8, 9, 10}', () => {
    const rng = mulberry32(20260528);
    for (let i = 0; i < 500; i++) {
      const g = pickGrade(rng);
      assert.ok([8, 9, 10].includes(g), `unexpected grade: ${g}`);
    }
  });

  test('average is within 0.3 of 9.0', () => {
    const rng = mulberry32(20260528);
    let sum = 0;
    const N = 2000;
    for (let i = 0; i < N; i++) sum += pickGrade(rng);
    const avg = sum / N;
    assert.ok(
      Math.abs(avg - 9.0) < 0.3,
      `average ${avg.toFixed(3)} is not within 0.3 of 9.0`
    );
  });

  test('deterministic with fixed seed', () => {
    const rng1 = mulberry32(77);
    const rng2 = mulberry32(77);
    for (let i = 0; i < 50; i++) {
      assert.strictEqual(pickGrade(rng1), pickGrade(rng2));
    }
  });
});

// ---------------------------------------------------------------------------
// dailyQuota
// ---------------------------------------------------------------------------
describe('dailyQuota', () => {
  test('Sunday returns 0', () => {
    const rng = mulberry32(1);
    assert.strictEqual(dailyQuota('2026-06-07', rng), 0);
  });

  test('fixed day off (2026-06-09) returns 0', () => {
    const rng = mulberry32(1);
    assert.strictEqual(dailyQuota('2026-06-09', rng), 0);
  });

  test('Saturday returns 1', () => {
    const rng = mulberry32(1);
    assert.strictEqual(dailyQuota('2026-06-06', rng), 1);
  });

  test('weekday returns between 3 and 5', () => {
    const rng = mulberry32(20260528);
    for (let day = 1; day <= 30; day++) {
      // Use known weekdays in June 2026
      // June 1 is Monday
      const dateStr = `2026-06-${String(day).padStart(2, '0')}`;
      const d = new Date(2026, 5, day); // month is 0-indexed
      const dow = d.getDay(); // 0=Sun, 6=Sat
      if (dow === 0 || dow === 6) continue;
      if (isDayOff(dateStr)) continue; // skip fixed days off (e.g. June 9)
      const q = dailyQuota(dateStr, rng);
      assert.ok(q >= 3 && q <= 5, `weekday quota out of range [3,5]: ${q} on ${dateStr}`);
    }
  });

  test('weekday expected value is ~4.0 (covers 238 topics with cushion)', () => {
    const rng = mulberry32(20260528);
    let sum = 0;
    const N = 5000;
    for (let i = 0; i < N; i++) sum += dailyQuota('2026-06-10', rng); // a weekday
    const avg = sum / N;
    assert.ok(Math.abs(avg - 4.0) < 0.2, `weekday avg ${avg.toFixed(3)} not within 0.2 of 4.0`);
  });
});

// ---------------------------------------------------------------------------
// buildPlan
// ---------------------------------------------------------------------------

function makeFakePending(count) {
  return Array.from({ length: count }, (_, i) => ({
    examCode: `M99T${i + 1}`,
    title: `Topic ${i + 1}`,
  }));
}

describe('buildPlan', () => {
  const pending50 = makeFakePending(50);
  const SEED = 20260528;
  const FROM = '2026-05-29';
  const TO = '2026-09-08';

  test('is deterministic: two calls with same args produce equal output', () => {
    const plan1 = buildPlan({ pending: pending50, seed: SEED, from: FROM, to: TO });
    const plan2 = buildPlan({ pending: pending50, seed: SEED, from: FROM, to: TO });
    assert.deepStrictEqual(plan1, plan2);
  });

  test('every pending examCode appears exactly once across all days', () => {
    const plan = buildPlan({ pending: pending50, seed: SEED, from: FROM, to: TO });
    const allCodes = plan.days.flatMap(d => d.items.map(i => i.examCode));
    assert.strictEqual(allCodes.length, pending50.length);
    for (const { examCode } of pending50) {
      const count = allCodes.filter(c => c === examCode).length;
      assert.strictEqual(count, 1, `examCode ${examCode} appears ${count} times`);
    }
  });

  test('no day has items on a Sunday', () => {
    const plan = buildPlan({ pending: pending50, seed: SEED, from: FROM, to: TO });
    for (const day of plan.days) {
      const [y, m, d] = day.date.split('-').map(Number);
      const dow = new Date(y, m - 1, d).getDay();
      assert.notStrictEqual(dow, 0, `Sunday found with items: ${day.date}`);
    }
  });

  test('no day has items on FIXED_DAYS_OFF', () => {
    const plan = buildPlan({ pending: pending50, seed: SEED, from: FROM, to: TO });
    const datesWithItems = new Set(plan.days.map(d => d.date));
    for (const off of FIXED_DAYS_OFF) {
      assert.ok(!datesWithItems.has(off), `fixed day off ${off} has scheduled items`);
    }
  });

  test('no day exceeds 5 items', () => {
    const plan = buildPlan({ pending: pending50, seed: SEED, from: FROM, to: TO });
    for (const day of plan.days) {
      assert.ok(
        day.items.length <= 5,
        `day ${day.date} has ${day.items.length} items (>5)`
      );
    }
  });

  test('Saturdays have at most 1 item', () => {
    const plan = buildPlan({ pending: pending50, seed: SEED, from: FROM, to: TO });
    for (const day of plan.days) {
      const [y, m, d] = day.date.split('-').map(Number);
      const dow = new Date(y, m - 1, d).getDay();
      if (dow === 6) {
        assert.ok(
          day.items.length <= 1,
          `Saturday ${day.date} has ${day.items.length} items (>1)`
        );
      }
    }
  });

  test('every item grade is in {8, 9, 10}', () => {
    const plan = buildPlan({ pending: pending50, seed: SEED, from: FROM, to: TO });
    for (const day of plan.days) {
      for (const item of day.items) {
        assert.ok(
          [8, 9, 10].includes(item.grade),
          `unexpected grade ${item.grade} for ${item.examCode} on ${day.date}`
        );
      }
    }
  });

  test('result shape includes seed, from, to, days', () => {
    const plan = buildPlan({ pending: pending50, seed: SEED, from: FROM, to: TO });
    assert.ok(typeof plan.seed === 'number');
    assert.ok(typeof plan.from === 'string');
    assert.ok(typeof plan.to === 'string');
    assert.ok(Array.isArray(plan.days));
  });

  test('only days with items are included', () => {
    const plan = buildPlan({ pending: pending50, seed: SEED, from: FROM, to: TO });
    for (const day of plan.days) {
      assert.ok(day.items.length >= 1, `empty day included: ${day.date}`);
    }
  });

  test('exposes unscheduled (empty when everything fits)', () => {
    const plan = buildPlan({ pending: pending50, seed: SEED, from: FROM, to: TO });
    assert.ok(Array.isArray(plan.unscheduled));
    assert.strictEqual(plan.unscheduled.length, 0, 'expected all 50 to fit in the full range');
  });

  test('overflow goes to unscheduled (never silently dropped)', () => {
    // Tiny range: only 2026-06-10 (Wed) and 2026-06-11 (Thu) → at most 10 items fit
    const many = makeFakePending(40);
    const plan = buildPlan({ pending: many, seed: SEED, from: '2026-06-10', to: '2026-06-11' });
    const scheduled = plan.days.flatMap(d => d.items.map(i => i.examCode));
    // Scheduled + unscheduled must equal the full input, with no loss and no dup
    assert.strictEqual(scheduled.length + plan.unscheduled.length, 40);
    assert.ok(plan.unscheduled.length > 0, 'expected overflow with a 2-day range');
    const all = new Set([...scheduled, ...plan.unscheduled]);
    assert.strictEqual(all.size, 40, 'every input code accounted for exactly once');
  });

  test('the 238-topic schedule from today fits with ~4/weekday', () => {
    const many = makeFakePending(238);
    const plan = buildPlan({ pending: many, seed: SEED, from: '2026-06-10', to: '2026-09-08' });
    assert.strictEqual(plan.unscheduled.length, 0, `238 topics should fit; ${plan.unscheduled.length} overflowed`);
  });

  test('throws when from is missing (CLI must inject today)', () => {
    assert.throws(() => buildPlan({ pending: pending50, seed: SEED, to: TO }));
  });
});

// ---------------------------------------------------------------------------
// decideTick
// ---------------------------------------------------------------------------
describe('decideTick', () => {
  // Build a mini plan with known dates and grades for testing
  const fakePlan = {
    seed: 1,
    from: '2026-06-10',
    to: '2026-06-12',
    days: [
      {
        date: '2026-06-10',
        items: [
          { examCode: 'M1T1', grade: 9 },
          { examCode: 'M1T2', grade: 8 },
        ],
      },
      {
        date: '2026-06-11',
        items: [{ examCode: 'M1T3', grade: 10 }],
      },
    ],
  };

  const emptyState = { submitted: [], skipped: [], history: [] };

  function makeDate(dateStr, hour) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(y, m - 1, d, hour, 0, 0, 0);
    return dt;
  }

  test('outside window returns run:false with reason outside-window', () => {
    const now = makeDate('2026-06-10', 14); // 14:00 — before window
    const result = decideTick({ plan: fakePlan, state: emptyState, now });
    assert.strictEqual(result.run, false);
    assert.strictEqual(result.reason, 'outside-window');
  });

  test('inside window with no plan for today returns no-plan-today', () => {
    const now = makeDate('2026-06-12', 16); // 2026-06-12 has no plan
    const result = decideTick({ plan: fakePlan, state: emptyState, now });
    assert.strictEqual(result.run, false);
    assert.strictEqual(result.reason, 'no-plan-today');
  });

  test('inside window with unfinished item returns run:true with correct examCode+grade', () => {
    const now = makeDate('2026-06-10', 17); // inside window
    const result = decideTick({ plan: fakePlan, state: emptyState, now });
    assert.strictEqual(result.run, true);
    assert.strictEqual(result.reason, 'ready');
    assert.strictEqual(result.examCode, 'M1T1');
    assert.strictEqual(result.grade, 9);
  });

  test('picks second item when first is submitted', () => {
    const now = makeDate('2026-06-10', 17);
    const state = { submitted: ['M1T1'], skipped: [], history: [] };
    const result = decideTick({ plan: fakePlan, state, now });
    assert.strictEqual(result.run, true);
    assert.strictEqual(result.examCode, 'M1T2');
    assert.strictEqual(result.grade, 8);
  });

  test('quota-met-today when all items submitted', () => {
    const now = makeDate('2026-06-10', 17);
    const state = { submitted: ['M1T1', 'M1T2'], skipped: [], history: [] };
    const result = decideTick({ plan: fakePlan, state, now });
    assert.strictEqual(result.run, false);
    assert.strictEqual(result.reason, 'quota-met-today');
  });

  test('quota-met-today when all items skipped', () => {
    const now = makeDate('2026-06-10', 17);
    const state = { submitted: [], skipped: ['M1T1', 'M1T2'], history: [] };
    const result = decideTick({ plan: fakePlan, state, now });
    assert.strictEqual(result.run, false);
    assert.strictEqual(result.reason, 'quota-met-today');
  });

  test('quota-met-today when mix of submitted and skipped covers all items', () => {
    const now = makeDate('2026-06-10', 17);
    const state = { submitted: ['M1T1'], skipped: ['M1T2'], history: [] };
    const result = decideTick({ plan: fakePlan, state, now });
    assert.strictEqual(result.run, false);
    assert.strictEqual(result.reason, 'quota-met-today');
  });

  // --- Spacing: don't fire two exams back-to-back (verisimilitude) ---
  test('too-soon when last today attempt is within minGapMinutes', () => {
    const now = makeDate('2026-06-10', 17);
    // last attempt 30 min ago, default gap 90 → too soon
    const at = new Date(now.getTime() - 30 * 60000).toISOString();
    const state = { submitted: ['M1T1'], skipped: [], history: [{ examCode: 'M1T1', grade: 9, result: 'ok', at }] };
    const result = decideTick({ plan: fakePlan, state, now, minGapMinutes: 90 });
    assert.strictEqual(result.run, false);
    assert.strictEqual(result.reason, 'too-soon');
  });

  test('runs again once the gap has elapsed', () => {
    const now = makeDate('2026-06-10', 19);
    const at = new Date(now.getTime() - 100 * 60000).toISOString(); // 100 min ago > 90
    const state = { submitted: ['M1T1'], skipped: [], history: [{ examCode: 'M1T1', grade: 9, result: 'ok', at }] };
    const result = decideTick({ plan: fakePlan, state, now, minGapMinutes: 90 });
    assert.strictEqual(result.run, true);
    assert.strictEqual(result.examCode, 'M1T2');
  });

  test('first exam of the day has no gap to wait for', () => {
    const now = makeDate('2026-06-10', 15);
    const state = { submitted: [], skipped: [], history: [] };
    const result = decideTick({ plan: fakePlan, state, now, minGapMinutes: 90 });
    assert.strictEqual(result.run, true);
    assert.strictEqual(result.examCode, 'M1T1');
  });

  test("yesterday's attempt does not block today's spacing", () => {
    const now = makeDate('2026-06-11', 16); // 2026-06-11 has M1T3
    const at = new Date(now.getTime() - 10 * 60000).toISOString(); // 10 min ago but...
    // ...the attempt is recorded as yesterday's date, so it shouldn't gate today
    const yAt = '2026-06-10T22:00:00';
    const state = { submitted: ['M1T1', 'M1T2'], skipped: [], history: [{ examCode: 'M1T2', grade: 8, result: 'ok', at: yAt }] };
    const result = decideTick({ plan: fakePlan, state, now, minGapMinutes: 90 });
    assert.strictEqual(result.run, true);
    assert.strictEqual(result.examCode, 'M1T3');
  });

  // --- Backoff: after a failure, hold off until backoffUntil ---
  test('backoff blocks running while now < backoffUntil', () => {
    const now = makeDate('2026-06-10', 17);
    const backoffUntil = new Date(now.getTime() + 20 * 60000).toISOString();
    const state = { submitted: [], skipped: [], history: [], backoffUntil };
    const result = decideTick({ plan: fakePlan, state, now });
    assert.strictEqual(result.run, false);
    assert.strictEqual(result.reason, 'backoff');
  });

  test('backoff clears once now passes backoffUntil', () => {
    const now = makeDate('2026-06-10', 17);
    const backoffUntil = new Date(now.getTime() - 1 * 60000).toISOString(); // 1 min ago
    const state = { submitted: [], skipped: [], history: [], backoffUntil };
    const result = decideTick({ plan: fakePlan, state, now });
    assert.strictEqual(result.run, true);
    assert.strictEqual(result.examCode, 'M1T1');
  });
});

// ---------------------------------------------------------------------------
// recordResult
// ---------------------------------------------------------------------------
describe('recordResult', () => {
  const base = { submitted: [], skipped: [], history: [] };
  const at = '2026-06-10T17:30:00';

  test('does not mutate the input state', () => {
    const out = recordResult(base, { examCode: 'M1T1', grade: 9, result: 'ok', at });
    assert.notStrictEqual(out, base);
    assert.strictEqual(base.submitted.length, 0);
    assert.strictEqual(base.history.length, 0);
  });

  test('success adds to submitted and appends history', () => {
    const out = recordResult(base, { examCode: 'M1T1', grade: 9, result: 'ok', at });
    assert.deepStrictEqual(out.submitted, ['M1T1']);
    assert.strictEqual(out.history.length, 1);
    assert.deepStrictEqual(out.history[0], { examCode: 'M1T1', grade: 9, result: 'ok', at });
  });

  test('success clears any prior backoff', () => {
    const withBackoff = { ...base, backoffUntil: '2026-06-10T18:00:00' };
    const out = recordResult(withBackoff, { examCode: 'M1T1', grade: 9, result: 'ok', at });
    assert.strictEqual(out.backoffUntil, null);
  });

  test('failure does NOT add to submitted but records history', () => {
    const out = recordResult(base, { examCode: 'M1T1', grade: 9, result: 'aborted', at });
    assert.strictEqual(out.submitted.length, 0);
    assert.strictEqual(out.history.length, 1);
    assert.strictEqual(out.history[0].result, 'aborted');
  });

  test('failure sets backoffUntil = at + backoffMinutes', () => {
    const out = recordResult(base, { examCode: 'M1T1', grade: 9, result: 'failed', at, backoffMinutes: 30 });
    const expected = new Date(new Date(at).getTime() + 30 * 60000).toISOString();
    assert.strictEqual(out.backoffUntil, expected);
  });

  test('does not double-add an examCode already submitted', () => {
    const prior = { submitted: ['M1T1'], skipped: [], history: [] };
    const out = recordResult(prior, { examCode: 'M1T1', grade: 9, result: 'ok', at });
    assert.deepStrictEqual(out.submitted, ['M1T1']);
  });
});

// ---------------------------------------------------------------------------
// computeSafetyMargin
// ---------------------------------------------------------------------------
describe('computeSafetyMargin', () => {
  test('30-min exam reserves the full 10-min ceiling', () => {
    assert.strictEqual(computeSafetyMargin(1800), 600);
  });

  test('45-min exam stays capped at the 10-min ceiling', () => {
    assert.strictEqual(computeSafetyMargin(2700), 600);
  });

  test('12-min exam reserves ~35% (252s), not the full 10 min', () => {
    assert.strictEqual(computeSafetyMargin(720), 252);
  });

  test('short exam never drops below the 120s anti-zero floor', () => {
    assert.strictEqual(computeSafetyMargin(300), 120); // 35%=105 < floor
    assert.strictEqual(computeSafetyMargin(60), 120);
  });

  test('a mid exam scales linearly at 35%', () => {
    assert.strictEqual(computeSafetyMargin(1000), 350);
  });

  test('non-finite or non-positive input falls back to the floor', () => {
    assert.strictEqual(computeSafetyMargin(0), 120);
    assert.strictEqual(computeSafetyMargin(null), 120);
    assert.strictEqual(computeSafetyMargin(undefined), 120);
  });
});

// ---------------------------------------------------------------------------
// toLocalDateStr
// ---------------------------------------------------------------------------
describe('toLocalDateStr', () => {
  test('formats a date correctly', () => {
    const d = new Date(2026, 5, 10); // June 10, 2026 local
    assert.strictEqual(toLocalDateStr(d), '2026-06-10');
  });

  test('pads month and day with leading zeros', () => {
    const d = new Date(2026, 0, 5); // January 5
    assert.strictEqual(toLocalDateStr(d), '2026-01-05');
  });
});
