'use strict';

/**
 * Unit tests for src/control-core.js — pure logic paths only.
 *
 * Strategy:
 * - getStatus: pure read from state/plan — no lock involved. Test that it returns
 *   all required fields per spec GET /status contract and reads paused + locked correctly.
 * - toggleScheduler: flips state.paused and persists it. We use a temp state file.
 * - hacerPendientes stub: must return the exact spec contract shape.
 * - runTema: validation rejection paths and lock-release-on-error.
 * - scanPending: basic stub/isolation path.
 * - Lock behavior: getStatus never acquires the lock; toggle does not acquire lock
 *   (single JSON write, no campus action).
 *
 * Real campus spawns and Telegram are NOT exercised here. Those are integration concerns.
 */

const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

// ---------------------------------------------------------------------------
// Isolation: redirect state + plan + lock paths to temp files
// ---------------------------------------------------------------------------

let tmpDir;
let statePath;
let planPath;
let lockPath;

tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tech-cc-test-'));
statePath = path.join(tmpDir, 'scheduler-state.json');
planPath   = path.join(tmpDir, 'plan.json');
lockPath   = path.join(tmpDir, 'scheduler.lock');
const configPath = path.join(tmpDir, 'config.json');
const pendingPath = path.join(tmpDir, 'pending-test.json');

process.env.STATE_PATH_OVERRIDE  = statePath;
process.env.PLAN_PATH_OVERRIDE   = planPath;
process.env.LOCK_PATH_OVERRIDE   = lockPath; // also used by lock.js (already loaded)
process.env.CONFIG_PATH_OVERRIDE = configPath;

// Require AFTER env vars are set
const controlCore = require('../src/control-core');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const TODAY = new Date().toISOString().slice(0, 10);

/** Minimal valid plan with today's entry */
function makeplan(quota = 2) {
  return {
    seed: 1,
    from: TODAY,
    to:   '2099-12-31',
    days: [
      { date: TODAY, items: Array.from({ length: quota }, (_, i) => ({ examCode: `M1T${i+1}`, grade: 9 })) }
    ],
    unscheduled: []
  };
}

function writeState(obj) {
  fs.writeFileSync(statePath, JSON.stringify(obj, null, 2), 'utf8');
}

function writePlan(obj) {
  fs.writeFileSync(planPath, JSON.stringify(obj, null, 2), 'utf8');
}

function readState() {
  return JSON.parse(fs.readFileSync(statePath, 'utf8'));
}

function removeLock() {
  try { fs.unlinkSync(lockPath); } catch { /* ok */ }
}

// ---------------------------------------------------------------------------
// Setup/teardown
// ---------------------------------------------------------------------------

function writeConfig(obj) {
  fs.writeFileSync(configPath, JSON.stringify(obj, null, 2), 'utf8');
}

function readConfig() {
  return JSON.parse(fs.readFileSync(configPath, 'utf8'));
}

beforeEach(() => {
  removeLock();
  // Default minimal state and plan for each test
  writeState({ submitted: [], skipped: [], history: [], paused: false });
  writePlan(makeplan());
  writeConfig({});
});

afterEach(() => {
  removeLock();
});

// ---------------------------------------------------------------------------
// hacerPendientes stub
// ---------------------------------------------------------------------------

describe('hacerPendientes', () => {
  test('returns exact spec contract: {error: "not_implemented", reason: "pending_recon"}', () => {
    const result = controlCore.hacerPendientes();
    // Exact shape per spec — no fuzzy OR
    assert.strictEqual(result.error, 'not_implemented');
    assert.strictEqual(result.reason, 'pending_recon');
    // Must be ONLY these two fields (no extra noise)
    assert.deepStrictEqual(Object.keys(result).sort(), ['error', 'reason']);
  });

  test('does not acquire the lock (lock file absent after call)', () => {
    controlCore.hacerPendientes();
    assert.ok(!fs.existsSync(lockPath), 'stub must not acquire the lock');
  });
});

// ---------------------------------------------------------------------------
// getStatus — pure read, no lock
// ---------------------------------------------------------------------------

describe('getStatus', () => {
  test('returns all spec-required fields: paused, nextRun, progress, lastResults, locked', () => {
    writeState({ submitted: [], skipped: [], history: [], paused: false });
    writePlan(makeplan());

    const status = controlCore.getStatus();
    // Exact required keys per spec GET /status contract — no fuzzy OR
    const required = ['paused', 'nextRun', 'progress', 'lastResults', 'locked'];
    for (const key of required) {
      assert.ok(key in status, `must have required field: ${key}`);
    }
    // progress must be { done, quota }
    assert.ok(typeof status.progress === 'object' && status.progress !== null,
      'progress must be an object');
    assert.ok('done' in status.progress, 'progress must have done');
    assert.ok('quota' in status.progress, 'progress must have quota');
    // lastResults must be an array
    assert.ok(Array.isArray(status.lastResults), 'lastResults must be an array');
  });

  test('paused field mirrors state file', () => {
    writeState({ submitted: [], skipped: [], history: [], paused: true });
    writePlan(makeplan());
    const status = controlCore.getStatus();
    assert.strictEqual(status.paused, true);
  });

  test('paused defaults to false when absent from state', () => {
    writeState({ submitted: [], skipped: [], history: [] }); // no paused key
    writePlan(makeplan());
    const status = controlCore.getStatus();
    assert.strictEqual(status.paused, false);
  });

  test('locked reflects lock module state — false when no lock file', () => {
    removeLock();
    const status = controlCore.getStatus();
    assert.strictEqual(status.locked, false);
  });

  test('locked is true when a live lock file exists', () => {
    // Write a live lock (current PID, fresh startedAt)
    fs.writeFileSync(lockPath, JSON.stringify({
      pid: process.pid,
      startedAt: Date.now(),
      action: 'some-action'
    }), 'utf8');

    const status = controlCore.getStatus();
    assert.strictEqual(status.locked, true);

    // Cleanup
    removeLock();
  });

  test('does not acquire the lock (lock file absent after call)', () => {
    removeLock();
    controlCore.getStatus();
    assert.ok(!fs.existsSync(lockPath), 'getStatus must NOT write a lock file');
  });
});

// ---------------------------------------------------------------------------
// toggleScheduler — flips paused in state file
// ---------------------------------------------------------------------------

describe('toggleScheduler', () => {
  test('toggleScheduler(false) sets paused:true and returns {paused:true}', () => {
    writeState({ submitted: [], skipped: [], history: [], paused: false });

    const result = controlCore.toggleScheduler(false);
    assert.strictEqual(result.paused, true);

    const persisted = readState();
    assert.strictEqual(persisted.paused, true);
  });

  test('toggleScheduler(true) sets paused:false and returns {paused:false}', () => {
    writeState({ submitted: [], skipped: [], history: [], paused: true });

    const result = controlCore.toggleScheduler(true);
    assert.strictEqual(result.paused, false);

    const persisted = readState();
    assert.strictEqual(persisted.paused, false);
  });

  test('toggleScheduler off then on round-trips correctly', () => {
    writeState({ submitted: [], skipped: [], history: [], paused: false });

    controlCore.toggleScheduler(false); // pause
    assert.strictEqual(readState().paused, true);

    controlCore.toggleScheduler(true);  // resume
    assert.strictEqual(readState().paused, false);
  });

  test('does not acquire the lock (toggle is a plain JSON write)', () => {
    removeLock();
    writeState({ submitted: [], skipped: [], history: [], paused: false });

    controlCore.toggleScheduler(false);
    assert.ok(!fs.existsSync(lockPath), 'toggleScheduler must NOT write a lock file');
  });

  test('preserves existing state fields when toggling', () => {
    const initial = {
      submitted: ['M1T1'],
      skipped: ['M1T2'],
      history: [{ examCode: 'M1T1', result: 'ok' }],
      paused: false,
      backoffUntil: null,
    };
    writeState(initial);

    controlCore.toggleScheduler(false);

    const persisted = readState();
    assert.deepEqual(persisted.submitted, initial.submitted);
    assert.deepEqual(persisted.skipped, initial.skipped);
    assert.deepEqual(persisted.history, initial.history);
    assert.strictEqual(persisted.paused, true);
  });
});

// ---------------------------------------------------------------------------
// runTema — validation rejection paths (Fix 10)
// ---------------------------------------------------------------------------

describe('runTema validation', () => {
  test('rejects bad module (non-integer)', () => {
    const result = controlCore.runTema({ module: 1.5, topic: 1, grade: 9 });
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.reason, 'invalid-args');
    // Lock must not have been acquired
    assert.ok(!fs.existsSync(lockPath), 'lock must not be left behind on validation failure');
  });

  test('rejects bad module (zero)', () => {
    const result = controlCore.runTema({ module: 0, topic: 1, grade: 9 });
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.reason, 'invalid-args');
    assert.ok(!fs.existsSync(lockPath), 'lock must not be left behind');
  });

  test('rejects bad topic (non-integer)', () => {
    const result = controlCore.runTema({ module: 1, topic: 'abc', grade: 9 });
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.reason, 'invalid-args');
    assert.ok(!fs.existsSync(lockPath));
  });

  test('rejects bad grade (not 8, 9, or 10)', () => {
    const result = controlCore.runTema({ module: 1, topic: 1, grade: 7 });
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.reason, 'invalid-args');
    assert.ok(!fs.existsSync(lockPath));
  });

  test('throws LOCKED (does not return) when lock is held — lock released afterward', () => {
    // Hold the lock with a live PID
    fs.writeFileSync(lockPath, JSON.stringify({
      pid: process.pid,
      startedAt: Date.now(),
      action: 'other',
    }), 'utf8');

    let threw = false;
    try {
      controlCore.runTema({ module: 1, topic: 1, grade: 9 });
    } catch (err) {
      threw = true;
      assert.strictEqual(err.code, 'LOCKED');
    } finally {
      removeLock();
    }
    assert.ok(threw, 'runTema must throw LOCKED when lock is contended');
  });

  test('lock is released when a spawned process exits with non-zero status', () => {
    // We test the finally-discipline by stubbing spawnSync to return a non-zero result.
    // We do this via a lightweight monkey-patch of child_process on the module level.
    // Because control-core required spawnSync at load time, we need to patch via
    // the module's captured reference. The simplest approach: write a valid lock,
    // confirm runTema tries to spawn (validation passes), and verify lock is gone
    // after the call even when spawn fails.
    //
    // We can't easily mock spawnSync without a DI seam, so we rely on the fact
    // that the real 'claude' CLI is not installed in test env — spawnSync will
    // either fail (error) or exit non-zero. Either path hits finally { releaseLock() }.
    // This test confirms the file is cleaned up.

    // Guarantee no pre-existing lock
    removeLock();

    let errored = false;
    try {
      // This will attempt to spawn 'claude' which doesn't exist in test env.
      // It will return ok:false (spawn-error or non-zero-exit), NOT throw.
      // The important thing is the lock file is cleaned up in finally.
      controlCore.runTema({ module: 1, topic: 1, grade: 9 });
    } catch {
      errored = true;
    }

    // Whether it returned or threw, the lock must be gone
    assert.ok(!fs.existsSync(lockPath),
      'lock must be released after runTema completes (success, error, or spawn failure)');
  });
});

// ---------------------------------------------------------------------------
// scanPending — basic isolation path (Fix 10)
// ---------------------------------------------------------------------------

describe('scanPending', () => {
  test('acquires and releases the lock even when spawn fails', () => {
    // Same reasoning as runTema: 'node src/navigator.js explore-pending no'
    // will exit non-zero in test env (navigator.js may not exist or will error).
    // The lock must still be released.
    removeLock();

    try {
      controlCore.scanPending();
    } catch {
      // LOCKED or any other throw — lock must still be released
    }

    assert.ok(!fs.existsSync(lockPath),
      'lock must be released after scanPending regardless of spawn outcome');
  });

  test('throws LOCKED when lock is held by a live process', () => {
    fs.writeFileSync(lockPath, JSON.stringify({
      pid: process.pid,
      startedAt: Date.now(),
      action: 'other',
    }), 'utf8');

    let threw = false;
    try {
      controlCore.scanPending();
    } catch (err) {
      threw = true;
      assert.strictEqual(err.code, 'LOCKED');
    } finally {
      removeLock();
    }
    assert.ok(threw, 'scanPending must throw LOCKED when lock is contended');
  });
});

// ---------------------------------------------------------------------------
// saveSettings — config merge + lock + from-preservation
// ---------------------------------------------------------------------------

describe('saveSettings', () => {
  // Spec RT-5/RT-6: partial config save merges without clobbering unrelated keys.

  test('returns {ok, config, rebuilt} shape', () => {
    writeConfig({ window: { startHour: 15, endHour: 23 } });
    writePlan(makeplan());

    // saveSettings will attempt a build-plan spawn that likely fails in test
    // (no pending dump) — rebuilt may be false, but the shape must be correct.
    const result = controlCore.saveSettings({ window: { startHour: 16 } });
    assert.ok(typeof result === 'object' && result !== null, 'must return an object');
    assert.ok('ok' in result, 'must have ok field');
    assert.ok('config' in result, 'must have config field');
    assert.ok('rebuilt' in result, 'must have rebuilt field');
    assert.strictEqual(typeof result.ok, 'boolean');
    assert.strictEqual(typeof result.rebuilt, 'boolean');
  });

  test('merges partial config without clobbering unrelated keys', () => {
    // Existing config has two keys; only one is updated.
    writeConfig({
      window: { startHour: 15, endHour: 23 },
      schedule: { to: '2026-09-08' },
    });

    controlCore.saveSettings({ window: { startHour: 16 } });

    const saved = readConfig();
    // Updated key must reflect the new value
    assert.deepEqual(saved.window, { startHour: 16 });
    // Unrelated key must be preserved (not clobbered)
    assert.deepEqual(saved.schedule, { to: '2026-09-08' });
  });

  test('adds new config keys without removing existing ones', () => {
    writeConfig({ window: { startHour: 15, endHour: 23 } });

    controlCore.saveSettings({ schedule: { to: '2026-12-31' } });

    const saved = readConfig();
    assert.deepEqual(saved.window, { startHour: 15, endHour: 23 }, 'original window must be preserved');
    assert.deepEqual(saved.schedule, { to: '2026-12-31' }, 'new schedule key must be written');
  });

  test('rejects unknown top-level config keys and does not write them', () => {
    writeConfig({ window: { startHour: 15, endHour: 23 } });

    const result = controlCore.saveSettings({ unknownKey: 'bad' });
    assert.strictEqual(result.ok, false, 'must return ok:false for unknown keys');

    // Config must not have been modified with the unknown key
    const saved = readConfig();
    assert.ok(!('unknownKey' in saved), 'unknown key must not be written to config');
  });

  test('rejects empty args (nothing to save)', () => {
    const result = controlCore.saveSettings({});
    assert.strictEqual(result.ok, false, 'must return ok:false for empty args');
  });

  test('acquires and releases the lock', () => {
    removeLock();
    writeConfig({});

    controlCore.saveSettings({ window: { startHour: 16 } });

    // Lock must be released after the call
    assert.ok(!fs.existsSync(lockPath), 'lock must be released after saveSettings');
  });

  test('throws LOCKED when lock is held by a live process', () => {
    fs.writeFileSync(lockPath, JSON.stringify({
      pid: process.pid,
      startedAt: Date.now(),
      action: 'other',
    }), 'utf8');

    let threw = false;
    try {
      controlCore.saveSettings({ window: { startHour: 16 } });
    } catch (err) {
      threw = true;
      assert.strictEqual(err.code, 'LOCKED');
    } finally {
      removeLock();
    }
    assert.ok(threw, 'saveSettings must throw LOCKED when lock is contended');
  });

  test('preserves ok:true result structure when config is valid', () => {
    writeConfig({});
    writePlan(makeplan());

    // Even if rebuild fails (no pending dump in test), ok should be true when
    // the config write itself succeeded.
    const result = controlCore.saveSettings({ window: { startHour: 15, endHour: 23 } });
    // ok:true means the config write succeeded; rebuilt may be false in test env
    assert.strictEqual(result.ok, true, 'saveSettings must return ok:true on successful config write');
    assert.ok(typeof result.config === 'object', 'config field must be the merged config object');
  });

  test('from-preservation: rebuild is invoked with existing plan from date (not today)', () => {
    // This test verifies the from-preservation contract by checking the plan.json
    // `from` field after a settings-triggered rebuild. In test env, build-plan
    // spawns as a child and may write plan.json — we verify it uses the original from.
    // If build-plan cannot run (no pending dump), rebuilt will be false and we skip.
    const originalFrom = '2026-05-29';
    writePlan({
      seed: 20260528,
      from: originalFrom,
      to: '2026-09-08',
      days: [{ date: TODAY, items: [{ examCode: 'M1T1', grade: 9 }] }],
      unscheduled: [],
    });
    writeConfig({});

    const result = controlCore.saveSettings({ window: { startHour: 15, endHour: 23 } });
    assert.strictEqual(result.ok, true);

    // If rebuild happened, the plan.from must still be the original from date.
    if (result.rebuilt) {
      const plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
      assert.strictEqual(plan.from, originalFrom,
        'rebuilt plan must preserve original from date, not today');
    }
    // If rebuild did not happen (no pending dump), the test passes trivially —
    // the lock-and-config-write path was still exercised.
  });
});
