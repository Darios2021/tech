'use strict';

/**
 * Shared concurrency lock for scheduler actions.
 *
 * Lock file location: dumps/scheduler.lock (default), or LOCK_PATH_OVERRIDE env var
 * for testing. Lock payload: { pid, epoch, action }.
 *
 * Stale detection: a lock is stale (reclaimable) if:
 *   - The recorded PID is not running (process.kill(pid, 0) throws ESRCH), OR
 *   - The epoch is older than 70 minutes (exam + margin ceiling).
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
 * @returns {{ pid: number, epoch: number, action: string } | null}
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
  if (Date.now() - l.epoch > STALE_MS) return false;

  // Stale by dead PID
  try {
    process.kill(l.pid, 0); // signal 0 = existence check, no actual signal sent
    return true;             // PID is alive
  } catch {
    return false;            // ESRCH = no such process → stale
  }
}

/**
 * Acquire the lock for the given action name. Throws an error with code 'LOCKED'
 * if the lock is currently held by a live process.
 *
 * Reclaims stale locks automatically (by overwriting them) before writing.
 * Uses a write-then-re-read-then-compare-PID pattern to narrow the TOCTOU window.
 *
 * @param {string} action - Human-readable label for who holds the lock
 * @throws {Error} code='LOCKED' if the lock is live, or if TOCTOU re-read detects a race
 */
function acquireLock(action) {
  if (isLocked()) {
    const err = new Error('locked');
    err.code = 'LOCKED';
    throw err;
  }

  // Write our lock entry
  const payload = JSON.stringify({ pid: process.pid, epoch: Date.now(), action });
  fs.writeFileSync(LOCK_PATH, payload, 'utf8');

  // Re-read to detect TOCTOU races: if another process wrote between our isLocked()
  // check and our writeFileSync, the file will contain a foreign PID.
  const back = readLock();
  if (!back || back.pid !== process.pid) {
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
