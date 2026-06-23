'use strict';

/**
 * Shared concurrency lock for scheduler actions.
 *
 * Lock file location: dumps/scheduler.lock (default), or LOCK_PATH_OVERRIDE env var
 * for testing. Lock payload: { pid, startedAt, action }.
 *
 * Stale detection: a lock is stale (reclaimable) if:
 *   - The recorded PID is not running (process.kill(pid, 0) throws ESRCH), OR
 *   - startedAt is older than 70 minutes (exam + margin ceiling).
 *   NOTE: process.kill(pid, 0) throwing EPERM means the process EXISTS but is owned
 *   by another user — treat as alive (still locked). Only ESRCH means the process is
 *   gone (stale).
 *
 * TOCTOU mitigation: after writing the lock file, re-read it and compare PIDs.
 * If the re-read shows a foreign PID, throw LOCKED (another process won the race).
 *
 * Usage (caller must use try/finally):
 *   acquireLock('action-name');
 *   try {
 *     // ... do work ...
 *   } finally {
 *     releaseLock();
 *   }
 */

const fs = require('fs');
const path = require('path');

// Allow tests to inject a custom lock path via env var
const LOCK_PATH = process.env.LOCK_PATH_OVERRIDE
  || path.join(__dirname, '..', 'dumps', 'scheduler.lock');

const STALE_MS = 70 * 60 * 1000; // 70 minutes in milliseconds

/**
 * Read and parse the lock file. Returns the payload object or null if absent/invalid.
 * @returns {{ pid: number, startedAt: number, action: string } | null}
 */
function readLock() {
  try {
    return JSON.parse(fs.readFileSync(LOCK_PATH, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * True if the lock is currently held by a live, non-stale process.
 * Returns false when: no lock file, stale by age, or PID is not running.
 * @returns {boolean}
 */
function isLocked() {
  const l = readLock();
  if (!l) return false;

  // Stale by age (> 70 minutes)
  if (Date.now() - l.startedAt > STALE_MS) return false;

  // PID liveness check: signal 0 = existence check, no actual signal sent.
  // EPERM means the process EXISTS (owned by another user) → treat as alive.
  // ESRCH means the process is gone → stale.
  try {
    process.kill(l.pid, 0);
    return true; // PID is alive
  } catch (e) {
    if (e.code === 'EPERM') return true; // exists, different owner → still locked
    return false;                         // ESRCH = no such process → stale
  }
}

/**
 * Acquire the lock for the given action name. Throws an error with code 'LOCKED'
 * if the lock is currently held by a live process.
 *
 * Reclaims stale locks automatically (by overwriting them) before writing.
 * Uses a write-then-re-read-then-compare-PID pattern to narrow the TOCTOU window.
 * On TOCTOU race detection, calls releaseLock() before throwing to avoid orphaning
 * our own PID in the file.
 *
 * @param {string} action - Human-readable label for who holds the lock
 * @throws {Error} code='LOCKED', err.lockedBy={pid,startedAt,action} if the lock is live,
 *                 or if TOCTOU re-read detects a race
 */
function acquireLock(action) {
  if (isLocked()) {
    const err = new Error('locked');
    err.code = 'LOCKED';
    err.lockedBy = readLock(); // attach for panel.js 409 body without a second read
    throw err;
  }

  // Write our lock entry
  const payload = JSON.stringify({ pid: process.pid, startedAt: Date.now(), action });
  fs.writeFileSync(LOCK_PATH, payload, 'utf8');

  // Re-read to detect TOCTOU races: if another process wrote between our isLocked()
  // check and our writeFileSync, the file will contain a foreign PID.
  const back = readLock();
  if (!back || back.pid !== process.pid) {
    // If the file is absent (!back) our write was already gone — nothing to clean up.
    // If back.pid !== process.pid the file holds the WINNER's valid lock entry — do NOT
    // delete it (that would break the winner's campus session). Our own write was
    // overwritten; no orphan remains on our side.
    if (!back) releaseLock(); // file absent: safe no-op, just ensures consistency
    const err = new Error('lock-race');
    err.code = 'LOCKED';
    throw err;
  }
}

/**
 * Release the lock by deleting the lock file.
 * Idempotent — safe to call even if the file is already gone.
 */
function releaseLock() {
  try {
    fs.unlinkSync(LOCK_PATH);
  } catch {
    // Lock already gone — that is fine
  }
}

module.exports = { acquireLock, releaseLock, isLocked, readLock };
