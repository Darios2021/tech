'use strict';

const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');

// ---------------------------------------------------------------------------
// Helpers — isolate each test in a temp directory so they never touch
// the real config.json in the project root.
// ---------------------------------------------------------------------------

let tmpDir;
let origEnv;

function writeTmpConfig(obj) {
  fs.writeFileSync(path.join(tmpDir, 'config.json'), JSON.stringify(obj), 'utf8');
}

// ---------------------------------------------------------------------------
// loadConfig tests
// ---------------------------------------------------------------------------
describe('loadConfig', () => {
  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfg-test-'));
    origEnv = process.env.CONFIG_PATH_OVERRIDE;
    process.env.CONFIG_PATH_OVERRIDE = path.join(tmpDir, 'config.json');
    // Clear the require cache so each test gets a fresh loadConfig() call
    delete require.cache[require.resolve('../src/config')];
  });

  afterEach(() => {
    if (origEnv === undefined) {
      delete process.env.CONFIG_PATH_OVERRIDE;
    } else {
      process.env.CONFIG_PATH_OVERRIDE = origEnv;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
    delete require.cache[require.resolve('../src/config')];
  });

  // ---------------------------------------------------------------------------
  // Scenario: missing file → all defaults
  // ---------------------------------------------------------------------------
  test('missing config.json returns all hardcoded defaults', () => {
    // No file written — file is absent
    const { loadConfig } = require('../src/config');
    const cfg = loadConfig();

    assert.ok(typeof cfg.window === 'object', 'window key must exist');
    assert.strictEqual(cfg.window.startHour, 15);
    assert.strictEqual(cfg.window.endHour, 23);

    assert.ok(typeof cfg.dailyQuota === 'object', 'dailyQuota key must exist');
    assert.ok(Array.isArray(cfg.dailyQuota.weekday));
    assert.deepStrictEqual(cfg.dailyQuota.weekday, [4, 5]);
    assert.strictEqual(cfg.dailyQuota.saturday, 1);
    assert.strictEqual(cfg.dailyQuota.sunday, 0);

    assert.ok(typeof cfg.grade === 'object', 'grade key must exist');
    assert.ok(typeof cfg.grade.weights === 'object');
    // weights must sum to 1 and cover 8, 9, 10
    const w = cfg.grade.weights;
    assert.ok(Object.prototype.hasOwnProperty.call(w, '8'), 'weight for 8 missing');
    assert.ok(Object.prototype.hasOwnProperty.call(w, '9'), 'weight for 9 missing');
    assert.ok(Object.prototype.hasOwnProperty.call(w, '10'), 'weight for 10 missing');
    const sum = w['8'] + w['9'] + w['10'];
    assert.ok(Math.abs(sum - 1) < 0.001, `weights must sum to 1, got ${sum}`);

    assert.ok(typeof cfg.schedule === 'object', 'schedule key must exist');
    assert.strictEqual(cfg.schedule.to, '2026-09-08');
  });

  // ---------------------------------------------------------------------------
  // Scenario: partial config → merged (only overridden keys change)
  // ---------------------------------------------------------------------------
  test('partial config overrides only the provided keys, rest keeps defaults', () => {
    writeTmpConfig({ window: { startHour: 16, endHour: 22 } });
    const { loadConfig } = require('../src/config');
    const cfg = loadConfig();

    // Overridden
    assert.strictEqual(cfg.window.startHour, 16);
    assert.strictEqual(cfg.window.endHour, 22);

    // Untouched defaults
    assert.deepStrictEqual(cfg.dailyQuota.weekday, [4, 5]);
    assert.strictEqual(cfg.schedule.to, '2026-09-08');
  });

  test('partial config with only dailyQuota overrides quota, leaves window default', () => {
    writeTmpConfig({ dailyQuota: { weekday: [3, 4], saturday: 2, sunday: 0 } });
    const { loadConfig } = require('../src/config');
    const cfg = loadConfig();

    assert.deepStrictEqual(cfg.dailyQuota.weekday, [3, 4]);
    assert.strictEqual(cfg.dailyQuota.saturday, 2);
    // Window untouched
    assert.strictEqual(cfg.window.startHour, 15);
    assert.strictEqual(cfg.window.endHour, 23);
  });

  // ---------------------------------------------------------------------------
  // Scenario: full config → all keys overridden
  // ---------------------------------------------------------------------------
  test('full config overrides every key', () => {
    writeTmpConfig({
      window: { startHour: 10, endHour: 20 },
      dailyQuota: { weekday: [2, 3], saturday: 1, sunday: 0 },
      grade: { weights: { '8': 0.5, '9': 0.3, '10': 0.2 } },
      schedule: { to: '2027-01-01' },
    });
    const { loadConfig } = require('../src/config');
    const cfg = loadConfig();

    assert.strictEqual(cfg.window.startHour, 10);
    assert.strictEqual(cfg.window.endHour, 20);
    assert.deepStrictEqual(cfg.dailyQuota.weekday, [2, 3]);
    assert.strictEqual(cfg.dailyQuota.saturday, 1);
    assert.deepStrictEqual(cfg.grade.weights, { '8': 0.5, '9': 0.3, '10': 0.2 });
    assert.strictEqual(cfg.schedule.to, '2027-01-01');
  });

  // ---------------------------------------------------------------------------
  // Scenario: empty {} → all defaults (the actual production state of config.json)
  // ---------------------------------------------------------------------------
  test('empty config {} returns all hardcoded defaults without error', () => {
    writeTmpConfig({});
    const { loadConfig } = require('../src/config');
    const cfg = loadConfig();

    assert.strictEqual(cfg.window.startHour, 15);
    assert.strictEqual(cfg.window.endHour, 23);
    assert.deepStrictEqual(cfg.dailyQuota.weekday, [4, 5]);
    assert.strictEqual(cfg.schedule.to, '2026-09-08');
  });

  // ---------------------------------------------------------------------------
  // Hardening: a key whose default is a plain object must NOT be overwritten
  // with null or a primitive — keep the default to prevent downstream TypeError.
  // e.g. `window: null` would crash `const { startHour } = resolvedCfg.window`.
  // ---------------------------------------------------------------------------
  test('window: null in config falls back to default window (no downstream TypeError)', () => {
    writeTmpConfig({ window: null });
    const { loadConfig } = require('../src/config');
    const cfg = loadConfig();

    // Must not crash. Must return the hardcoded default window object.
    assert.ok(typeof cfg.window === 'object' && cfg.window !== null, 'window must be a plain object');
    assert.strictEqual(cfg.window.startHour, 15);
    assert.strictEqual(cfg.window.endHour, 23);
  });

  test('dailyQuota: "bad" (wrong type) in config falls back to default dailyQuota object', () => {
    writeTmpConfig({ dailyQuota: 'bad' });
    const { loadConfig } = require('../src/config');
    const cfg = loadConfig();

    assert.ok(typeof cfg.dailyQuota === 'object' && cfg.dailyQuota !== null);
    assert.deepStrictEqual(cfg.dailyQuota.weekday, [4, 5]);
  });
});
