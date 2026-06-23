'use strict';

/**
 * control-core.js — Action authority for the control panel.
 *
 * This is the single writer of actions and the only lock owner.
 * Panel (HTTP) and Telegram frontends call into this module; neither holds
 * business logic. Long-running campus work is delegated to child processes
 * (mirrors tick.js pattern) so the core never holds a browser open in-process.
 *
 * Exported actions:
 *   getStatus()                    — pure read, no lock
 *   toggleScheduler(on)            — flips paused in state file, no lock
 *   runTema({ module, topic, grade }) — acquires lock, spawns campus process
 *   scanPending()                  — acquires lock, spawns explore-pending
 *   hacerPendientes()              — stub (Phase 2, blocked on campus recon)
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const { decideTick, toLocalDateStr } = require('./scheduler-core');
const { loadConfig } = require('./config');
const { acquireLock, releaseLock, isLocked, readLock } = require('./lock');

const REPO_ROOT = path.join(__dirname, '..');

// ---------------------------------------------------------------------------
// Path resolution — env overrides allow unit tests to inject temp paths
// without touching real files
// ---------------------------------------------------------------------------

const STATE_PATH = process.env.STATE_PATH_OVERRIDE
  || path.join(REPO_ROOT, 'scheduler-state.json');

const PLAN_PATH = process.env.PLAN_PATH_OVERRIDE
  || path.join(REPO_ROOT, 'plan.json');

const CONFIG_PATH = process.env.CONFIG_PATH_OVERRIDE
  || path.join(REPO_ROOT, 'config.json');

// ---------------------------------------------------------------------------
// Local I/O helpers (do NOT reuse scheduler.js to avoid its process.exit)
// ---------------------------------------------------------------------------

function loadState() {
  if (!fs.existsSync(STATE_PATH)) {
    return { submitted: [], skipped: [], history: [] };
  }
  try {
    return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
  } catch {
    return { submitted: [], skipped: [], history: [] };
  }
}

function saveState(state) {
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2), 'utf8');
}

function loadPlan() {
  if (!fs.existsSync(PLAN_PATH)) return null;
  try {
    return JSON.parse(fs.readFileSync(PLAN_PATH, 'utf8'));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// getStatus — pure read, never acquires the lock
// ---------------------------------------------------------------------------

/**
 * Returns a snapshot of the scheduler's current state.
 * Safe to poll — no lock acquired, no side effects.
 *
 * Required fields per spec GET /status contract:
 *   { paused, nextRun, progress, lastResults, locked }
 * Additional fields are included as a superset for richer panel display.
 *
 * @returns {{ paused: boolean, nextRun: object|null,
 *             progress: { done: number, quota: number },
 *             lastResults: any[],
 *             locked: boolean, lockedBy: object|null,
 *             todayDone: number, todayQuota: number,
 *             lastHistory: any[] }}
 */
function getStatus() {
  const state = loadState();
  const plan  = loadPlan();
  const now   = new Date();

  const paused = Boolean(state.paused);

  // Derive scheduling decision (pure, cheap). Load config here and pass it
  // so decideTick stays pure (no file IO inside the pure function).
  const cfg = loadConfig();
  let nextRun = null;
  if (plan) {
    try {
      nextRun = decideTick({ plan, state, now, cfg });
    } catch {
      nextRun = { run: false, reason: 'error' };
    }
  }

  // Today's progress
  const todayStr = toLocalDateStr(now);
  const todayEntry = plan && plan.days ? plan.days.find(d => d.date === todayStr) : null;
  const todayQuota = todayEntry ? todayEntry.items.length : 0;
  const todayAttempts = (state.history || []).filter(
    h => h.at && toLocalDateStr(new Date(h.at)) === todayStr
  );
  const todayDone = new Set(
    todayAttempts
      .filter(h => h.result === 'ok' || h.result === 'submitted')
      .map(h => h.examCode)
  ).size;

  // Spec-required progress shape
  const progress = { done: todayDone, quota: todayQuota };

  // Lock snapshot — lockedBy uses startedAt per spec contract
  const locked   = isLocked();
  const lockedBy = locked ? readLock() : null;

  // Recent history tail (last 10) — also surfaced as lastResults (spec name)
  const lastHistory = (state.history || []).slice(-10);
  const lastResults = lastHistory;

  return { paused, nextRun, progress, lastResults, locked, lockedBy, todayDone, todayQuota, lastHistory };
}

// ---------------------------------------------------------------------------
// toggleScheduler — plain JSON write, no lock acquisition
// ---------------------------------------------------------------------------

/**
 * Pause or resume the scheduler by flipping state.paused.
 * On=true → paused:false (running). On=false → paused:true (paused).
 * No lock acquired — pausing must work even during a locked run.
 *
 * Atomic-ish: re-reads state immediately before saving and patches ONLY the
 * `paused` field to minimize clobbering tick.js history writes.
 *
 * @param {boolean} on - true = resume (paused:false), false = pause (paused:true)
 * @returns {{ paused: boolean }}
 */
function toggleScheduler(on) {
  // Re-read immediately before saving to get the freshest copy (minimises
  // clobber window against tick.js concurrent history writes).
  const state = loadState();
  state.paused = !on;
  saveState(state);
  return { paused: state.paused };
}

// ---------------------------------------------------------------------------
// runTema — acquires lock, spawns campus process
// ---------------------------------------------------------------------------

/**
 * Run the exam pipeline for a specific topic.
 * Acquires the lock, spawns the headless exam process, then releases the lock.
 *
 * @param {{ module: number, topic: number, grade: number }} opts
 * @returns {{ ok: boolean, reason?: string, output?: string }}
 * @throws {Error} code='LOCKED', err.lockedBy={pid,startedAt,action} when the lock
 *                 is held by a live process (lock contention)
 */
function runTema({ module: mod, topic, grade }) {
  // Validate args before acquiring the lock
  if (!Number.isInteger(mod) || mod < 1) {
    return { ok: false, reason: 'invalid-args', detail: 'module must be a positive integer' };
  }
  if (!Number.isInteger(topic) || topic < 1) {
    return { ok: false, reason: 'invalid-args', detail: 'topic must be a positive integer' };
  }
  if (![8, 9, 10].includes(grade)) {
    return { ok: false, reason: 'invalid-args', detail: 'grade must be 8, 9, or 10' };
  }

  acquireLock('run-tema');
  try {
    const cmd = `claude -p "/hacer-tema-headless ${mod} ${topic} ${grade}" --settings .claude/settings.json --permission-mode dontAsk`;
    const res = spawnSync(cmd, {
      cwd: REPO_ROOT,
      shell: true,
      encoding: 'utf8',
      timeout: 55 * 60 * 1000, // 55-minute ceiling (same as tick.js)
    });

    if (res.error) {
      return { ok: false, reason: 'spawn-error', detail: String(res.error) };
    }
    if (res.status !== 0) {
      return { ok: false, reason: 'non-zero-exit', code: res.status, stderr: res.stderr };
    }

    // Read result file if available
    const resultPath = path.join(REPO_ROOT, 'dumps', `do-result-M${mod}T${topic}.json`);
    let result = null;
    if (fs.existsSync(resultPath)) {
      try { result = JSON.parse(fs.readFileSync(resultPath, 'utf8')); } catch { /* ignore */ }
    }

    return { ok: true, result };
  } finally {
    releaseLock();
  }
}

// ---------------------------------------------------------------------------
// scanPending — acquires lock, spawns explore-pending
// ---------------------------------------------------------------------------

/**
 * Invoke the explore-pending flow and return a summary of the latest pending dump.
 * Acquires the lock to avoid concurrent campus access.
 *
 * @returns {{ ok: boolean, pendingCount?: number, reason?: string }}
 * @throws {Error} code='LOCKED', err.lockedBy={pid,startedAt,action} when the lock
 *                 is held by a live process (lock contention)
 */
function scanPending() {
  acquireLock('scan');
  try {
    const cmd = 'node src/navigator.js explore-pending no';
    const res = spawnSync(cmd, {
      cwd: REPO_ROOT,
      shell: true,
      encoding: 'utf8',
      timeout: 6 * 60 * 1000, // 6-minute ceiling (mirrors tick.js resolveUnlockedExam)
    });

    if (res.error) {
      return { ok: false, reason: 'spawn-error', detail: String(res.error) };
    }
    if (res.status !== 0) {
      return { ok: false, reason: 'non-zero-exit', code: res.status, stderr: res.stderr };
    }

    // Find the latest pending dump
    const dumpsDir = path.join(REPO_ROOT, 'dumps');
    let latestPending = null;
    if (fs.existsSync(dumpsDir)) {
      const files = fs.readdirSync(dumpsDir)
        .filter(f => f.startsWith('pending-') && f.endsWith('.json'))
        .sort()
        .reverse();
      if (files.length > 0) {
        try {
          latestPending = JSON.parse(fs.readFileSync(path.join(dumpsDir, files[0]), 'utf8'));
        } catch { /* ignore */ }
      }
    }

    return { ok: true, pendingCount: Array.isArray(latestPending) ? latestPending.length : null };
  } finally {
    releaseLock();
  }
}

// ---------------------------------------------------------------------------
// saveSettings — merge config.json and rebuild plan (spec RT-5/RT-6)
// ---------------------------------------------------------------------------

/**
 * Known top-level keys in config.json. Any key not in this set is rejected.
 * Matches the schema in src/config.js DEFAULTS.
 */
const KNOWN_CONFIG_KEYS = new Set(['window', 'dailyQuota', 'grade', 'schedule']);

/**
 * Validate and persist a partial config update, then rebuild the study plan
 * preserving the original start date.
 *
 * Acquires the lock before writing (settings + rebuild must not collide with
 * a live exam run that is writing scheduler-state.json).
 *
 * @param {object} partialConfig - Only known config keys are accepted.
 * @returns {{ ok: boolean, config?: object, rebuilt: boolean, reason?: string }}
 * @throws {Error} code='LOCKED' when the lock is held by a live process
 */
function saveSettings(partialConfig) {
  // Validate args: must not be empty and must contain only known keys.
  const keys = Object.keys(partialConfig || {});
  if (keys.length === 0) {
    return { ok: false, reason: 'empty-args', rebuilt: false };
  }
  const unknownKeys = keys.filter(k => !KNOWN_CONFIG_KEYS.has(k));
  if (unknownKeys.length > 0) {
    return { ok: false, reason: 'unknown-keys', unknownKeys, rebuilt: false };
  }

  acquireLock('settings');
  try {
    // Read existing config (full merge target)
    let existing = {};
    try {
      existing = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
      if (!existing || typeof existing !== 'object' || Array.isArray(existing)) {
        existing = {};
      }
    } catch { /* missing or invalid — start from empty */ }

    // Shallow merge: top-level keys from partialConfig replace their counterparts
    // in existing, but other keys are preserved (not clobbered).
    const merged = Object.assign({}, existing, partialConfig);
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(merged, null, 2), 'utf8');

    // Rebuild plan with from-preservation.
    // Read the existing plan to extract its original `from` and `seed` so the
    // rebuild does not re-slot already-past days (design ADR-6).
    let rebuilt = false;
    const plan = loadPlan();
    if (plan && plan.from) {
      const fromArg = plan.from;
      const seedArg = plan.seed !== undefined ? String(plan.seed) : '20260528';
      const planPathArg = PLAN_PATH;

      // Invoke build-plan.js as a child process (mirrors runTema/scanPending pattern).
      // Pass --plan-out to redirect plan.json to the PLAN_PATH override (for tests).
      // build-plan.js defaults to writing REPO_ROOT/plan.json, so in tests we must
      // override it via PLAN_PATH_OVERRIDE env (already set before control-core loaded).
      const cmd = `node "${path.join(REPO_ROOT, 'scripts', 'build-plan.js')}" --from "${fromArg}" --seed "${seedArg}"`;
      const buildEnv = Object.assign({}, process.env);
      const res = spawnSync(cmd, {
        cwd: REPO_ROOT,
        shell: true,
        encoding: 'utf8',
        timeout: 30 * 1000, // 30-second ceiling for a local build
        env: buildEnv,
      });
      rebuilt = !res.error && res.status === 0;
    }

    return { ok: true, config: merged, rebuilt };
  } finally {
    releaseLock();
  }
}

// ---------------------------------------------------------------------------
// hacerPendientes — Phase 2 STUB
// ---------------------------------------------------------------------------

/**
 * Stub for the hacer-pendientes feature (Phase 2).
 * BLOCKED until live campus recon confirms view-tracking via page.goto.
 * Returns the exact spec contract without any side effects.
 *
 * @returns {{ error: 'not_implemented', reason: 'pending_recon' }}
 */
function hacerPendientes() {
  return { error: 'not_implemented', reason: 'pending_recon' };
}

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

module.exports = {
  getStatus,
  toggleScheduler,
  runTema,
  scanPending,
  saveSettings,
  hacerPendientes,
};
