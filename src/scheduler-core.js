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
 * True if `now` is within the study window [15:00, 23:00) local time.
 * @param {Date} now
 */
function isWithinWindow(now) {
  const h = now.getHours();
  return h >= 15 && h < 23;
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
 * - Weekday → integer in [3,5] averaging ~4.0, never > 5
 *   Strategy: 3 → 25%, 4 → 50%, 5 → 25%.
 *   Expected = 3*0.25 + 4*0.50 + 5*0.25 = 4.00 ✓
 *   Chosen so the 238 pending topics fit between 2026-06-10 and 2026-09-08
 *   (60 weekdays × 4.0 + 13 Saturdays ≈ 253 capacity vs 238 needed → cushion).
 * @param {string} dateStr
 * @param {() => number} rng
 * @returns {number}
 */
function dailyQuota(dateStr, rng) {
  if (isDayOff(dateStr)) return 0;
  if (isSaturday(dateStr)) return 1;

  // Weekday
  const v = rng();
  if (v < 0.25) return 3;
  if (v < 0.75) return 4; // 0.50 probability
  return 5;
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
 * Core "should I run a topic right now?" decision.
 *
 * @param {object} opts
 * @param {{ days: Array<{date:string, items:Array<{examCode:string,grade:number}>}> }} opts.plan
 * @param {{ submitted: string[], skipped: string[], history: any[] }} opts.state
 * @param {Date} opts.now
 * @returns {{ run: boolean, reason: string, examCode?: string, grade?: number }}
 */
function decideTick({ plan, state, now }) {
  if (!isWithinWindow(now)) {
    return { run: false, reason: 'outside-window' };
  }

  const todayStr = toLocalDateStr(now);
  const todayEntry = plan.days.find(d => d.date === todayStr);

  if (!todayEntry) {
    return { run: false, reason: 'no-plan-today' };
  }

  const done = new Set([...state.submitted, ...state.skipped]);

  // First item not yet done
  const next = todayEntry.items.find(item => !done.has(item.examCode));

  if (!next) {
    return { run: false, reason: 'quota-met-today' };
  }

  return { run: true, reason: 'ready', examCode: next.examCode, grade: next.grade };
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
  toLocalDateStr,
};
