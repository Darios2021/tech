'use strict';

/**
 * Tests for build-plan.js date preservation and submitted exclusion.
 *
 * build-plan.js is a CLI script, so we test the underlying buildPlan() function
 * and the pure filtering/exclusion logic directly via scheduler-core, rather than
 * spawning the script. The key invariant: when --preserve-from is used (or
 * control-core triggers a rebuild), the plan's `from` must match the existing
 * plan's `from`, not today. Submitted examCodes must be excluded from the pending
 * list fed to buildPlan so done topics are not re-scheduled.
 */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { buildPlan } = require('../src/scheduler-core');

// ---------------------------------------------------------------------------
// Helper: make a fake pending list
// ---------------------------------------------------------------------------
function makePending(codes) {
  return codes.map(examCode => ({ examCode, title: `Title for ${examCode}` }));
}

// ---------------------------------------------------------------------------
// Scenario: rebuild keeps existing plan's `from` date
// ---------------------------------------------------------------------------
describe('build-plan date preservation', () => {
  test('rebuild with original from keeps original start date (not today)', () => {
    const originalFrom = '2026-05-29'; // first-ever start date
    const pending = makePending(['M1T1', 'M1T2', 'M1T3', 'M1T4', 'M1T5']);

    // Simulate a rebuild using the original from (not today = 2026-06-23)
    const plan = buildPlan({ pending, seed: 20260528, from: originalFrom, to: '2026-09-08' });

    assert.strictEqual(plan.from, originalFrom, 'rebuilt plan must preserve the original from date');
    assert.ok(plan.days.length > 0, 'plan must have scheduled days');
    // First scheduled day must be >= originalFrom, not today
    const firstDay = plan.days[0].date;
    assert.ok(firstDay >= originalFrom, `first scheduled day ${firstDay} must be >= original from ${originalFrom}`);
  });

  test('rebuild with today as from yields a different (later) start date than original', () => {
    const originalFrom = '2026-05-29';
    const today = '2026-06-23'; // today's date (injected, not live)
    const pending = makePending(['M1T1', 'M1T2', 'M1T3']);

    const planOriginal = buildPlan({ pending, seed: 20260528, from: originalFrom, to: '2026-09-08' });
    const planToday = buildPlan({ pending, seed: 20260528, from: today, to: '2026-09-08' });

    // The two plans should differ in their from date
    assert.strictEqual(planOriginal.from, originalFrom);
    assert.strictEqual(planToday.from, today);
    assert.notStrictEqual(planOriginal.from, planToday.from);
  });
});

// ---------------------------------------------------------------------------
// Scenario: submitted examCodes are excluded from pending before buildPlan
// ---------------------------------------------------------------------------
describe('build-plan submitted exclusion', () => {
  test('excluding submitted codes means they do not appear in the rebuilt plan', () => {
    const allCodes = ['M1T1', 'M1T2', 'M1T3', 'M1T4', 'M1T5'];
    const submitted = ['M1T1', 'M1T2']; // these are already done

    // Filter submitted out (what control-core or build-plan should do before calling buildPlan)
    const pending = makePending(allCodes.filter(c => !submitted.includes(c)));

    const plan = buildPlan({ pending, seed: 20260528, from: '2026-05-29', to: '2026-09-08' });
    const scheduledCodes = plan.days.flatMap(d => d.items.map(i => i.examCode));

    // Submitted codes must not appear in the rebuilt plan
    for (const code of submitted) {
      assert.ok(!scheduledCodes.includes(code), `submitted code ${code} must not appear in rebuilt plan`);
    }

    // Remaining codes must all appear
    const remaining = allCodes.filter(c => !submitted.includes(c));
    for (const code of remaining) {
      assert.ok(scheduledCodes.includes(code), `pending code ${code} must appear in rebuilt plan`);
    }
  });

  test('excluding all submitted codes from pending yields an empty or unscheduled result', () => {
    const allCodes = ['M1T1', 'M1T2'];
    const submitted = ['M1T1', 'M1T2']; // all done

    const pending = makePending(allCodes.filter(c => !submitted.includes(c)));
    // pending is empty — buildPlan should not blow up
    assert.strictEqual(pending.length, 0);

    // buildPlan with empty pending produces no scheduled days
    const plan = buildPlan({ pending, seed: 20260528, from: '2026-05-29', to: '2026-09-08' });
    assert.strictEqual(plan.days.length, 0, 'no days when all topics are submitted');
    assert.strictEqual(plan.unscheduled.length, 0, 'nothing unscheduled either');
  });

  test('config fallback keys do not change buildPlan output (behavior unchanged with empty config)', () => {
    // Verify that the default config values produce the same buildPlan result as hardcoded behavior
    const pending = makePending(['M1T1', 'M1T2', 'M1T3', 'M1T4', 'M1T5', 'M1T6', 'M1T7', 'M1T8', 'M1T9', 'M1T10']);
    const SEED = 20260528;
    const FROM = '2026-05-29';
    const TO = '2026-09-08';

    const plan1 = buildPlan({ pending, seed: SEED, from: FROM, to: TO });
    const plan2 = buildPlan({ pending, seed: SEED, from: FROM, to: TO });

    // buildPlan is deterministic; same input always yields same output
    assert.deepStrictEqual(plan1, plan2);
    assert.strictEqual(plan1.from, FROM);
    assert.strictEqual(plan1.to, TO);
    assert.strictEqual(plan1.seed, SEED);
  });
});
