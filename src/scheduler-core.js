'use strict';

// ---------------------------------------------------------------------------
// Deterministic PRNG — standard mulberry32
// ---------------------------------------------------------------------------

/**
 * Returns a seeded PRNG function that yields floats in [0, 1).
 * @param {number} seed
 * @returns {() => number}
 */
function mulberry32(seed) {
  let s = seed >>> 0; // ensure uint32
  return function () {
    s += 0x6d2b79f5;
    let z = s;
    z = Math.imul(z ^ (z >>> 15), z | 1);
    z ^= z + Math.imul(z ^ (z >>> 7), z | 61);
    z = (z ^ (z >>> 14)) >>> 0;
    return z / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Calendar constants
// ---------------------------------------------------------------------------

/**
 * Pre-chosen fixed days off (holidays / random off-days), ISO date strings.
 * These are in addition to all Sundays.
 */
const FIXED_DAYS_OFF = [
  '2026-06-09',
  '2026-06-23',
  '2026-07-07',
  '2026-07-22',
  '2026-08-04',
  '2026-08-18',
];

const FIXED_DAYS_OFF_SET = new Set(FIXED_DAYS_OFF);

// ---------------------------------------------------------------------------
// Config defaults for decideTick (hardcoded fallback — no file IO)
//
// These match the values in src/config.js DEFAULTS. Callers (tick.js,
// control-core.getStatus) should load config and pass `cfg` explicitly; when
// they omit it (e.g. in tests or legacy call sites) these defaults preserve
// the original behavior without reading from disk.
// ---------------------------------------------------------------------------

const DECIDE_TICK_DEFAULTS = {
  window: { startHour: 15, endHour: 23 },
  dailyQuota: { weekday: [4, 5], saturday: 1, sunday: 0 },
  grade: { weights: { '8': 0.25, '9': 0.50, '10': 0.25 } },
  schedule: { to: '2026-09-08' },
};

// ---------------------------------------------------------------------------
// Date helpers
// ---------------------------------------------------------------------------

/**
 * Convert a Date object to 'YYYY-MM-DD' using LOCAL time (avoids UTC drift).
 * @param {Date} date
 * @returns {string}
 */
function toLocalDateStr(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Parse a 'YYYY-MM-DD' string to a Date in LOCAL time.
 * Using new Date(y, m-1, d) avoids any UTC offset issues.
 * @param {string} dateStr
 * @returns {Date}
 */
function parseLocalDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d);
}

// ---------------------------------------------------------------------------
// Day classification
// ---------------------------------------------------------------------------

/**
 * True if the date is a Sunday OR in FIXED_DAYS_OFF.
 * @param {string} dateStr - 'YYYY-MM-DD'
 */
function isDayOff(dateStr) {
  if (FIXED_DAYS_OFF_SET.has(dateStr)) return true;
  const d = parseLocalDate(dateStr);
  return d.getDay() === 0; // 0 = Sunday
}

/**
 * True if the date is a Saturday.
 * @param {string} dateStr - 'YYYY-MM-DD'
 */
function isSaturday(dateStr) {
  const d = parseLocalDate(dateStr);
  return d.getDay() === 6;
}

// ---------------------------------------------------------------------------
// Window check
// ---------------------------------------------------------------------------

/**
 * True if `now` is within the configured study window.
 * Defaults to [15:00, 23:00) local time when startHour/endHour are not provided.
 * @param {Date} now
 * @param {number} [startHour=15]
 * @param {number} [endHour=23]
 */
function isWithinWindow(now, startHour = 15, endHour = 23) {
  const h = now.getHours();
  return h >= startHour && h < endHour;
}

// ---------------------------------------------------------------------------
// Grade picker
// ---------------------------------------------------------------------------

/**
 * Returns 8, 9, or 10 with a distribution whose mean ≈ 9.0.
 * Distribution: 8 → 25%, 9 → 50%, 10 → 25%  → mean = 9.0 exactly.
 * @param {() => number} rng
 * @returns {8|9|10}
 */
function pickGrade(rng) {
  const v = rng();
  if (v < 0.25) return 8;
  if (v < 0.75) return 9;
  return 10;
}

// ---------------------------------------------------------------------------
// Daily quota
// ---------------------------------------------------------------------------

/**
 * How many exams to do on a given day.
 * - Day off / Sunday → 0
 * - Saturday → 1 (light day)
 * - Weekday → 4 or 5, averaging ~4.45 (never 3, never > 5)
 *   Strategy: 4 → 55%, 5 → 45%.
 *   Expected = 4*0.55 + 5*0.45 = 4.45 ✓
 *   Raised from 4.0 so the 237 remaining topics fit when starting late
 *   (2026-06-18 → 2026-09-08). The mean alone wasn't enough: this seed's realized
 *   path fell ~8 short of the deadline, so the floor was lifted to 4 (drop the 3s),
 *   landing the last topic on 2026-09-04 with cushion.
 * @param {string} dateStr
 * @param {() => number} rng
 * @returns {number}
 */
function dailyQuota(dateStr, rng) {
  if (isDayOff(dateStr)) return 0;
  if (isSaturday(dateStr)) return 1;

  // Weekday
  const v = rng();
  if (v < 0.55) return 4; // 0.55 probability
  return 5;               // 0.45 probability
}

// ---------------------------------------------------------------------------
// Plan builder
// ---------------------------------------------------------------------------

/**
 * Build a deterministic study calendar.
 *
 * @param {object} opts
 * @param {Array<{examCode: string}>} opts.pending - Flattened pending topics, already ordered
 * @param {number} [opts.seed=20260528]
 * @param {string} opts.from - REQUIRED 'YYYY-MM-DD'. The CLI injects today; there is no
 *   hardcoded default on purpose — a stale start date silently wastes capacity.
 * @param {string} [opts.to='2026-09-08']
 * @returns {{ seed: number, from: string, to: string, days: Array<{date: string, items: Array<{examCode: string, grade: number}>}>, unscheduled: string[] }}
 */
function buildPlan({ pending, seed = 20260528, from, to = '2026-09-08' }) {
  if (!from) throw new Error('buildPlan: `from` is required (the CLI must inject today).');
  const rng = mulberry32(seed);
  const days = [];

  let idx = 0; // pointer into pending array
  const total = pending.length;

  // Walk day by day
  const current = parseLocalDate(from);
  const end = parseLocalDate(to);

  while (current <= end && idx < total) {
    const dateStr = toLocalDateStr(current);
    const quota = dailyQuota(dateStr, rng);

    if (quota > 0 && idx < total) {
      const items = [];
      for (let i = 0; i < quota && idx < total; i++) {
        items.push({
          examCode: pending[idx].examCode,
          grade: pickGrade(rng),
        });
        idx++;
      }
      if (items.length > 0) {
        days.push({ date: dateStr, items });
      }
    }

    // Advance by one day
    current.setDate(current.getDate() + 1);
  }

  // Anything past the pointer didn't fit in the range — surface it, never drop silently.
  const unscheduled = pending.slice(idx).map(p => p.examCode);

  return { seed, from, to, days, unscheduled };
}

// ---------------------------------------------------------------------------
// Tick decision
// ---------------------------------------------------------------------------

/**
 * Core "should I run an exam right now?" decision — CAPACITY MODEL.
 *
 * The campus unlocks exactly ONE exam at a time (a linear chain), and re-injected
 * failures reorder that chain, so a calendar that names SPECIFIC exams per day is
 * unreliable. Instead the plan sets only HOW MANY exams to do today and at WHAT
 * grade; the actual exam is whatever is currently unlocked, resolved live by the
 * driver from the real pending. This decision therefore counts today's SUCCESSFUL
 * submissions against today's quota and returns the next slot's grade — never an
 * examCode (the items[].examCode in the plan are a forecast only).
 *
 * Order of gates: outside-window → backoff → no-plan-today → quota-met-today
 * → too-soon (spacing) → ready. The cheapest/most-common reasons come first.
 *
 * @param {object} opts
 * @param {{ days: Array<{date:string, items:Array<{examCode:string,grade:number}>}> }} opts.plan
 * @param {{ submitted: string[], skipped: string[], history: any[], backoffUntil?: string|null }} opts.state
 * @param {Date} opts.now
 * @param {number} [opts.minGapMinutes=90] - Minimum gap between two exams the same day (verisimilitude)
 * @returns {{ run: boolean, reason: string, grade?: number, nextEligibleAt?: string }}
 */
function decideTick({ plan, state, now, minGapMinutes = 90, cfg }) {
  // Paused gate — MUST be first, before any other check (spec: Scheduler Pause Gate)
  if (state.paused) {
    return { run: false, reason: 'paused' };
  }

  // Resolve config: use the explicitly passed cfg, or fall back to the
  // hardcoded defaults (NO file IO). Callers should load config and pass cfg;
  // when cfg is omitted (legacy / tests), the hardcoded defaults preserve the
  // original behavior without any dependency on config.js or the filesystem.
  const resolvedCfg = cfg || DECIDE_TICK_DEFAULTS;
  const { startHour, endHour } = resolvedCfg.window;

  if (!isWithinWindow(now, startHour, endHour)) {
    return { run: false, reason: 'outside-window' };
  }

  // After a failure we hold off until backoffUntil to avoid hammering a broken campus/session.
  if (state.backoffUntil && now.getTime() < new Date(state.backoffUntil).getTime()) {
    return { run: false, reason: 'backoff', nextEligibleAt: state.backoffUntil };
  }

  const todayStr = toLocalDateStr(now);
  const todayEntry = plan.days.find(d => d.date === todayStr);

  if (!todayEntry) {
    return { run: false, reason: 'no-plan-today' };
  }

  const quotaToday = todayEntry.items.length;

  // All of today's attempts (used for both quota counting and spacing). Only
  // today's entries count — yesterday's late attempt must not gate this morning.
  const todayAttempts = (state.history || []).filter(
    h => h.at && toLocalDateStr(new Date(h.at)) === todayStr
  );
  // A slot is consumed only by a SUCCESSFUL submission; failures retry (after backoff).
  // Count DISTINCT exams passed today — a duplicate 'ok' for the same exam (e.g. a
  // late campus update + retry) must not burn two slots.
  const doneToday = new Set(
    todayAttempts
      .filter(h => h.result === 'ok' || h.result === 'submitted')
      .map(h => h.examCode)
  ).size;

  if (doneToday >= quotaToday) {
    return { run: false, reason: 'quota-met-today' };
  }

  // Spacing: if an exam was attempted TODAY (success OR failure) less than
  // minGapMinutes ago, wait — keeps the cadence human.
  if (todayAttempts.length > 0) {
    const lastAt = Math.max(...todayAttempts.map(h => new Date(h.at).getTime()));
    const gapMs = minGapMinutes * 60000;
    if (now.getTime() - lastAt < gapMs) {
      return { run: false, reason: 'too-soon', nextEligibleAt: new Date(lastAt + gapMs).toISOString() };
    }
  }

  // Grade comes from the slot; the examCode is decided by the driver (live unlocked).
  return { run: true, reason: 'ready', grade: todayEntry.items[doneToday].grade };
}

/**
 * Pure state transition after a tick attempt. Returns a NEW state (no mutation).
 * - Success ('ok'|'submitted') → add to submitted (once), clear backoff.
 * - Failure (anything else, e.g. 'aborted'|'failed') → keep out of submitted so it
 *   retries, and set backoffUntil = at + backoffMinutes.
 * The history entry is always appended.
 *
 * @param {{ submitted: string[], skipped: string[], history: any[], backoffUntil?: string|null }} state
 * @param {object} outcome
 * @param {string} outcome.examCode
 * @param {number} outcome.grade
 * @param {string} outcome.result - 'ok'|'submitted' for success, otherwise a failure label
 * @param {string} outcome.at - ISO timestamp of the attempt
 * @param {number} [outcome.backoffMinutes=30]
 * @returns {object} new state
 */
function recordResult(state, { examCode, grade, result, at, backoffMinutes = 30 }) {
  const ok = result === 'ok' || result === 'submitted';
  const submitted = ok && !state.submitted.includes(examCode)
    ? [...state.submitted, examCode]
    : [...state.submitted];
  const history = [...(state.history || []), { examCode, grade, result, at }];
  const backoffUntil = ok
    ? null
    : new Date(new Date(at).getTime() + backoffMinutes * 60000).toISOString();

  return {
    ...state,
    submitted,
    skipped: [...(state.skipped || [])],
    history,
    backoffUntil,
  };
}

// ---------------------------------------------------------------------------
// Adaptive safety margin
// ---------------------------------------------------------------------------

/**
 * Seconds to reserve before the exam timer runs out — the point at which the bot
 * stops trying to submit on its own and hands the exam to Mike (with answers) via
 * Telegram, leaving him time to finish by hand.
 *
 * margin = max(120, min(600, round(0.35 * remainingSec)))
 *   - floor 120s: the original anti-zero guard (never submit with < 2 min left)
 *   - ceiling 600s: the 10-min cushion Mike asked for
 *   - 35% of the timer: so short exams don't hand off almost everything
 *
 * @param {number} remainingSec - seconds left on the exam when it was opened
 * @returns {number} margin in seconds
 */
function computeSafetyMargin(remainingSec) {
  if (!Number.isFinite(remainingSec) || remainingSec <= 0) return 120;
  return Math.max(120, Math.min(600, Math.round(0.35 * remainingSec)));
}

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

module.exports = {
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
};
