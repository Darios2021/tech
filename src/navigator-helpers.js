'use strict';

/**
 * navigator-helpers.js — Pure helper functions extracted from navigator.js
 * for the hacer-pendientes feature.
 *
 * These functions are pure (no I/O, no browser) so they can be unit-tested
 * without Playwright. navigator.js imports them at runtime.
 */

/**
 * Safety predicate: returns true if a href should be skipped because it leads
 * to an exam page (Test, Examen, Confirmar, Entregar).
 *
 * NEVER open a URL that matches this predicate during hacer-pendientes.
 *
 * @param {string} href
 * @returns {boolean}
 */
function isExamHref(href) {
  if (!href) return false;
  return /Test|Examen|Confirmar|Entregar/i.test(href);
}

/**
 * Parse a URL search-param string and return the value for a given key.
 * Works on both absolute and relative URLs.
 *
 * @param {string} href
 * @param {string} param
 * @returns {string|null}
 */
function getParam(href, param) {
  try {
    // URLSearchParams accepts just the query string; split on '?' first.
    const qs = href.includes('?') ? href.split('?')[1] : href;
    const params = new URLSearchParams(qs);
    return params.get(param);
  } catch {
    return null;
  }
}

/**
 * Parse temario HTML (a full page document string) and return the list of
 * PENDING, non-exam resources in DOM order (top of syllabus first).
 *
 * A resource is pending if:
 *   - Its <li> contains an <a> whose href matches FALTemarioNavRequest (case-insensitive)
 *   - Its <li> does NOT contain an <img> whose src matches icons-sco/completed.png
 *   - Its href is NOT an exam href (isExamHref returns false)
 *
 * This function intentionally has NO browser or file I/O dependency.
 * It uses Node's built-in string parsing (regex) to avoid requiring a DOM
 * environment. The temario HTML is a regular server-rendered page, so parsing
 * <li id="L{id}"> blocks with anchors is straightforward.
 *
 * @param {string} html - Full HTML content of the temario page
 * @returns {Array<{ idLeccion: string, idModulo: string, href: string, label: string }>}
 */
function extractPendingResources(html) {
  if (!html) return [];

  const results = [];

  // Match every <li ...> block. We use a regex that captures the content up to
  // the matching </li> — this is safe because the temario HTML is well-structured
  // (each li is self-contained) and we only need the a[href] + img[src] within it.
  //
  // The non-greedy `[\s\S]*?` stops at the first </li> — acceptable because
  // nested lists inside temario items do not exist in the campus layout.
  const liRe = /<li\b[^>]*>([\s\S]*?)<\/li>/gi;
  let liMatch;

  while ((liMatch = liRe.exec(html)) !== null) {
    const liContent = liMatch[1];

    // 1. Must contain an <a> with href matching FALTemarioNavRequest
    const aRe = /<a\b[^>]+href=["']([^"']*FALTemarioNavRequest[^"']*)["'][^>]*>([\s\S]*?)<\/a>/i;
    const aMatch = aRe.exec(liContent);
    if (!aMatch) continue;

    // Decode HTML entities that browsers normalise but regex captures verbatim.
    // A double-encoded ampersand (&amp;amp; → &amp; → &) causes URLSearchParams
    // to receive wrong keys, silently dropping IDLeccion/IDModulo and returning [].
    // We also handle the numeric form &#38; for completeness.
    const href = aMatch[1]
      .replace(/&amp;amp;/gi, '&amp;')
      .replace(/&#38;/gi, '&amp;')
      .replace(/&amp;/gi, '&');
    const rawLabel = aMatch[2].replace(/<[^>]+>/g, '').trim(); // strip inner tags

    // 2. Safety: skip exam hrefs (applied to decoded href)
    if (isExamHref(href)) continue;

    // 3. Must NOT have a completed.png image (means it's already done)
    if (/icons-sco\/completed\.png/i.test(liContent)) continue;

    // 4. Extract IDLeccion and IDModulo from the href query params
    const idLeccion = getParam(href, 'IDLeccion');
    const idModulo  = getParam(href, 'IDModulo');
    if (!idLeccion || !idModulo) continue;

    results.push({ idLeccion, idModulo, href, label: rawLabel || href });
  }

  return results;
}

module.exports = { isExamHref, extractPendingResources };
