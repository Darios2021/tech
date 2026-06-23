'use strict';

const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

// ---------------------------------------------------------------------------
// Test-local lock path — avoids stomping on a real lock in dumps/
// ---------------------------------------------------------------------------

let tmpDir;
let lockPath;
let lock; // module under test — required AFTER env var is set

// We control which lock file lock.js uses via LOCK_PATH env var (set before require).
// Re-requiring with a fresh path for each suite run would require cache busting.
// Instead we set it once before all tests and ensure tmpDir is unique per run.

tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tech-lock-test-'));
lockPath = path.join(tmpDir, 'scheduler.lock');
process.env.LOCK_PATH_OVERRIDE = lockPath;

// Require after setting env so the module picks up the override
lock = require('../src/lock');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function writeLock(payload) {
  fs.writeFileSync(lockPath, JSON.stringify(payload), 'utf8');
}

function lockExists() {
  return fs.existsSync(lockPath);
}

// ---------------------------------------------------------------------------
// Cleanup between tests
// ---------------------------------------------------------------------------

beforeEach(() => {
  // Remove any leftover lock file from a prior test
  try { fs.unlinkSync(lockPath); } catch { /* ok if absent */ }
});

afterEach(() => {
  // Same — guarantee isolation
  try { fs.unlinkSync(lockPath); } catch { /* ok */ }
});

// ---------------------------------------------------------------------------
// acquireLock — happy path
// ---------------------------------------------------------------------------

describe('acquireLock', () => {
  test('succeeds when no lock file exists', () => {
    // Should not throw
    assert.doesNotThrow(() => lock.acquireLock('test-action'));
    // Lock file must exist after acquiring
    assert.ok(lockExists(), 'lock file should exist after acquire');
    lock.releaseLock();
  });

  test('lock file contains pid, startedAt, and action', () => {
    lock.acquireLock('my-action');
    const raw = fs.readFileSync(lockPath, 'utf8');
    const payload = JSON.parse(raw);
    assert.strictEqual(payload.pid, process.pid);
    assert.strictEqual(payload.action, 'my-action');
    assert.ok(typeof payload.startedAt === 'number', 'startedAt should be a number');
    assert.ok(payload.startedAt > 0, 'startedAt should be positive');
    assert.ok(!('epoch' in payload), 'epoch field must not exist (renamed to startedAt)');
    lock.releaseLock();
  });

  test('throws LOCKED when lock is held by a live PID', () => {
    // Write a lock held by the current process (definitely alive)
    writeLock({ pid: process.pid, startedAt: Date.now(), action: 'other' });
    assert.throws(
      () => lock.acquireLock('new-action'),
      (err) => {
        assert.strictEqual(err.code, 'LOCKED');
        return true;
      }
    );
    // Lock file should not be modified (still contains original PID)
    const raw = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    assert.strictEqual(raw.action, 'other');
  });
});

// ---------------------------------------------------------------------------
// Stale detection — age > 70 minutes
// ---------------------------------------------------------------------------

describe('stale lock by age', () => {
  test('a lock older than 70 minutes is reclaimable (does not block acquire)', () => {
    // Use 71 min + 1 s to be safely past the threshold (no clock-race risk)
    const staleStartedAt = Date.now() - (70 * 60 * 1000 + 1000);
    writeLock({ pid: process.pid, startedAt: staleStartedAt, action: 'old-action' });

    // Must NOT throw — stale lock is reclaimed
    assert.doesNotThrow(() => lock.acquireLock('new-action'));
    // New lock must be written with current PID
    const raw = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    assert.strictEqual(raw.pid, process.pid);
    assert.strictEqual(raw.action, 'new-action');
    lock.releaseLock();
  });

  test('a lock well within the live window is NOT stale (still blocks)', () => {
    // Use 69 min to be safely within the live window (no clock-race risk)
    const liveStartedAt = Date.now() - (69 * 60 * 1000);
    writeLock({ pid: process.pid, startedAt: liveStartedAt, action: 'border' });

    // Should still be considered live (safely below the > 70 min threshold)
    assert.throws(
      () => lock.acquireLock('new-action'),
      (err) => {
        assert.strictEqual(err.code, 'LOCKED');
        return true;
      }
    );
  });
});

// ---------------------------------------------------------------------------
// Stale detection — dead PID (ESRCH)
// ---------------------------------------------------------------------------

describe('stale lock by dead PID', () => {
  test('a lock with a non-running PID is reclaimable', () => {
    // Spawn a short-lived child and wait for it to exit so we have a
    // genuinely-dead PID — no heuristics, no vacuous return.
    const child = spawnSync(process.execPath, ['-e', 'process.exit(0)'], {
      encoding: 'utf8',
    });
    const deadPid = child.pid;

    writeLock({ pid: deadPid, startedAt: Date.now(), action: 'ghost' });

    assert.doesNotThrow(() => lock.acquireLock('new-action'));
    const raw = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    assert.strictEqual(raw.pid, process.pid);
    lock.releaseLock();
  });
});

// ---------------------------------------------------------------------------
// TOCTOU guard — re-read after write
// ---------------------------------------------------------------------------

describe('TOCTOU re-read guard', () => {
  test('acquire rejects if the file was overwritten by a foreign PID after the initial write', () => {
    // Simulate a race: after lock.js writes its PID, another process wins.
    // We achieve this by patching fs.writeFileSync temporarily to also write
    // a foreign PID into the file so the re-read sees a different PID.
    const originalWrite = fs.writeFileSync.bind(fs);
    let intercepted = false;
    const foreignPid = process.pid + 1; // just needs to be != process.pid

    // Monkey-patch: after the first write to lockPath, overwrite with a foreign PID
    fs.writeFileSync = function (filePath, data, enc) {
      originalWrite(filePath, data, enc);
      if (!intercepted && filePath === lockPath) {
        intercepted = true;
        // Overwrite immediately so re-read sees foreign PID
        originalWrite(lockPath, JSON.stringify({ pid: foreignPid, startedAt: Date.now(), action: 'foreign' }), 'utf8');
      }
    };

    let threw = false;
    try {
      lock.acquireLock('my-action');
    } catch (err) {
      threw = true;
      assert.strictEqual(err.code, 'LOCKED');
    } finally {
      fs.writeFileSync = originalWrite;
    }

    assert.ok(threw, 'should have thrown LOCKED due to TOCTOU re-read detecting foreign PID');
  });
});

// ---------------------------------------------------------------------------
// releaseLock — idempotent
// ---------------------------------------------------------------------------

describe('releaseLock', () => {
  test('deletes the lock file', () => {
    lock.acquireLock('release-test');
    assert.ok(lockExists());
    lock.releaseLock();
    assert.ok(!lockExists(), 'lock file should be gone after release');
  });

  test('is idempotent — calling twice does not throw', () => {
    lock.acquireLock('idempotent-test');
    lock.releaseLock();
    assert.doesNotThrow(() => lock.releaseLock());
  });

  test('does not throw when no lock file exists', () => {
    assert.doesNotThrow(() => lock.releaseLock());
  });
});

// ---------------------------------------------------------------------------
// isLocked
// ---------------------------------------------------------------------------

describe('isLocked', () => {
  test('returns false when no lock file exists', () => {
    assert.strictEqual(lock.isLocked(), false);
  });

  test('returns true when lock is held by a live PID within age limit', () => {
    writeLock({ pid: process.pid, startedAt: Date.now(), action: 'live' });
    assert.strictEqual(lock.isLocked(), true);
  });

  test('returns false when lock is stale by age', () => {
    writeLock({ pid: process.pid, startedAt: Date.now() - (70 * 60 * 1000 + 1000), action: 'old' });
    assert.strictEqual(lock.isLocked(), false);
  });

  test('returns false when lock PID is not running', () => {
    // Use a genuinely-dead PID from a completed child process — no vacuous return.
    const child = spawnSync(process.execPath, ['-e', 'process.exit(0)'], {
      encoding: 'utf8',
    });
    const deadPid = child.pid;

    writeLock({ pid: deadPid, startedAt: Date.now(), action: 'dead' });
    assert.strictEqual(lock.isLocked(), false);
  });
});

// ---------------------------------------------------------------------------
// readLock
// ---------------------------------------------------------------------------

describe('readLock', () => {
  test('returns null when no lock file exists', () => {
    assert.strictEqual(lock.readLock(), null);
  });

  test('returns the parsed lock payload when lock exists', () => {
    const payload = { pid: process.pid, startedAt: Date.now(), action: 'read-test' };
    writeLock(payload);
    const result = lock.readLock();
    assert.deepEqual(result, payload);
  });
});
