'use strict';

/**
 * Runtime configuration loader with hardcoded fallbacks.
 *
 * Reads config.json (or CONFIG_PATH_OVERRIDE env var for tests) and deep-merges
 * it over the hardcoded defaults. Missing file or missing keys → use the default.
 * An empty {} config.json (the production starting state) is equivalent to all defaults.
 *
 * Schema (all keys optional — any absent key falls back to the default below):
 * {
 *   "window":     { "startHour": 15, "endHour": 23 },
 *   "dailyQuota": { "weekday": [4, 5], "saturday": 1, "sunday": 0 },
 *   "grade":      { "weights": { "8": 0.25, "9": 0.50, "10": 0.25 } },
 *   "schedule":   { "to": "2026-09-08" }
 * }
 *
 * NOTE: startDate/from is deliberately NOT in config — it is preserved from the
 * existing plan.json during rebuilds (design ADR-6).
 */

const fs = require('fs');
const path = require('path');

// Allow tests to inject a custom config path via env var
const CONFIG_PATH = process.env.CONFIG_PATH_OVERRIDE
  || path.join(__dirname, '..', 'config.json');

// ---------------------------------------------------------------------------
// Hardcoded defaults — match current hardcoded values in scheduler-core.js
// so that an empty config.json produces zero behavior change.
// ---------------------------------------------------------------------------
const DEFAULTS = {
  window: {
    startHour: 15,  // scheduler-core.js isWithinWindow: h >= 15
    endHour: 23,    // scheduler-core.js isWithinWindow: h < 23
  },
  dailyQuota: {
    weekday: [4, 5],  // scheduler-core.js dailyQuota: 4 or 5 (55%/45%)
    saturday: 1,
    sunday: 0,
  },
  grade: {
    weights: {
      '8': 0.25,   // scheduler-core.js pickGrade: v < 0.25
      '9': 0.50,   // scheduler-core.js pickGrade: v < 0.75
      '10': 0.25,  // scheduler-core.js pickGrade: remainder
    },
  },
  schedule: {
    to: '2026-09-08',  // build-plan.js default --to
  },
};

/**
 * Deep-merge source object into target (one level deep per key).
 * Arrays and primitive values are replaced, not merged.
 * Returns a new object; does not mutate either argument.
 * @param {object} target
 * @param {object} source
 * @returns {object}
 */
function deepMerge(target, source) {
  const result = Object.assign({}, target);
  for (const key of Object.keys(source)) {
    const tv = target[key];
    const sv = source[key];
    const svIsPlainObject = sv !== null && typeof sv === 'object' && !Array.isArray(sv);
    const tvIsPlainObject = tv !== null && typeof tv === 'object' && !Array.isArray(tv);

    if (svIsPlainObject && tvIsPlainObject) {
      // Both sides are plain objects — recurse to merge nested keys.
      result[key] = deepMerge(tv, sv);
    } else if (tvIsPlainObject && !svIsPlainObject) {
      // The default expects a plain object but the override is null/primitive/array.
      // Keep the default to avoid downstream destructuring errors (e.g. `window: null`
      // crashing `const { startHour } = resolvedCfg.window`).
      result[key] = tv;
    } else {
      result[key] = sv;
    }
  }
  return result;
}

/**
 * Load and return the merged configuration.
 * Always returns a fully populated object — never throws.
 * @returns {typeof DEFAULTS}
 */
function loadConfig() {
  let overrides = {};
  try {
    overrides = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch {
    // File absent, unreadable, or invalid JSON → use all defaults
  }
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) {
    overrides = {};
  }
  return deepMerge(DEFAULTS, overrides);
}

module.exports = { loadConfig, deepMerge };
