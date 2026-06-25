'use strict';

/**
 * Tests for src/panel.js
 *
 * Strategy: panel.js exports a handleRequest(req, res, controlCore) function
 * so we can unit-test routing logic with fake req/res objects without binding
 * to a real port. Additionally, a small set of integration tests spin up the
 * real HTTP server on an ephemeral port (port 0) and use Node's built-in fetch.
 */

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

// ---------------------------------------------------------------------------
// Minimal fake req/res helpers for unit tests
// ---------------------------------------------------------------------------

function fakeReq(method, url, body = null) {
  const { EventEmitter } = require('events');
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = { 'content-type': 'application/json' };
  // Simulate body streaming
  process.nextTick(() => {
    if (body !== null) {
      req.emit('data', typeof body === 'string' ? body : JSON.stringify(body));
    }
    req.emit('end');
  });
  return req;
}

function fakeRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: '',
    writeHead(code, hdrs) {
      this.statusCode = code;
      Object.assign(this.headers, hdrs || {});
    },
    end(data) {
      this.body += (data || '');
    },
    setHeader(k, v) {
      this.headers[k] = v;
    },
  };
  return res;
}

// ---------------------------------------------------------------------------
// Fake control-core (avoids file I/O in unit tests)
// ---------------------------------------------------------------------------

function makeCore(overrides = {}) {
  return {
    getStatus: overrides.getStatus || (() => ({
      paused: false,
      nextRun: null,
      progress: { done: 0, total: 10 },
      lastResults: [],
      locked: false,
    })),
    toggleScheduler: overrides.toggleScheduler || ((on) => ({ paused: !on })),
    runTema: overrides.runTema || (() => ({ ok: true })),
    scanPending: overrides.scanPending || (() => ({ ok: true })),
    saveSettings: overrides.saveSettings || ((args) => ({ ok: true, config: args, rebuilt: false })),
    hacerPendientes: overrides.hacerPendientes || (() => ({ error: 'not_implemented', reason: 'pending_recon' })),
  };
}

// ---------------------------------------------------------------------------
// Load the module under test
// ---------------------------------------------------------------------------
let handleRequest;
before(() => {
  ({ handleRequest } = require('../src/panel'));
});

// ---------------------------------------------------------------------------
// Unit tests — handleRequest routing
// ---------------------------------------------------------------------------
describe('handleRequest — GET /status', () => {
  test('returns 200 with JSON body containing all 5 spec fields', async () => {
    const core = makeCore();
    const req = fakeReq('GET', '/status');
    const res = fakeRes();
    await handleRequest(req, res, core);

    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.ok(Object.prototype.hasOwnProperty.call(body, 'paused'), 'paused field missing');
    assert.ok(Object.prototype.hasOwnProperty.call(body, 'nextRun'), 'nextRun field missing');
    assert.ok(Object.prototype.hasOwnProperty.call(body, 'progress'), 'progress field missing');
    assert.ok(Object.prototype.hasOwnProperty.call(body, 'lastResults'), 'lastResults field missing');
    assert.ok(Object.prototype.hasOwnProperty.call(body, 'locked'), 'locked field missing');
  });

  test('content-type is application/json', async () => {
    const core = makeCore();
    const req = fakeReq('GET', '/status');
    const res = fakeRes();
    await handleRequest(req, res, core);

    const ct = res.headers['Content-Type'] || res.headers['content-type'] || '';
    assert.ok(ct.includes('application/json'), `expected application/json, got: ${ct}`);
  });
});

describe('handleRequest — GET /', () => {
  test('returns 200 with text/html content-type', async () => {
    const core = makeCore();
    const req = fakeReq('GET', '/');
    const res = fakeRes();
    await handleRequest(req, res, core);

    assert.strictEqual(res.statusCode, 200);
    const ct = res.headers['Content-Type'] || res.headers['content-type'] || '';
    assert.ok(ct.includes('text/html'), `expected text/html, got: ${ct}`);
  });

  test('body contains <!DOCTYPE html>', async () => {
    const core = makeCore();
    const req = fakeReq('GET', '/');
    const res = fakeRes();
    await handleRequest(req, res, core);

    assert.ok(res.body.includes('<!DOCTYPE html>'), 'dashboard must start with DOCTYPE');
  });
});

describe('handleRequest — POST /action unknown action', () => {
  test('returns 400 with error:unknown_action for an unrecognized action', async () => {
    const core = makeCore();
    const req = fakeReq('POST', '/action', { action: 'nonexistent', args: {} });
    const res = fakeRes();
    await handleRequest(req, res, core);

    assert.strictEqual(res.statusCode, 400);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.error, 'unknown_action');
  });
});

describe('handleRequest — POST /action with bad JSON', () => {
  test('returns 400 when body is not valid JSON', async () => {
    const { EventEmitter } = require('events');
    const req = new EventEmitter();
    req.method = 'POST';
    req.url = '/action';
    req.headers = { 'content-type': 'application/json' };
    process.nextTick(() => {
      req.emit('data', 'not-json{{{');
      req.emit('end');
    });
    const res = fakeRes();
    await handleRequest(req, res, makeCore());

    assert.strictEqual(res.statusCode, 400);
  });
});

describe('handleRequest — POST /action toggle-scheduler', () => {
  test('calls toggleScheduler and returns its result', async () => {
    let called = false;
    const core = makeCore({
      toggleScheduler: (on) => { called = true; return { paused: !on }; },
    });
    const req = fakeReq('POST', '/action', { action: 'toggle-scheduler', args: { on: false } });
    const res = fakeRes();
    await handleRequest(req, res, core);

    assert.strictEqual(res.statusCode, 200);
    assert.ok(called, 'toggleScheduler must have been called');
    const body = JSON.parse(res.body);
    assert.ok(Object.prototype.hasOwnProperty.call(body, 'paused'), 'result must have paused field');
  });
});

describe('handleRequest — POST /action LOCKED returns 409', () => {
  test('returns 409 with error:locked when core throws LOCKED', async () => {
    const lockedBy = { pid: 12345, startedAt: Date.now(), action: 'run-tema' };
    const core = makeCore({
      runTema: () => {
        const err = new Error('locked');
        err.code = 'LOCKED';
        err.lockedBy = lockedBy;
        throw err;
      },
    });
    const req = fakeReq('POST', '/action', {
      action: 'run-tema',
      args: { module: 1, topic: 2, grade: 9 },
    });
    const res = fakeRes();
    await handleRequest(req, res, core);

    assert.strictEqual(res.statusCode, 409);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.error, 'locked');
    assert.ok(Object.prototype.hasOwnProperty.call(body, 'lockedBy'), 'lockedBy must be in 409 body');
  });
});

describe('handleRequest — POST /action scan-pending', () => {
  test('calls scanPending and returns result with 200', async () => {
    let called = false;
    const core = makeCore({
      scanPending: () => { called = true; return { ok: true, found: 3 }; },
    });
    const req = fakeReq('POST', '/action', { action: 'scan-pending', args: {} });
    const res = fakeRes();
    await handleRequest(req, res, core);

    assert.strictEqual(res.statusCode, 200);
    assert.ok(called, 'scanPending must have been called');
  });
});

describe('handleRequest — POST /action hacer-pendientes', () => {
  test('calls hacerPendientes and returns 200 with its result', async () => {
    let called = false;
    const core = makeCore({
      hacerPendientes: () => { called = true; return { ok: true, opened: 5, scannedPending: 10, errors: [], at: '2026-06-25T00:00:00.000Z' }; },
    });
    const req = fakeReq('POST', '/action', { action: 'hacer-pendientes', args: {} });
    const res = fakeRes();
    await handleRequest(req, res, core);

    assert.ok(called, 'hacerPendientes must have been called');
    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.ok(Object.prototype.hasOwnProperty.call(body, 'ok'), 'result must have ok field');
  });

  test('passes maxN from args to hacerPendientes', async () => {
    let receivedArgs;
    const core = makeCore({
      hacerPendientes: (args) => { receivedArgs = args; return { ok: true, opened: 0, scannedPending: 0, errors: [], at: new Date().toISOString() }; },
    });
    const req = fakeReq('POST', '/action', { action: 'hacer-pendientes', args: { maxN: 50 } });
    const res = fakeRes();
    await handleRequest(req, res, core);

    assert.strictEqual(res.statusCode, 200);
    assert.ok(receivedArgs !== undefined, 'args must be passed to hacerPendientes');
    assert.strictEqual(receivedArgs.maxN, 50, 'maxN must be forwarded from args');
  });

  test('returns 409 when hacerPendientes throws LOCKED', async () => {
    const lockedBy = { pid: 12345, startedAt: Date.now(), action: 'hacer-pendientes' };
    const core = makeCore({
      hacerPendientes: () => {
        const err = new Error('locked');
        err.code = 'LOCKED';
        err.lockedBy = lockedBy;
        throw err;
      },
    });
    const req = fakeReq('POST', '/action', { action: 'hacer-pendientes', args: { maxN: 5 } });
    const res = fakeRes();
    await handleRequest(req, res, core);

    assert.strictEqual(res.statusCode, 409);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.error, 'locked');
  });
});

// ---------------------------------------------------------------------------
// Integration test — real HTTP server on ephemeral port
// ---------------------------------------------------------------------------
describe('panel HTTP server — real port integration', () => {
  let server;
  let baseUrl;

  before(async () => {
    // createServer is exported so we can inject a fake core and a random port
    const { createServer } = require('../src/panel');
    const core = makeCore();
    server = createServer(core);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    await new Promise((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  });

  test('GET /status returns HTTP 200 and JSON with 5 fields', async () => {
    const r = await fetch(`${baseUrl}/status`);
    assert.strictEqual(r.status, 200);
    const body = await r.json();
    assert.ok(Object.prototype.hasOwnProperty.call(body, 'paused'));
    assert.ok(Object.prototype.hasOwnProperty.call(body, 'nextRun'));
    assert.ok(Object.prototype.hasOwnProperty.call(body, 'progress'));
    assert.ok(Object.prototype.hasOwnProperty.call(body, 'lastResults'));
    assert.ok(Object.prototype.hasOwnProperty.call(body, 'locked'));
  });

  test('GET / returns HTTP 200 and HTML', async () => {
    const r = await fetch(`${baseUrl}/`);
    assert.strictEqual(r.status, 200);
    const text = await r.text();
    assert.ok(text.includes('<!DOCTYPE html>'));
  });

  test('POST /action with unknown action returns 400', async () => {
    const r = await fetch(`${baseUrl}/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'does-not-exist', args: {} }),
    });
    assert.strictEqual(r.status, 400);
    const body = await r.json();
    assert.strictEqual(body.error, 'unknown_action');
  });

  test('POST /action toggle-scheduler returns 200', async () => {
    const r = await fetch(`${baseUrl}/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'toggle-scheduler', args: { on: true } }),
    });
    assert.strictEqual(r.status, 200);
    const body = await r.json();
    assert.ok(Object.prototype.hasOwnProperty.call(body, 'paused'));
  });
});

// ---------------------------------------------------------------------------
// Unit tests — dashboard settings form (Fix 3)
// ---------------------------------------------------------------------------

describe('DASHBOARD_HTML — settings form', () => {
  test('dashboard contains settings section with startHour, endHour, and end-date inputs', async () => {
    const core = makeCore();
    const req = fakeReq('GET', '/');
    const res = fakeRes();
    await handleRequest(req, res, core);

    const html = res.body;
    assert.ok(html.includes('inp-start'), 'must have startHour input (id inp-start)');
    assert.ok(html.includes('inp-end'),   'must have endHour input (id inp-end)');
    assert.ok(html.includes('inp-to'),    'must have end-date input (id inp-to)');
    assert.ok(html.includes('btn-save-settings'), 'must have Save settings button');
    assert.ok(html.includes('post(\'settings\''), 'Save button must call post(settings)');
  });
});

describe('DASHBOARD_HTML — hacer-pendientes button enabled (Phase 2)', () => {
  test('dashboard btn-hacer is enabled (no disabled attribute)', async () => {
    const core = makeCore();
    const req = fakeReq('GET', '/');
    const res = fakeRes();
    await handleRequest(req, res, core);

    const html = res.body;
    assert.ok(html.includes('btn-hacer'), 'must have hacer-pendientes button (id btn-hacer)');
    // The button must NOT have the disabled attribute
    // Find the btn-hacer element and verify it is not disabled
    const btnMatch = html.match(/id="btn-hacer"[^>]*/);
    if (btnMatch) {
      assert.ok(!btnMatch[0].includes('disabled'), 'btn-hacer must not have disabled attribute');
    }
    assert.ok(html.includes('inp-maxn'), 'must have maxN input (id inp-maxn)');
    assert.ok(html.includes('hacer-pendientes'), 'must call hacer-pendientes action');
  });
});

// ---------------------------------------------------------------------------
// Unit tests — POST /action settings dispatch (spec RT-5/RT-6)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Unit tests — 400 on validation failures from saveSettings (Fix 6)
// ---------------------------------------------------------------------------

describe('handleRequest — POST /action settings — 400 on validation failure', () => {
  test('returns 400 when saveSettings returns ok:false, reason:invalid-value', async () => {
    const core = makeCore({
      saveSettings: () => ({ ok: false, reason: 'invalid-value', detail: 'endHour must be > startHour', rebuilt: false }),
    });
    const req = fakeReq('POST', '/action', { action: 'settings', args: { window: { startHour: 20, endHour: 15 } } });
    const res = fakeRes();
    await handleRequest(req, res, core);

    assert.strictEqual(res.statusCode, 400);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.ok, false);
    assert.strictEqual(body.reason, 'invalid-value');
  });

  test('returns 400 when saveSettings returns ok:false, reason:unsupported-key', async () => {
    const core = makeCore({
      saveSettings: () => ({ ok: false, reason: 'unsupported-key', key: 'dailyQuota', rebuilt: false }),
    });
    const req = fakeReq('POST', '/action', { action: 'settings', args: { dailyQuota: {} } });
    const res = fakeRes();
    await handleRequest(req, res, core);

    assert.strictEqual(res.statusCode, 400);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.reason, 'unsupported-key');
  });

  test('returns 400 when saveSettings returns ok:false, reason:empty-args', async () => {
    const core = makeCore({
      saveSettings: () => ({ ok: false, reason: 'empty-args', rebuilt: false }),
    });
    const req = fakeReq('POST', '/action', { action: 'settings', args: {} });
    const res = fakeRes();
    await handleRequest(req, res, core);

    assert.strictEqual(res.statusCode, 400);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.reason, 'empty-args');
  });

  test('returns 200 when saveSettings returns ok:true', async () => {
    const core = makeCore({
      saveSettings: (args) => ({ ok: true, config: args, rebuilt: false }),
    });
    const req = fakeReq('POST', '/action', { action: 'settings', args: { window: { startHour: 16, endHour: 22 } } });
    const res = fakeRes();
    await handleRequest(req, res, core);

    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.ok, true);
  });
});

describe('handleRequest — POST /action settings', () => {
  test('dispatches to saveSettings and returns 200 with ok:true on valid args', async () => {
    let calledWith = null;
    const core = makeCore({
      saveSettings: (args) => { calledWith = args; return { ok: true, config: args, rebuilt: false }; },
    });
    const req = fakeReq('POST', '/action', { action: 'settings', args: { window: { startHour: 16 } } });
    const res = fakeRes();
    await handleRequest(req, res, core);

    assert.strictEqual(res.statusCode, 200);
    assert.deepEqual(calledWith, { window: { startHour: 16 } }, 'saveSettings must receive the args object');
    const body = JSON.parse(res.body);
    assert.strictEqual(body.ok, true);
  });

  test('returns 409 when saveSettings throws LOCKED', async () => {
    const lockedBy = { pid: 99999, startedAt: Date.now(), action: 'run-tema' };
    const core = makeCore({
      saveSettings: () => {
        const err = new Error('locked');
        err.code = 'LOCKED';
        err.lockedBy = lockedBy;
        throw err;
      },
    });
    const req = fakeReq('POST', '/action', { action: 'settings', args: { window: { startHour: 16 } } });
    const res = fakeRes();
    await handleRequest(req, res, core);

    assert.strictEqual(res.statusCode, 409);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.error, 'locked');
  });

  test('unknown action settings is not confused with unknown top-level action', async () => {
    // Verify the switch correctly routes 'settings' to saveSettings (not the default 400 branch)
    let saveSettingsCalled = false;
    const core = makeCore({
      saveSettings: (args) => { saveSettingsCalled = true; return { ok: true, config: args, rebuilt: false }; },
    });
    const req = fakeReq('POST', '/action', { action: 'settings', args: { schedule: { to: '2026-12-31' } } });
    const res = fakeRes();
    await handleRequest(req, res, core);

    assert.ok(saveSettingsCalled, 'saveSettings must be called for action:settings');
    assert.notStrictEqual(res.statusCode, 400, 'must not return 400 for valid settings action');
  });
});
