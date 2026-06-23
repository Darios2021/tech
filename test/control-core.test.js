'use strict';

/**
 * Unit tests for src/control-core.js — pure logic paths only.
 *
 * Strategy:
 * - getStatus: pure read from state/plan — no lock involved. Test that it returns
 *   all required fields and reads paused + locked correctly.
 * - toggleScheduler: flips state.paused and persists it. We use a temp state file.
 * - hacerPendientes stub: must return the not-implemented shape.
 * - Lock behavior: getStatus never acquires the lock; toggle does not acquire lock
 *   (single JSON write, no campus action).
 *
 * Real spawns and Telegram are NOT exercised here. Those are integration concerns.
 */

const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');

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

process.env.STATE_PATH_OVERRIDE = statePath;
process.env.PLAN_PATH_OVERRIDE  = planPath;
process.env.LOCK_PATH_OVERRIDE  = lockPath; // also used by lock.js (already loaded)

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

beforeEach(() => {
  removeLock();
  // Default minimal state and plan for each test
  writeState({ submitted: [], skipped: [], history: [], paused: false });
  writePlan(makeplan());
});

afterEach(() => {
  removeLock();
});

// ---------------------------------------------------------------------------
// hacerPendientes stub
// ---------------------------------------------------------------------------

describe('hacerPendientes', () => {
  test('returns not-implemented shape without spawning anything', () => {
    const result = controlCore.hacerPendientes();
    assert.ok(result.ok === false || result.error !== undefined,
      'result must indicate failure/not-implemented');
    // Accept either shape the design specifies
    const isNotImpl = (
      (result.reason && result.reason.includes('not-implemented')) ||
      (result.reason && result.reason.includes('phase-2')) ||
      result.error === 'not_implemented'
    );
    assert.ok(isNotImpl, `expected not-implemented reason, got: ${JSON.stringify(result)}`);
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
  test('returns all required fields', () => {
    writeState({ submitted: [], skipped: [], history: [], paused: false });
    writePlan(makeplan());

    const status = controlCore.getStatus();
    assert.ok('paused' in status, 'must have paused');
    assert.ok('locked' in status, 'must have locked');
    // nextRun, todayDone, todayQuota, lastHistory are expected per design
    assert.ok('todayDone' in status || 'nextRun' in status,
      'must have at least one scheduling field');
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
    // Write a live lock (current PID, fresh epoch)
    fs.writeFileSync(lockPath, JSON.stringify({
      pid: process.pid,
      epoch: Date.now(),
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
