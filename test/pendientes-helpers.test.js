'use strict';

/**
 * Unit tests for the pure hacer-pendientes helpers extracted from navigator.js.
 *
 * Pure functions under test:
 *   extractPendingResources(html) — scan temario HTML, return pending non-exam
 *   isExamHref(href)              — safety predicate: true = skip this href
 *
 * Fixtures are based on the before/after DOM snippets captured in the recon spike
 * (obs #245). No browser, no campus, no I/O.
 */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

// Loaded after the helpers are extracted/exported from navigator-helpers.js
const { extractPendingResources, isExamHref } = require('../src/navigator-helpers');

// ---------------------------------------------------------------------------
// isExamHref — safety predicate
// ---------------------------------------------------------------------------

describe('isExamHref', () => {
  test('returns false for a normal FALTemarioNavRequest resource href', () => {
    const href = 'https://www.techtitute.com/campus-in/FALTemarioNavRequest.aspx?Request=choice&IDModulo=54083&IDLeccion=28248144&modo=1';
    assert.strictEqual(isExamHref(href), false);
  });

  test('returns true for a href containing "Test" (case-insensitive)', () => {
    const href = 'https://www.techtitute.com/campus-in/FALTemarioTestConfirmar.aspx?IDTest=999';
    assert.strictEqual(isExamHref(href), true);
  });

  test('returns true for a href containing "Examen"', () => {
    const href = 'https://www.techtitute.com/campus-in/FALExamenSomething.aspx?id=1';
    assert.strictEqual(isExamHref(href), true);
  });

  test('returns true for a href containing "Confirmar"', () => {
    const href = 'https://www.techtitute.com/campus-in/FALTemarioTestConfirmar.aspx?IDTest=42';
    assert.strictEqual(isExamHref(href), true);
  });

  test('returns true for a href containing "Entregar"', () => {
    const href = 'https://www.techtitute.com/campus-in/FALEntregarExamen.aspx?id=5';
    assert.strictEqual(isExamHref(href), true);
  });

  test('returns true for mixed-case "test" in path', () => {
    const href = 'https://www.techtitute.com/campus-in/FALtest.aspx';
    assert.strictEqual(isExamHref(href), true);
  });

  test('returns true for a non-FALTemarioNavRequest href (wrong base page)', () => {
    // A href that doesn't match FALTemarioNavRequest at all should be excluded
    const href = 'https://www.techtitute.com/campus-in/SomeOtherPage.aspx?id=1';
    assert.strictEqual(isExamHref(href), false, 'non-exam non-nav href: isExamHref is false (nav filter is separate)');
  });

  test('returns false for empty string', () => {
    assert.strictEqual(isExamHref(''), false);
  });
});

// ---------------------------------------------------------------------------
// extractPendingResources — DOM parsing
// ---------------------------------------------------------------------------

// Minimal temario HTML fixture representing two modules with pending resources.
// Based on recon: pending li has a[href*=FALTemarioNavRequest] WITHOUT completed.png.
// Completed li has img[src*="icons-sco/completed.png"].

function makeLi({ idLeccion, idModulo, label = 'Video resource', completed = false, isExam = false }) {
  const href = isExam
    ? `https://www.techtitute.com/campus-in/FALTemarioTestConfirmar.aspx?IDTest=${idLeccion}`
    : `https://www.techtitute.com/campus-in/FALTemarioNavRequest.aspx?Request=choice&IDModulo=${idModulo}&IDLeccion=${idLeccion}&modo=1`;

  const completedImg = completed
    ? `<img src="/estilos/Tech/icons-sco/completed.png" alt="Completada">`
    : '';

  return `<li id="L${idLeccion}" class="temario-item">
    ${completedImg}
    <a href="${href}">${label}</a>
  </li>`;
}

function makeTemarioHtml(items) {
  return `<html><body><ul class="temario">${items.map(i => makeLi(i)).join('\n')}</ul></body></html>`;
}

describe('extractPendingResources', () => {
  test('returns an empty array when there are no temario items', () => {
    const html = '<html><body><ul class="temario"></ul></body></html>';
    const result = extractPendingResources(html);
    assert.ok(Array.isArray(result), 'must return an array');
    assert.strictEqual(result.length, 0);
  });

  test('returns pending resources (no completed.png) in order', () => {
    const html = makeTemarioHtml([
      { idLeccion: 100, idModulo: 10, label: 'Vídeo', completed: false },
      { idLeccion: 101, idModulo: 10, label: 'PDF tema', completed: false },
    ]);
    const result = extractPendingResources(html);
    assert.strictEqual(result.length, 2, 'both pending items must be returned');
    assert.strictEqual(result[0].idLeccion, '100');
    assert.strictEqual(result[0].idModulo, '10');
    assert.ok(result[0].href.includes('FALTemarioNavRequest'), 'href must be a nav request');
    assert.ok(result[0].label, 'label must be set');
  });

  test('excludes completed resources (those with completed.png)', () => {
    const html = makeTemarioHtml([
      { idLeccion: 200, idModulo: 20, label: 'Vídeo completado', completed: true },
      { idLeccion: 201, idModulo: 20, label: 'PDF pendiente',    completed: false },
    ]);
    const result = extractPendingResources(html);
    assert.strictEqual(result.length, 1, 'only the pending item must be returned');
    assert.strictEqual(result[0].idLeccion, '201', 'must return the non-completed item');
  });

  test('excludes exam hrefs (FALTemarioTestConfirmar)', () => {
    const html = makeTemarioHtml([
      { idLeccion: 300, idModulo: 30, label: 'Vídeo', completed: false, isExam: false },
      { idLeccion: 301, idModulo: 30, label: 'Test',  completed: false, isExam: true  },
    ]);
    const result = extractPendingResources(html);
    assert.strictEqual(result.length, 1, 'exam href must be excluded');
    assert.strictEqual(result[0].idLeccion, '300', 'only the non-exam resource must be returned');
  });

  test('excludes li elements with no FALTemarioNavRequest href', () => {
    const html = `<html><body><ul>
      <li id="L999" class="temario-item"><a href="/some/other/page.aspx">Other</a></li>
      <li id="L100" class="temario-item"><a href="https://www.techtitute.com/campus-in/FALTemarioNavRequest.aspx?Request=choice&IDModulo=10&IDLeccion=100&modo=1">Video</a></li>
    </ul></body></html>`;
    const result = extractPendingResources(html);
    assert.strictEqual(result.length, 1);
    assert.strictEqual(result[0].idLeccion, '100');
  });

  test('preserves DOM order (top of syllabus first)', () => {
    const html = makeTemarioHtml([
      { idLeccion: 10, idModulo: 1, label: 'First',  completed: false },
      { idLeccion: 20, idModulo: 1, label: 'Second', completed: false },
      { idLeccion: 30, idModulo: 1, label: 'Third',  completed: false },
    ]);
    const result = extractPendingResources(html);
    assert.strictEqual(result.length, 3);
    assert.strictEqual(result[0].idLeccion, '10');
    assert.strictEqual(result[1].idLeccion, '20');
    assert.strictEqual(result[2].idLeccion, '30');
  });

  test('extracts idLeccion and idModulo from href query params', () => {
    const html = `<html><body><ul>
      <li id="L28248144" class="temario-item">
        <a href="https://www.techtitute.com/campus-in/FALTemarioNavRequest.aspx?Request=choice&IDModulo=54083&IDLeccion=28248144&modo=1">Vídeo provocador</a>
      </li>
    </ul></body></html>`;
    const result = extractPendingResources(html);
    assert.strictEqual(result.length, 1);
    assert.strictEqual(result[0].idLeccion, '28248144');
    assert.strictEqual(result[0].idModulo, '54083');
  });

  test('each result item has required shape: idLeccion, idModulo, href, label', () => {
    const html = makeTemarioHtml([
      { idLeccion: 500, idModulo: 50, label: 'Shape test', completed: false },
    ]);
    const result = extractPendingResources(html);
    assert.strictEqual(result.length, 1);
    const item = result[0];
    assert.ok('idLeccion' in item, 'must have idLeccion');
    assert.ok('idModulo'  in item, 'must have idModulo');
    assert.ok('href'      in item, 'must have href');
    assert.ok('label'     in item, 'must have label');
  });

  test('handles mixed completed and pending items across multiple modules', () => {
    const html = makeTemarioHtml([
      { idLeccion: 1, idModulo: 1, label: 'M1 done',    completed: true  },
      { idLeccion: 2, idModulo: 1, label: 'M1 pending', completed: false },
      { idLeccion: 3, idModulo: 2, label: 'M2 done',    completed: true  },
      { idLeccion: 4, idModulo: 2, label: 'M2 pending', completed: false },
    ]);
    const result = extractPendingResources(html);
    assert.strictEqual(result.length, 2);
    assert.strictEqual(result[0].idLeccion, '2');
    assert.strictEqual(result[1].idLeccion, '4');
  });

  // Fix 5 — exam-exclusion exercises Layer 2 (isExamHref), not just Layer 1 (whitelist).
  // A URL that passes the FALTemarioNavRequest whitelist (Layer 1) but contains an
  // exam keyword (e.g. Request=Confirmar) must still be excluded by isExamHref (Layer 2).
  // This proves the two-layer guard works end-to-end.
  test('excludes FALTemarioNavRequest href containing exam keyword (Layer 2 guard)', () => {
    // This href passes the FALTemarioNavRequest whitelist check in the regex
    // but contains "Confirmar" — an exam keyword blocked by isExamHref.
    const examNavHref = 'https://www.techtitute.com/campus-in/FALTemarioNavRequest.aspx?Request=Confirmar&IDModulo=1&IDLeccion=2&modo=1';
    const safeNavHref = 'https://www.techtitute.com/campus-in/FALTemarioNavRequest.aspx?Request=choice&IDModulo=1&IDLeccion=3&modo=1';

    const html = `<html><body><ul>
      <li id="L2" class="temario-item">
        <a href="${examNavHref}">Confirmar examen</a>
      </li>
      <li id="L3" class="temario-item">
        <a href="${safeNavHref}">Video normal</a>
      </li>
    </ul></body></html>`;

    const result = extractPendingResources(html);
    // The exam-keyword NavRequest href must be excluded (Layer 2: isExamHref)
    assert.strictEqual(result.length, 1, 'exam-keyword NavRequest href must be excluded by isExamHref (Layer 2)');
    assert.strictEqual(result[0].idLeccion, '3', 'only the safe resource must be returned');
  });

  // Fix 3 — HTML entity decoding: &amp;amp; in href must not silently drop IDLeccion/IDModulo.
  test('decodes &amp;amp; entities in href before param extraction', () => {
    // The HTML attribute value contains &amp;amp; — doubly encoded — as a server sometimes
    // emits. URLSearchParams would receive wrong keys without decoding.
    const html = `<html><body><ul>
      <li id="L99" class="temario-item">
        <a href="https://www.techtitute.com/campus-in/FALTemarioNavRequest.aspx?Request=choice&amp;amp;IDModulo=5&amp;amp;IDLeccion=99&amp;amp;modo=1">Encoded resource</a>
      </li>
    </ul></body></html>`;
    const result = extractPendingResources(html);
    assert.strictEqual(result.length, 1, 'double-encoded href must still yield a resource (not silently dropped)');
    assert.strictEqual(result[0].idLeccion, '99', 'IDLeccion must be correctly extracted after decoding');
    assert.strictEqual(result[0].idModulo, '5',  'IDModulo must be correctly extracted after decoding');
  });
});
