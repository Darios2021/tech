const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { computeSafetyMargin } = require('./scheduler-core');

const BASE_URL = 'https://www.techtitute.com';
const LOGIN_URL = `${BASE_URL}/campus-in/FLIIdentificarse.aspx`;
const HOME_URL = `${BASE_URL}/campus-in/FALConvocatorias.aspx`;
const TEMARIO_URL = `${BASE_URL}/campus-in/FALTemario.aspx?Accion=contraertodo`;
const USER_DATA_DIR = path.join(__dirname, '..', 'user-data');
const DUMP_DIR = path.join(__dirname, '..', 'dumps');
const CREDENTIALS_PATH = path.join(__dirname, '..', 'credentials.json');

function loadCredentials() {
  if (!fs.existsSync(CREDENTIALS_PATH)) return null;
  try {
    const raw = fs.readFileSync(CREDENTIALS_PATH, 'utf8');
    const c = JSON.parse(raw);
    if (c.usuario && c.password) return c;
  } catch (e) {
    console.log('⚠️ credentials.json inválido:', e.message);
  }
  return null;
}

function ensureDumpDir() {
  if (!fs.existsSync(DUMP_DIR)) fs.mkdirSync(DUMP_DIR, { recursive: true });
}
function ensureUserDataDir() {
  if (!fs.existsSync(USER_DATA_DIR)) fs.mkdirSync(USER_DATA_DIR, { recursive: true });
}
function wipeUserData(reason) {
  if (fs.existsSync(USER_DATA_DIR)) {
    fs.rmSync(USER_DATA_DIR, { recursive: true, force: true });
    console.log(`🧹 user-data/ eliminado (${reason})`);
  }
}

function isLoginPage(url) {
  return /FLIIdentificarse\.aspx/i.test(url || '');
}
function isTemarioPage(url) {
  return /FALTemario\.aspx/i.test(url || '') && !/ITError/i.test(url || '');
}
function isConvocatoriasPage(url) {
  return /FALConvocatorias\.aspx/i.test(url || '');
}
function isCampusPage(url) {
  return /\/campus-in\//i.test(url || '') && !isLoginPage(url);
}

async function isAuthenticated(page) {
  const html = await page.content();
  return /Cerrar sesi[oó]n/i.test(html) || /FALConvocatorias/i.test(html);
}

function waitEnter(msg) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(resolve => rl.question(msg, () => { rl.close(); resolve(); }));
}

async function autoLogin(page, creds) {
  console.log('🔑 Autocompletando credenciales...');
  await page.goto(LOGIN_URL, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);

  const userSelectors = [
    'input[name*="Usuario" i]',
    'input[id*="Usuario" i]',
    'input[name*="user" i]',
    'input[name*="login" i]',
    'input[type="text"]',
  ];
  const passSelectors = [
    'input[type="password"]',
    'input[name*="pass" i]',
    'input[id*="pass" i]',
  ];

  let userFilled = false;
  for (const sel of userSelectors) {
    const loc = page.locator(sel).first();
    if (await loc.count() > 0) {
      await loc.fill(creds.usuario);
      userFilled = true;
      break;
    }
  }
  let passFilled = false;
  for (const sel of passSelectors) {
    const loc = page.locator(sel).first();
    if (await loc.count() > 0) {
      await loc.fill(creds.password);
      passFilled = true;
      break;
    }
  }
  if (!userFilled || !passFilled) {
    await dumpDebug(page, 'login-form');
    throw new Error('No encontré campos de usuario/password. Revisá debug-login-form.* en dumps/');
  }

  const submitted = await clickFirstVisible(page, [
    page.locator('input[type="submit"]'),
    page.locator('button[type="submit"]'),
    page.locator('button:has-text("Entrar")'),
    page.locator('button:has-text("Iniciar")'),
    page.locator('a:has-text("Entrar")'),
  ], 3000);
  if (!submitted) {
    await page.keyboard.press('Enter');
  }

  await page.waitForTimeout(4000);
  const url = page.url();
  console.log('🌐 URL post-login:', url);

  if (isLoginPage(url)) {
    await dumpDebug(page, 'login-failed');
    throw new Error('Login automático falló. ¿Credenciales incorrectas? Revisá dumps/debug-login-failed.*');
  }
  if (!isCampusPage(url)) throw new Error(`No se detectó campus. URL: ${url}`);
  console.log('✅ Login automático OK. Sesión persistida en user-data/');
}

async function manualLogin(page) {
  const creds = loadCredentials();
  if (creds) {
    await autoLogin(page, creds);
    return;
  }

  await page.goto(LOGIN_URL, { waitUntil: 'domcontentloaded' });
  console.log('👉 Iniciá sesión manualmente en el navegador.');
  console.log('⚠️ No cierres la ventana. Volvé a la consola SOLO cuando estés dentro del campus.');
  await waitEnter('👉 Presioná ENTER cuando ya estés dentro del campus... ');

  await page.waitForTimeout(2000);
  const url = page.url();
  console.log('🌐 URL post-login:', url);

  if (isLoginPage(url)) throw new Error('Seguís en login. Abortando.');
  if (!isCampusPage(url)) throw new Error(`No se detectó campus. URL: ${url}`);

  console.log('💾 Sesión persistida en user-data/');
}

async function ensureLoggedIn(page) {
  await page.goto(HOME_URL, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2500);
  const url = page.url();
  console.log('🌐 URL actual:', url);

  if (await isAuthenticated(page)) {
    console.log('✅ Sesión válida.');
    return;
  }
  if (isLoginPage(url)) {
    console.log('⚠️ Sin sesión. Iniciando login manual.');
    await manualLogin(page);
    return;
  }
  console.log('⚠️ Estado ambiguo. Forzando login manual.');
  await manualLogin(page);
}

async function clickFirstVisible(page, locators, timeout = 2500) {
  for (const loc of locators) {
    try {
      if ((await loc.count()) > 0) {
        const first = loc.first();
        await first.waitFor({ state: 'visible', timeout });
        await first.click();
        return true;
      }
    } catch { /* next */ }
  }
  return false;
}

function examStartButtons(page) {
  // Botones que pueden aparecer en la pantalla de confirmación previa al examen.
  // Cubre variantes vistas en el campus: "¿Desea hacer el examen?" (Continuar con el examen),
  // "¿Quiere iniciar el examen?" (Sí, deseo hacerlo ahora / Comenzar), etc.
  return [
    page.getByRole('button', { name: /Continuar.*examen|Sí.*deseo.*hacerlo|Sí.*hacer.*ahora|Comenzar|Empezar|Iniciar|Realizar|Aceptar|Reanudar/i }),
    page.locator('input[type="submit"][value*="Continuar" i]'),
    page.locator('input[type="button"][value*="Continuar" i]'),
    page.locator('input[type="submit"][value*="Comenzar" i]'),
    page.locator('input[type="submit"][value*="Empezar" i]'),
    page.locator('input[type="submit"][value*="Iniciar" i]'),
    page.locator('input[type="submit"][value*="Realizar" i]'),
    page.locator('input[type="submit"][value*="Sí" i]'),
    page.locator('input[type="button"][value*="Sí" i]'),
    page.locator('a:has-text("Continuar con el examen")'),
    page.locator('a:has-text("Sí, deseo hacerlo ahora")'),
    page.locator('a:has-text("Comenzar")'),
    page.locator('a:has-text("Empezar")'),
    page.locator('a:has-text("Iniciar")'),
    page.locator('button:has-text("Continuar con el examen")'),
    page.locator('button:has-text("Sí")'),
  ];
}

async function dumpDebug(page, tag) {
  try {
    ensureDumpDir();
    const ts = Date.now();
    const html = await page.content();
    const htmlFile = path.join(DUMP_DIR, `debug-${tag}-${ts}.html`);
    fs.writeFileSync(htmlFile, html, 'utf8');
    const pngFile = path.join(DUMP_DIR, `debug-${tag}-${ts}.png`);
    await page.screenshot({ path: pngFile, fullPage: true });
    console.log(`🪲 Debug dump: ${htmlFile}`);
    console.log(`🪲 Screenshot: ${pngFile}`);
  } catch (e) {
    console.log('🪲 No pude volcar debug:', e.message);
  }
}

// Devuelve true/false (NUNCA tira) para que gotoTemario pueda reintentar. La navegación del
// campus es racy: tras entrar al curso auto-redirige al temario con timing variable.
async function goToTemarioFromCampus(page) {
  console.log('🧭 Buscando Temario desde Convocatorias...');

  if (!isConvocatoriasPage(page.url()) && !isTemarioPage(page.url())) {
    await page.goto(HOME_URL, { waitUntil: 'domcontentloaded' }).catch(() => null);
    await page.waitForTimeout(2500);
  }

  console.log('📚 Entrando en la primera convocatoria disponible...');
  const enteredCourse = await clickFirstVisible(page, [
    page.locator('.micurso-header a'),
    page.locator('a[href*="FALConvocatoriaEntrar.aspx"]'),
    page.locator('li.micurso a').first(),
  ], 5000);
  if (enteredCourse) await page.waitForTimeout(3500);

  // Esperar el auto-redirect al temario; si no llega a tiempo, ir DIRECTO a la URL del temario.
  await page.waitForURL(/FALTemario\.aspx/i, { timeout: 6000 }).catch(() => null);
  if (!isTemarioPage(page.url())) {
    await page.goto(TEMARIO_URL, { waitUntil: 'domcontentloaded' }).catch(() => null);
    await page.waitForTimeout(1500);
  }
  // Fallback: alguna landing antigua con link "Temario".
  if (!isTemarioPage(page.url())) {
    await clickFirstVisible(page, [
      page.getByRole('link', { name: /Temario/i }),
      page.locator('a:has-text("Temario")'),
      page.getByText('Temario', { exact: true }),
    ], 4000);
    await page.waitForTimeout(2000);
  }
  if (isTemarioPage(page.url())) {
    // Estabilizar: el temario hace redirects/JS que destruyen el contexto si scaneamos pronto.
    await page.waitForLoadState('networkidle', { timeout: 12000 }).catch(() => null);
    await page.waitForTimeout(2000);
    return true;
  }
  return false;
}

async function gotoTemario(page) {
  if (isTemarioPage(page.url())) return;
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (await goToTemarioFromCampus(page)) return;
    console.log(`   ⚠️ Reintento de navegación al temario (${attempt}/3)...`);
    await page.goto(HOME_URL, { waitUntil: 'domcontentloaded' }).catch(() => null);
    await page.waitForTimeout(2000);
  }
  await dumpDebug(page, 'temario-no-encontrado');
  throw new Error(`No se llegó al temario tras 3 intentos. URL: ${page.url()}`);
}

async function clickExpandirTodo(page) {
  const ok = await clickFirstVisible(page, [
    page.getByText('Expandir todo', { exact: true }),
    page.locator('input[value="Expandir todo"]'),
    page.locator('button:has-text("Expandir todo")'),
    page.locator('a:has-text("Expandir todo")'),
  ], 2500);
  if (ok) {
    // "Expandir todo" dispara una recarga del temario. Hay que esperar a que termine antes de
    // scanear, o el page.evaluate del scan muere con "Execution context was destroyed".
    await page.waitForLoadState('networkidle', { timeout: 12000 }).catch(() => null);
    await page.waitForTimeout(2500);
    console.log('📂 Expandir todo OK');
  }
  return ok;
}

async function clickContraerTodo(page) {
  const ok = await clickFirstVisible(page, [
    page.getByText('Contraer todo', { exact: true }),
    page.locator('input[value="Contraer todo"]'),
    page.locator('button:has-text("Contraer todo")'),
    page.locator('a:has-text("Contraer todo")'),
  ], 2500);
  if (ok) {
    await page.waitForTimeout(1500);
    console.log('📁 Contraer todo OK');
  }
  return ok;
}

async function clickModuleHeader(page, moduleNum) {
  const loc = page.getByText(new RegExp(`^M[oó]dulo\\s+${moduleNum}\\s*[.:]`, 'i')).first();
  await loc.waitFor({ state: 'visible', timeout: 5000 });
  await loc.click();
  await page.waitForTimeout(800);
}

// El temario hace redirects/reflows tardíos que destruyen el contexto del page.evaluate
// ("Execution context was destroyed"). Reintentamos esperando que la página se estabilice.
// Imprescindible para correr desatendido sin fallos intermitentes.
async function evalWithRetry(page, fn, arg, tries = 4) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      return await page.evaluate(fn, arg);
    } catch (e) {
      lastErr = e;
      if (!/Execution context was destroyed|because of a navigation|frame .*detached|Target closed/i.test(e.message || '')) throw e;
      await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => null);
      await page.waitForTimeout(1500);
    }
  }
  throw lastErr;
}

async function scanModuleProgress(page, moduleNum) {
  return evalWithRetry(page, (num) => {
    const re = new RegExp(`^M[oó]dulo\\s+${num}\\s*[.:]`, 'i');
    const all = Array.from(document.querySelectorAll('a, span, div, li'));
    const header = all.find(el => {
      const txt = (el.textContent || '').trim();
      return re.test(txt) && txt.length < 200;
    });
    if (!header) return { num, found: false };

    let container = header;
    for (let i = 0; i < 6 && container; i++) {
      container = container.parentElement;
      if (container && container.querySelectorAll('li, .tema, [class*="tema"]').length > 2) break;
    }
    if (!container) container = header.parentElement;

    // Build a list of all links within container with their DOM context (para desambiguar TEST vs PRETEST)
    const links = [];
    for (const a of container.querySelectorAll('a[href]')) {
      const t = (a.textContent || '').trim();
      // Los anchors de examen NO tienen texto: el código va en el atributo title
      // (ej: title="Test de evaluación M16T6", "PRETEST - M10T1", "Pretest M16T6").
      // Antes el `if (!t) continue` los descartaba → examUrl quedaba null.
      const title = (a.getAttribute('title') || '').trim();
      if (!t && !title) continue;
      // Texto del ancestro más cercano que sea contenedor de fila/item
      let ctx = '';
      let el = a;
      for (let i = 0; i < 5; i++) {
        el = el.parentElement;
        if (!el) break;
        const tag = el.tagName;
        if (['LI', 'TR', 'DIV', 'P', 'TD'].includes(tag)) {
          const txt = (el.textContent || '').trim();
          if (txt.length > t.length + 3) { ctx = txt; break; }
        }
      }
      links.push({ text: t, title, href: a.href, context: ctx });
    }
    // Lista de URLs por texto, en orden DOM (para consumir secuencialmente por tema).
    // Fix: antes era un Map con solo la primera URL; eso hacía que todos los temas del módulo
    // compartieran la URL del T1 para labels repetidos como "Pdf de tema".
    const linkQueueByText = new Map();
    for (const l of links) {
      if (!linkQueueByText.has(l.text)) linkQueueByText.set(l.text, []);
      linkQueueByText.get(l.text).push(l.href);
    }
    // También un map de primera ocurrencia (compat con otros usos).
    const linkMap = new Map();
    for (const l of links) if (!linkMap.has(l.text)) linkMap.set(l.text, l.href);

    // Buscador por código de examen — usa el contexto DOM para distinguir PRETEST vs TEST.
    function findLinkByCode(code, preferText, kind) {
      if (preferText) {
        const exact = links.find(l => l.text === preferText);
        if (exact) return exact.href;
      }
      if (!code) return null;

      // El código del examen vive en el title del <a>. El examen REAL es "Test de evaluación MnTm"
      // o "TEST - MnTm"; el PRETEST es "PRETEST - MnTm" / "Pretest MnTm". href tipo
      // FALTemarioTestConfirmar.aspx?IDTest=<id>. Distinguimos por presencia de "pretest".
      const reCode = new RegExp(`\\b${code}\\b`, 'i');
      const isPre = s => /pretest/i.test(s || '');
      const hasTest = s => /test/i.test(s || '');

      if (kind === 'TEST') {
        // Por title del propio <a> (caso actual). Excluir pretest.
        const byTitle = links.find(l => reCode.test(l.title) && hasTest(l.title) && !isPre(l.title));
        if (byTitle) return byTitle.href;
        // Fallback formato viejo: texto del <a> "Examen: TEST - M14T2".
        const reTestTxt = new RegExp(`TEST\\s*[-–]?\\s*${code}\\b`, 'i');
        const byText = links.find(l => reTestTxt.test(l.text) && !isPre(l.text));
        if (byText) return byText.href;
        // Último recurso: contexto DOM de fila que mencione TEST y no PRETEST.
        const byCtx = links.find(l => reTestTxt.test(l.context) && !isPre(l.text) && !isPre(l.context));
        return byCtx ? byCtx.href : null; // NO caer en PRETEST
      }
      if (kind === 'PRETEST') {
        const byTitle = links.find(l => reCode.test(l.title) && isPre(l.title));
        if (byTitle) return byTitle.href;
        const rePreTxt = new RegExp(`PRETEST\\s*[-–]?\\s*${code}\\b`, 'i');
        const byText = links.find(l => rePreTxt.test(l.text));
        return byText ? byText.href : null;
      }
      // sin kind: cualquier link con el código (title o texto o contexto)
      const any = links.find(l => reCode.test(l.title) || l.text.includes(code) || l.context.includes(code));
      return any ? any.href : null;
    }

    const text = container.innerText || '';
    const lines = text.split('\n').map(s => s.trim()).filter(Boolean);

    const topics = [];
    let current = null;
    const pushCurrent = () => {
      if (current) topics.push(current);
      current = null;
    };

    for (const line of lines) {
      if (/^M[oó]dulo\s+\d+\s*[.:]/i.test(line)) continue;

      // PRETEST: recurso opcional, NO cuenta como examen del tema. Lo adjunto al tema actual.
      if (/^Examen:\s*PRETEST/i.test(line)) {
        if (current) {
          const code = line.match(/M(\d+)T(\d+)/i);
          const codeStr = code ? `M${code[1]}T${code[2]}` : null;
          current.pretest = {
            line,
            code: codeStr,
            url: findLinkByCode(codeStr, line, 'PRETEST'),
            completed: /Superado/i.test(line) || /Examen entregado el/i.test(line),
          };
        }
        continue;
      }

      // TEST real: este sí marca completitud del tema.
      if (/^Examen:\s*TEST/i.test(line)) {
        if (!current) current = { title: '(sin título)', resources: [] };
        const code = line.match(/M(\d+)T(\d+)/i);
        const codeStr = code ? `M${code[1]}T${code[2]}` : null;
        if (codeStr) current.examCode = codeStr;
        current.examLine = line;
        current.examUrl = findLinkByCode(codeStr, line, 'TEST');
        const superado = /Superado/i.test(line);
        const entregado = line.match(/Examen entregado el\s+([\d/]+\s+[\d:]+)/i);
        current.completed = superado || !!entregado;
        current.completedAt = entregado ? entregado[1] : null;
        pushCurrent();
        continue;
      }

      // Otros "Examen:" (p.ej. "Examen: Test" con minúscula rara) — tratalos como TEST.
      if (/^Examen:/i.test(line)) {
        if (!current) current = { title: '(sin título)', resources: [] };
        const code = line.match(/M(\d+)T(\d+)/i);
        const codeStr = code ? `M${code[1]}T${code[2]}` : null;
        if (codeStr) current.examCode = codeStr;
        current.examLine = line;
        current.examUrl = findLinkByCode(codeStr, line, 'TEST');
        current.completed = /Superado/i.test(line) || /Examen entregado el/i.test(line);
        pushCurrent();
        continue;
      }

      // Skip "Pretest" como header (es el nombre de la carpeta que contiene PRETEST + recursos).
      if (/^Pretest$/i.test(line)) continue;

      // Nuevo tema: SOLO líneas numeradas "N. Título" (acepta "10.Protección" sin espacio).
      // Las cabeceras de recurso (Vídeo, Pdf, Podcast, Glosario, etc.) NO llevan número, así
      // que no dependemos de una lista blanca de labels que el campus cambia seguido.
      const nm = line.match(/^(\d+)\s*\.\s*(.+)$/);
      if (nm) {
        pushCurrent();
        current = { num: parseInt(nm[1], 10), title: nm[2].trim(), resources: [] };
        current.url = linkMap.get(line) || null;
        continue;
      }

      // Cualquier otra línea dentro de un tema es un recurso (Vídeo, Pdf, Podcast, etc.).
      // Consumir la próxima URL de la queue para este label. Si se agotan (recurso bloqueado
      // sin link en el DOM), cae a null. Así cada tema toma SU propia URL, no la del T1.
      if (current) {
        const queue = linkQueueByText.get(line);
        const url = (queue && queue.length) ? queue.shift() : null;
        current.resources.push({ label: line, url });
      }
    }
    pushCurrent();

    // Limpiar "topics" sin examCode ni recursos (ruido de parsing).
    const cleanTopics = topics.filter(t => t.examCode || (t.resources && t.resources.length > 0));

    return {
      num,
      found: true,
      title: (header.textContent || '').trim().replace(re, '').replace(/^\.?\s*/, ''),
      topics: cleanTopics,
      completedCount: cleanTopics.filter(t => t.completed).length,
      totalExams: cleanTopics.filter(t => t.examCode).length,
    };
  }, moduleNum);
}

async function listModuleNumbers(page) {
  return evalWithRetry(page, () => {
    const re = /^M[oó]dulo\s+(\d+)\s*[.:]/i;
    const set = new Set();
    for (const el of document.querySelectorAll('a, span, div, li')) {
      const txt = (el.textContent || '').trim();
      const m = txt.match(re);
      if (m && txt.length < 200) set.add(parseInt(m[1], 10));
    }
    return [...set].sort((a, b) => a - b);
  });
}

async function extractModules(page) {
  await clickContraerTodo(page);
  return page.evaluate(() => {
    const re = /^M[oó]dulo\s+(\d+)\s*[.:]\s*(.+)$/i;
    const found = new Map();
    for (const el of document.querySelectorAll('a, span, div, li')) {
      const txt = (el.textContent || '').trim();
      if (txt.length > 200) continue;
      const m = txt.match(re);
      if (m) {
        const num = parseInt(m[1], 10);
        if (!found.has(num)) found.set(num, { num, title: m[2].trim() });
      }
    }
    return [...found.values()].sort((a, b) => a.num - b.num);
  });
}

async function withBrowser(fn, { headless = false } = {}) {
  ensureUserDataDir();
  const context = await chromium.launchPersistentContext(USER_DATA_DIR, {
    headless,
    slowMo: 150,
    viewport: { width: 1280, height: 800 },
  });
  const page = context.pages()[0] || await context.newPage();
  // The TECH campus degrades intermittently — authenticated navigations can take
  // 30-60s+. The 30s Playwright default then times out mid-flow (gotoTemario /
  // openExamLive), aborting an otherwise-recoverable run. A generous navigation
  // timeout lets slow-but-working pages finish in one shot.
  page.setDefaultNavigationTimeout(90000);
  try {
    await ensureLoggedIn(page);
    return await fn({ page, context });
  } finally {
    await context.close();
  }
}

// ---------- Subcomandos CLI ----------

async function cmdLogin() {
  wipeUserData('login forzado');
  return withBrowser(async () => ({ ok: true, message: 'Sesión guardada en user-data/' }));
}

async function cmdExtractModules() {
  return withBrowser(async ({ page }) => {
    await gotoTemario(page);
    const modules = await extractModules(page);
    const out = {
      timestamp: new Date().toISOString(),
      url: page.url(),
      title: await page.title(),
      modulesFound: modules.length,
      modules,
    };
    ensureDumpDir();
    const file = path.join(DUMP_DIR, `modules-${Date.now()}.json`);
    fs.writeFileSync(file, JSON.stringify(out, null, 2), 'utf8');
    console.log(`💾 ${file}`);
    return out;
  });
}

async function cmdDumpPage() {
  return withBrowser(async ({ page }) => {
    await gotoTemario(page);
    await clickExpandirTodo(page);
    ensureDumpDir();
    const html = await page.content();
    const file = path.join(DUMP_DIR, `temario-${Date.now()}.html`);
    fs.writeFileSync(file, html, 'utf8');
    console.log(`💾 ${file}`);
    return { file, length: html.length };
  });
}

async function scanAllModulesExpanded(page) {
  const moduleNums = await listModuleNumbers(page);
  const modules = [];
  for (const num of moduleNums) {
    try {
      const data = await scanModuleProgress(page, num);
      modules.push(data);
    } catch (e) {
      modules.push({ num, found: false, error: e.message });
    }
  }
  return modules;
}

async function cmdScanProgress() {
  return withBrowser(async ({ page }) => {
    await gotoTemario(page);
    await clickExpandirTodo(page);
    await page.waitForTimeout(2000);

    const modules = await scanAllModulesExpanded(page);
    const moduleNums = modules.map(m => m.num);
    console.log(`📊 Módulos: ${moduleNums.length} → [${moduleNums.join(', ')}]`);

    let nextToStudy = null;
    let lastCompletedModule = null;
    for (const m of modules) {
      if (!m.found || !m.topics) continue;
      const firstIncomplete = m.topics.find(t => t.examCode && !t.completed);
      if (firstIncomplete && !nextToStudy) {
        nextToStudy = { module: m.num, topic: firstIncomplete.num, title: firstIncomplete.title, examCode: firstIncomplete.examCode };
      }
      if (m.totalExams > 0 && m.completedCount === m.totalExams) {
        lastCompletedModule = m.num;
      }
    }

    const out = {
      timestamp: new Date().toISOString(),
      url: page.url(),
      moduleCount: modules.length,
      modules,
      lastCompletedModule,
      nextToStudy,
    };
    ensureDumpDir();
    const file = path.join(DUMP_DIR, `progress-${Date.now()}.json`);
    fs.writeFileSync(file, JSON.stringify(out, null, 2), 'utf8');
    console.log(`💾 ${file}`);
    if (nextToStudy) {
      console.log(`🎯 Próximo: Módulo ${nextToStudy.module} — Tema ${nextToStudy.topic} (${nextToStudy.title})`);
    }
    if (lastCompletedModule) {
      console.log(`✅ Último módulo 100% completado: ${lastCompletedModule}`);
    }
    return out;
  });
}

function extractPending(scanResult) {
  const pending = [];
  for (const m of scanResult.modules || []) {
    if (!m.found || !m.topics) continue;
    for (const t of m.topics) {
      if (t.examCode && !t.completed) {
        pending.push({
          module: m.num,
          moduleTitle: m.title,
          topic: t.num || null,
          topicTitle: t.title,
          examCode: t.examCode,
          examUrl: t.examUrl || null,
          topicUrl: t.url || null,
          resources: t.resources || [],
        });
      }
    }
  }
  return pending;
}

async function cmdExplorePending(openFirstArg) {
  const openFirst = openFirstArg !== 'no';
  return withBrowser(async ({ page }) => {
    await gotoTemario(page);
    await clickExpandirTodo(page);
    await page.waitForTimeout(2000);

    const modules = await scanAllModulesExpanded(page);
    console.log(`📊 Módulos: ${modules.length}`);

    const scan = { timestamp: new Date().toISOString(), modules };
    const pending = extractPending(scan);

    ensureDumpDir();
    const file = path.join(DUMP_DIR, `pending-${Date.now()}.json`);
    fs.writeFileSync(file, JSON.stringify({ ...scan, pending }, null, 2), 'utf8');
    console.log(`💾 ${file}`);
    console.log(`\n🎯 Temas pendientes: ${pending.length}`);
    for (const p of pending.slice(0, 20)) {
      console.log(`   M${p.module}·T${p.topic ?? '?'}  ${p.examCode || ''}  ${p.topicTitle}`);
    }
    if (pending.length > 20) console.log(`   ... y ${pending.length - 20} más`);

    if (openFirst && pending.length > 0) {
      const first = pending[0];
      const target = first.topicUrl || first.examUrl;
      if (target) {
        console.log(`\n🌐 Abriendo primero: ${first.topicTitle}`);
        await page.goto(target, { waitUntil: 'domcontentloaded' });
        await page.waitForTimeout(3000);
        await dumpDebug(page, `pending-m${first.module}t${first.topic}`);
        console.log('👉 Dejo el navegador abierto para que revises. Cerralo cuando termines.');
        await waitEnter('👉 Presioná ENTER cuando hayas terminado de explorar... ');
      } else {
        console.log('⚠️ El primer pendiente no tiene URL directa.');
      }
    }

    return { pendingCount: pending.length, first: pending[0] || null, file };
  });
}

function findLatestPendingJson() {
  if (!fs.existsSync(DUMP_DIR)) return null;
  const files = fs.readdirSync(DUMP_DIR)
    .filter(f => f.startsWith('pending-') && f.endsWith('.json'))
    .sort()
    .reverse();
  if (!files.length) return null;
  return JSON.parse(fs.readFileSync(path.join(DUMP_DIR, files[0]), 'utf8'));
}

function safeName(s) {
  return (s || 'unnamed').replace(/[^a-z0-9]+/gi, '-').toLowerCase().slice(0, 60);
}

// Waits for the in-browser leccionFrame to stream a PDF (SCORM-gated assets a raw request
// can't fetch). Prefers a captured response whose URL carries the same IDLeccion; after a
// short grace, accepts any PDF captured since this resource began loading. Returns null on
// timeout. Callers MUST await this synchronously inside the sequential resource loop so a
// late PDF can't be mis-attributed to the next resource.
async function waitForCapturedPdf(page, pdfByUrl, idLeccion, seenBefore, timeoutMs = 45000) {
  const start = Date.now();
  const deadline = start + timeoutMs;
  while (Date.now() < deadline) {
    if (idLeccion) {
      for (const [url, buf] of pdfByUrl) {
        if (url.includes(idLeccion)) return { url, buf, matchedById: true };
      }
    }
    // Grace window lets an IDLeccion-matched response win before falling back to "newest
    // PDF since this resource started" — unambiguous because the loop blocks here.
    if (Date.now() - start > 6000) {
      const fresh = [...pdfByUrl.keys()].filter(u => !seenBefore.has(u));
      if (fresh.length) {
        const url = fresh[fresh.length - 1];
        return { url, buf: pdfByUrl.get(url), matchedById: false };
      }
    }
    await page.waitForTimeout(1500);
  }
  return null;
}

async function cmdDownloadTopic(modArg, topArg) {
  const moduleNum = parseInt(modArg, 10);
  const topicNum = parseInt(topArg, 10);
  if (!moduleNum || !topicNum) throw new Error('Uso: download-topic <modulo> <tema>');

  const latest = findLatestPendingJson();
  if (!latest) throw new Error('No hay dumps/pending-*.json. Corré explore-pending primero.');

  const code = `M${moduleNum}T${topicNum}`;
  const pool = [
    ...(latest.pending || []),
    ...((latest.modules || []).flatMap(m =>
      (m.topics || []).map(t => ({
        module: m.num, moduleTitle: m.title,
        topic: t.num, topicTitle: t.title,
        examCode: t.examCode, examUrl: t.examUrl,
        topicUrl: t.url, resources: t.resources || [],
      }))
    )),
  ];
  const topic = pool.find(p => p.module === moduleNum && p.examCode === code);
  if (!topic) throw new Error(`No se encontró ${code} en el último scan. Corré explore-pending de nuevo.`);

  return withBrowser(async ({ page, context }) => {
    const outDir = path.join(DUMP_DIR, `m${moduleNum}-t${topicNum}-${safeName(topic.topicTitle)}`);
    fs.mkdirSync(outDir, { recursive: true });
    console.log(`📂 ${outDir}`);
    console.log(`   Tema: ${topic.topicTitle}`);

    // CRÍTICO: primero ir al temario para que la sesión esté "contextualizada"
    console.log('   🧭 Abriendo temario para contextualizar sesión...');
    await gotoTemario(page);
    await clickExpandirTodo(page);
    const referer = page.url();

    const index = {
      module: moduleNum,
      moduleTitle: topic.moduleTitle,
      topic: topicNum,
      topicTitle: topic.topicTitle,
      examCode: code,
      examUrl: topic.examUrl,
      timestamp: new Date().toISOString(),
      files: [],
    };

    const resources = [...(topic.resources || [])];
    // 60s default: on a degraded campus each resource fetch can exceed the old 30s and
    // leave an incomplete download (only index.json, no PDF), which then fails the
    // pre-exam PDF validation and aborts the whole run before the exam even opens.
    const resourceTimeout = Number(process.env.RESOURCE_TIMEOUT_MS) || 60000;

    // PDF SCORM lessons serve the binary directly into the in-browser leccionFrame.
    // A separate context.request.get then hits an already-opened lesson and gets
    // bounced to login, so the PDF silently fails to download. Capture PDF bodies
    // from the live browser responses instead — these carry the full session/SCORM
    // context the raw request lacks.
    const pdfByUrl = new Map();
    page.on('response', async (resp) => {
      try {
        const rct = (resp.headers()['content-type'] || '').toLowerCase();
        if (rct.includes('pdf')) {
          const body = await resp.body();
          // Only real PDFs: Chrome's built-in viewer emits a tiny HTML "pdf_embedder"
          // scaffold whose content-type is still application/pdf. Gate on the %PDF-
          // magic bytes so that shell never gets saved as the lesson PDF.
          if (body && body.length > 5 && body.slice(0, 5).toString('latin1') === '%PDF-') {
            pdfByUrl.set(resp.url(), body);
          }
        }
      } catch { /* body may be unavailable on some responses; ignore */ }
    });

    for (const r of resources) {
      if (!r.url) {
        console.log(`   ⏭️  ${r.label} (sin URL)`);
        index.files.push({ label: r.label, skipped: 'no-url' });
        continue;
      }
      console.log(`   📥 ${r.label}...`);
      const pdfSeenBefore = new Set(pdfByUrl.keys());
      try {
        const response = await page.goto(r.url, {
          waitUntil: 'domcontentloaded',
          referer,
          timeout: resourceTimeout,
        });
        await page.waitForTimeout(2500);
        const ct = (response?.headers()['content-type'] || '').toLowerCase();
        const finalUrl = page.url();
        const body = await page.content();

        if (isLoginPage(finalUrl) || /Permiso de acceso denegado/i.test(body)) {
          console.log(`   ⚠️  ${r.label}: permiso denegado`);
          index.files.push({ label: r.label, url: r.url, error: 'permiso-denegado', finalUrl });
          continue;
        }

        let ext = 'html';
        let content = Buffer.from(body, 'utf8');

        if (ct.includes('pdf')) {
          // PDF binario: pedir con request usando cookies del context
          const resp = await context.request.get(r.url, {
            headers: { Referer: referer },
            timeout: resourceTimeout,
          });
          content = await resp.body();
          ext = 'pdf';
        } else if (ct.includes('json')) {
          ext = 'json';
        }

        const fname = `${safeName(r.label)}.${ext}`;
        fs.writeFileSync(path.join(outDir, fname), content);

        // frames/iframes/embeds. El contenido real suele estar en <frame src="FALTemarioLeccion.aspx...">
        const embeds = await page.evaluate(() => {
          const out = [];
          for (const f of document.querySelectorAll('frame[src], iframe[src], embed[src], object[data], video source[src], video[src]')) {
            const src = f.getAttribute('src') || f.getAttribute('data');
            const name = f.getAttribute('name') || f.getAttribute('id') || '';
            if (src) out.push({ tag: f.tagName, name, src });
          }
          // Fallback: regex del JS para IDLeccion
          const match = (document.documentElement.outerHTML || '').match(/FALTemarioLeccion\.aspx\?IDLeccion=(\d+)/);
          if (match) out.push({ tag: 'JS', name: 'leccionFrame', src: `FALTemarioLeccion.aspx?IDLeccion=${match[1]}` });
          return out;
        });

        // Descargar el leccionFrame (contenido real: PDF, HTML de lección, video player)
        const leccion = embeds.find(e => /FALTemarioLeccion\.aspx/i.test(e.src || ''));
        let leccionEntry = null;
        if (leccion) {
          const leccionUrl = new URL(leccion.src, finalUrl).toString();
          const idLeccion = (leccion.src.match(/IDLeccion=(\d+)/i) || [])[1] || null;
          console.log(`      ↳ leccion: ${leccionUrl}`);
          let leccionSaved = false;
          try {
            const resp = await context.request.get(leccionUrl, {
              headers: { Referer: finalUrl },
              timeout: 45000,
            });
            const lct = (resp.headers()['content-type'] || '').toLowerCase();
            const buf = await resp.body();
            // SCORM-gated assets (typically the topic PDF) bounce the raw request to login
            // because the in-browser leccionFrame already opened the lesson. Detect that so
            // we fall through to recover the bytes from the live browser capture instead.
            const looksLikeLogin = !lct.includes('pdf')
              && /Iniciar sesi.n|FLIIdentificarse|Permiso de acceso denegado/i.test(buf.slice(0, 4000).toString('utf8'));

            if (!looksLikeLogin) {
              let lext = 'html';
              if (lct.includes('pdf')) lext = 'pdf';
              else if (lct.includes('json')) lext = 'json';
              else if (lct.includes('video')) lext = 'mp4';
              else if (lct.includes('image/png')) lext = 'png';
              else if (lct.includes('image/jpeg')) lext = 'jpg';
              const lfname = `${safeName(r.label)}.leccion.${lext}`;
              fs.writeFileSync(path.join(outDir, lfname), buf);
              leccionEntry = { url: leccionUrl, file: lfname, contentType: lct, bytes: buf.length };
              leccionSaved = true;

              // Extraer metadatos útiles del HTML (Vimeo/Storyline)
              if (lext === 'html') {
                const text = buf.toString('utf8');
                const canonical = text.match(/<link[^>]+rel="canonical"[^>]+href="([^"]+)"/i);
                const title = text.match(/<title>([^<]+)<\/title>/i);
                const vimeo = text.match(/player\.vimeo\.com\/video\/(\d+)/i);
                const storyline = /Articulate|Storyline|storyline/i.test(text);
                leccionEntry.meta = {};
                if (canonical) leccionEntry.meta.canonicalUrl = canonical[1];
                if (title) leccionEntry.meta.title = title[1].trim();
                if (vimeo) leccionEntry.meta.vimeoId = vimeo[1];
                if (storyline) leccionEntry.meta.format = 'articulate-storyline';
              }

              console.log(`      ↳ ${lfname} (${buf.length} bytes, ${lct})`);
            }
            // looksLikeLogin → fall through to the capture recovery below.
          } catch (e) {
            // Raw fetch failed (timeout on a degraded campus, network error). The in-browser
            // leccionFrame may still have streamed the asset — fall through to recover it.
            leccionEntry = { url: leccionUrl, error: e.message };
          }

          // Recovery path for SCORM-gated PDFs: both a login bounce AND a raw-fetch failure
          // land here. The leccionFrame streams the binary into the browser, so pull it from
          // the live capture, matched by IDLeccion. Synchronous wait prevents mis-attribution.
          if (!leccionSaved) {
            const captured = await waitForCapturedPdf(page, pdfByUrl, idLeccion, pdfSeenBefore, 45000);
            if (captured) {
              const lfname = `${safeName(r.label)}.leccion.pdf`;
              fs.writeFileSync(path.join(outDir, lfname), captured.buf);
              leccionEntry = { url: captured.url, file: lfname, contentType: 'application/pdf', bytes: captured.buf.length, via: captured.matchedById ? 'browser-capture:id' : 'browser-capture:window' };
              console.log(`      ↳ ${lfname} (${captured.buf.length} bytes, captured from frame${captured.matchedById ? ' by IDLeccion' : ''})`);
            } else {
              if (!leccionEntry) leccionEntry = { url: leccionUrl, error: 'sin contenido: raw fetch falló y sin PDF capturado' };
              console.log(`      ⚠️ ${r.label}: ${leccionEntry.error || 'lección sin PDF capturado'}`);
            }
          }
        }

        index.files.push({
          label: r.label,
          url: r.url,
          finalUrl,
          file: fname,
          contentType: ct,
          bytes: content.length,
          embeds: embeds.length ? embeds : undefined,
          leccion: leccionEntry,
        });
      } catch (e) {
        console.log(`   ⚠️  ${r.label}: ${e.message}`);
        index.files.push({ label: r.label, url: r.url, error: e.message });
      }
    }

    fs.writeFileSync(path.join(outDir, 'index.json'), JSON.stringify(index, null, 2), 'utf8');
    console.log(`💾 ${path.join(outDir, 'index.json')}`);
    return index;
  });
}

async function cmdTakeExam(modArg, topArg) {
  const moduleNum = parseInt(modArg, 10);
  const topicNum = parseInt(topArg, 10);
  if (!moduleNum || !topicNum) throw new Error('Uso: take-exam <modulo> <tema>');
  const code = `M${moduleNum}T${topicNum}`;

  const latest = findLatestPendingJson();
  if (!latest) throw new Error('No hay dumps/pending-*.json. Corré explore-pending primero.');

  const allTopics = (latest.modules || []).flatMap(m => (m.topics || []).map(t => ({ ...t, _module: m.num })));
  const topic = allTopics.find(t => t._module === moduleNum && t.examCode === code);
  if (!topic) throw new Error(`No encontré ${code} en el último scan.`);

  if (topic.completed) {
    console.log(`✅ ${code} ya está completado (${topic.completedAt || 'superado'}). No se abre.`);
    return { code, status: 'already-completed', completedAt: topic.completedAt };
  }

  return withBrowser(async ({ page }) => {
    // Contextualizar con temario primero para que el examen se abra con sesión válida
    await gotoTemario(page);
    await clickExpandirTodo(page);

    let examUrl = topic.examUrl;
    if (!examUrl) {
      // Re-escanear el módulo actual para buscar el link del examen
      console.log('   ℹ️ examUrl no estaba en scan; refrescando módulo...');
      const fresh = await scanModuleProgress(page, moduleNum);
      const freshTopic = (fresh.topics || []).find(t => t.examCode === code);
      if (freshTopic?.examUrl) examUrl = freshTopic.examUrl;
    }
    if (!examUrl) throw new Error(`No encontré URL del examen ${code}.`);

    console.log(`🎯 Abriendo examen ${code}: ${topic.title || topic.topicTitle || ''}`);
    console.log(`🌐 ${examUrl}`);
    await page.goto(examUrl, { waitUntil: 'domcontentloaded', referer: page.url() });
    await page.waitForTimeout(2500);

    // Intentar clickear botón de confirmación si aparece pantalla previa al examen.
    const started = await clickFirstVisible(page, examStartButtons(page), 3000);
    if (started) {
      console.log('▶️ Examen iniciado.');
      await page.waitForTimeout(2500);
    } else {
      console.log('ℹ️ No encontré botón de inicio automático. La pantalla ya está en modo examen o requiere click manual.');
    }

    await dumpDebug(page, `exam-${code}`);
    console.log('\n👉 Respondé el examen en el navegador.');
    console.log('👉 Cuando lo hayas terminado Y entregado, presioná ENTER acá para cerrar.');
    await waitEnter('');

    return { code, status: 'opened', examUrl, finalUrl: page.url() };
  });
}

async function extractExamQuestions(page) {
  return page.evaluate(() => {
    // Estrategia: agrupar inputs radio/checkbox por atributo name (cada grupo = una pregunta).
    const inputs = Array.from(document.querySelectorAll('input[type="radio"], input[type="checkbox"]'));
    const groups = new Map();
    for (const inp of inputs) {
      const name = inp.getAttribute('name') || '';
      if (!name) continue;
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(inp);
    }

    const questions = [];
    let idx = 0;
    for (const [name, opts] of groups) {
      idx++;
      // 1) Subir hasta el <li class="test-question"> (estructura del campus Tech).
      let questionLi = opts[0];
      for (let i = 0; i < 10 && questionLi; i++) {
        questionLi = questionLi.parentElement;
        if (!questionLi) break;
        if (questionLi.tagName === 'LI' && /test-question\b/i.test(questionLi.className || '')) break;
      }

      // 2) Enunciado real: .test-question-text dentro del <li>.
      let statement = '';
      if (questionLi) {
        const textEl = questionLi.querySelector('.test-question-text, .test-question__text, .pregunta-texto');
        if (textEl) statement = (textEl.innerText || textEl.textContent || '').trim();
      }

      // 3) Fallback: si no hubo .test-question-text, usar el ancestor común clásico.
      let ancestor = opts[0];
      if (!statement) {
        for (let i = 0; i < 8 && ancestor; i++) {
          ancestor = ancestor.parentElement;
          if (!ancestor) break;
          const tag = ancestor.tagName.toLowerCase();
          if (['fieldset', 'li', 'tr', 'div'].includes(tag)) {
            if (opts.every(o => ancestor.contains(o))) {
              const hasOtherGroup = Array.from(ancestor.querySelectorAll('input[type="radio"],input[type="checkbox"]'))
                .some(o => (o.getAttribute('name') || '') !== name);
              if (!hasOtherGroup) break;
            }
          }
        }
      }

      const options = opts.map(inp => {
        let label = '';
        const id = inp.id;
        if (id) {
          const lbl = document.querySelector(`label[for="${id}"]`);
          if (lbl) label = (lbl.innerText || '').trim();
        }
        if (!label) {
          const parentLabel = inp.closest('label');
          if (parentLabel) label = (parentLabel.innerText || '').trim();
        }
        if (!label) {
          const next = inp.nextSibling;
          if (next && next.textContent) label = next.textContent.trim();
        }
        return { value: inp.value, label };
      });

      // Si llegamos aquí sin statement, fallback al containerText - labels.
      if (!statement) {
        const containerText = ancestor ? (ancestor.innerText || '').trim() : '';
        statement = containerText;
        for (const o of options) {
          if (o.label) statement = statement.replace(o.label, '');
        }
        statement = statement.replace(/\s+/g, ' ').trim();
      }

      // Limpieza: quitar sufijo "Seleccione la respuesta adecuada" y numeración inicial "N.".
      statement = statement
        .replace(/Seleccione la respuesta adecuada\.?/gi, '')
        .replace(/^\s*\d+\.\s*/, '')
        .replace(/\s+/g, ' ')
        .trim();

      questions.push({
        index: idx,
        inputName: name,
        type: opts[0].type,
        statement,
        options,
      });
    }

    return {
      url: location.href,
      title: document.title,
      questionCount: questions.length,
      questions,
    };
  });
}

async function cmdAssistExam(modArg, topArg) {
  const moduleNum = parseInt(modArg, 10);
  const topicNum = parseInt(topArg, 10);
  if (!moduleNum || !topicNum) throw new Error('Uso: assist-exam <modulo> <tema>');
  const code = `M${moduleNum}T${topicNum}`;

  const latest = findLatestPendingJson();
  if (!latest) throw new Error('No hay dumps/pending-*.json. Corré explore-pending primero.');
  const allTopics = (latest.modules || []).flatMap(m => (m.topics || []).map(t => ({ ...t, _module: m.num })));
  const topic = allTopics.find(t => t._module === moduleNum && t.examCode === code);
  if (!topic) throw new Error(`No encontré ${code} en el último scan.`);

  return withBrowser(async ({ page }) => {
    await gotoTemario(page);
    await clickExpandirTodo(page);

    let examUrl = topic.examUrl;
    if (!examUrl) {
      const fresh = await scanModuleProgress(page, moduleNum);
      const freshTopic = (fresh.topics || []).find(t => t.examCode === code);
      if (freshTopic?.examUrl) examUrl = freshTopic.examUrl;
    }
    if (!examUrl) throw new Error(`No encontré URL del examen ${code}.`);

    console.log(`🎯 Abriendo examen ${code}`);
    await page.goto(examUrl, { waitUntil: 'domcontentloaded', referer: page.url() });
    await page.waitForTimeout(2500);

    // Dos pantallas posibles: (1) confirmación "¿Desea hacer el examen?" → Sí; (2) ya está la lista de preguntas.
    // Intentar múltiples rondas de click hasta ver inputs de radio/checkbox (= examen en curso).
    for (let attempt = 0; attempt < 3; attempt++) {
      const inputsCount = await page.locator('input[type="radio"], input[type="checkbox"]').count();
      if (inputsCount > 0) {
        console.log(`   ✓ Examen listo (${inputsCount} opciones detectadas)`);
        break;
      }
      const clicked = await clickFirstVisible(page, examStartButtons(page), 2500);
      if (clicked) {
        console.log(`   ▶️ Click de confirmación ${attempt + 1}`);
        await page.waitForTimeout(3500);
      } else {
        break;
      }
    }
    await page.waitForTimeout(1500);

    // Si las preguntas están en un iframe, usarlo
    let target = page;
    for (const frame of page.frames()) {
      const url = frame.url() || '';
      if (/Test|Examen|Pregunta/i.test(url) && frame !== page.mainFrame()) {
        target = frame;
        break;
      }
    }

    ensureDumpDir();
    const htmlFile = path.join(DUMP_DIR, `exam-${code}.html`);
    fs.writeFileSync(htmlFile, await page.content(), 'utf8');
    const pngFile = path.join(DUMP_DIR, `exam-${code}.png`);
    await page.screenshot({ path: pngFile, fullPage: true });

    const extracted = await extractExamQuestions(target);
    const outFile = path.join(DUMP_DIR, `exam-${code}.json`);
    fs.writeFileSync(outFile, JSON.stringify({
      examCode: code,
      module: moduleNum,
      topic: topicNum,
      topicTitle: topic.title || topic.topicTitle,
      timestamp: new Date().toISOString(),
      ...extracted,
    }, null, 2), 'utf8');

    console.log(`📝 Preguntas detectadas: ${extracted.questionCount}`);
    console.log(`💾 ${outFile}`);
    console.log(`🪲 HTML: ${htmlFile}`);
    console.log(`🪲 Screenshot: ${pngFile}`);

    if (extracted.questionCount === 0) {
      console.log('⚠️ No detecté preguntas automáticamente. Revisá el HTML/screenshot; puede estar en otro iframe o usar un widget custom.');
    } else {
      for (const q of extracted.questions.slice(0, 3)) {
        console.log(`\n[${q.index}] ${q.statement.slice(0, 120)}${q.statement.length > 120 ? '…' : ''}`);
        for (const o of q.options) console.log(`   ${o.value}) ${o.label.slice(0, 80)}`);
      }
      if (extracted.questionCount > 3) console.log(`   ... y ${extracted.questionCount - 3} preguntas más en el JSON`);
    }

    console.log('\n✅ Extracción completa. Cerrando navegador para liberar user-data.');
    console.log('   Usá /entregar o fill-exam para aplicar y enviar las respuestas.');

    return { code, questionCount: extracted.questionCount, file: outFile };
  });
}

async function cmdFillExam(modArg, topArg, modeArg) {
  const moduleNum = parseInt(modArg, 10);
  const topicNum = parseInt(topArg, 10);
  const mode = (modeArg || 'review').toLowerCase(); // 'dry' (aplica, nunca entrega) | 'review' (ENTER→entrega) | 'submit'
  if (!moduleNum || !topicNum) throw new Error('Uso: fill-exam <modulo> <tema> [dry|review|submit]');
  const code = `M${moduleNum}T${topicNum}`;

  const answersPath = path.join(__dirname, '..', 'exams', `respuestas-${code}.json`);
  if (!fs.existsSync(answersPath)) {
    throw new Error(`No existe ${answersPath}. Corré /responder primero para generar respuestas.`);
  }
  const answersDoc = JSON.parse(fs.readFileSync(answersPath, 'utf8'));
  let rawAnswers = answersDoc.answers || answersDoc.respuestas || answersDoc;
  if (!Array.isArray(rawAnswers)) throw new Error(`El JSON ${answersPath} no tiene un array de respuestas.`);

  // Normalizar: aceptar dos schemas.
  //   Canónico: { questionIndex, inputName, optionValue }
  //   Alternativo: { q, choiceIndex } — requiere cruzar con exam-M<code>.json para obtener inputName/value
  const examPath = path.join(DUMP_DIR, `exam-${code}.json`);
  let examMeta = null;
  if (fs.existsSync(examPath)) {
    examMeta = JSON.parse(fs.readFileSync(examPath, 'utf8'));
  }
  const questions = examMeta?.questions || [];

  const answers = rawAnswers.map(a => {
    // Schema con inputName + (optionValue|value)
    const directValue = a.optionValue ?? a.value;
    if (a.inputName && directValue != null) {
      return {
        questionIndex: a.questionIndex ?? a.index ?? a.q ?? null,
        inputName: a.inputName,
        optionValue: String(directValue),
        optionLabel: a.optionLabel || a.label || a.choiceText || '',
      };
    }
    const qIdx = a.q ?? a.index ?? a.questionIndex ?? null;
    // Schema exam-support: {index, selected} (selected es 1-based) → cruzar con examMeta
    if (qIdx != null && a.selected != null && questions.length) {
      const q = questions.find(x => x.index === qIdx);
      if (q && q.options) {
        const cIdx = parseInt(a.selected, 10) - 1; // 1-based → 0-based
        if (q.options[cIdx]) {
          return {
            questionIndex: qIdx,
            inputName: q.inputName,
            optionValue: String(q.options[cIdx].value),
            optionLabel: q.options[cIdx].label,
          };
        }
      }
    }
    // Schema {q|index, choiceIndex} (0-based) → resolver usando examMeta
    const cIdx = a.choiceIndex ?? null;
    if (qIdx != null && cIdx != null && questions.length) {
      const q = questions.find(x => x.index === qIdx);
      if (q && q.options && q.options[cIdx]) {
        return {
          questionIndex: qIdx,
          inputName: q.inputName,
          optionValue: String(q.options[cIdx].value),
          optionLabel: q.options[cIdx].label,
        };
      }
    }
    return { questionIndex: qIdx, inputName: null, optionValue: null, optionLabel: a.choiceText || a.label || '' };
  });
  if (!answers.length) throw new Error(`Sin respuestas tras normalizar.`);

  const latest = findLatestPendingJson();
  if (!latest) throw new Error('Falta dumps/pending-*.json. Corré explore-pending.');
  const allTopics = (latest.modules || []).flatMap(m => (m.topics || []).map(t => ({ ...t, _module: m.num })));
  const topic = allTopics.find(t => t._module === moduleNum && t.examCode === code);
  if (!topic) throw new Error(`No encontré ${code} en el último scan.`);

  return withBrowser(async ({ page }) => {
    await gotoTemario(page);
    await clickExpandirTodo(page);

    let examUrl = topic.examUrl;
    if (!examUrl) {
      const fresh = await scanModuleProgress(page, moduleNum);
      const freshTopic = (fresh.topics || []).find(t => t.examCode === code);
      if (freshTopic?.examUrl) examUrl = freshTopic.examUrl;
    }
    if (!examUrl) throw new Error(`No encontré URL del examen ${code}.`);

    console.log(`🎯 Abriendo examen ${code}`);
    await page.goto(examUrl, { waitUntil: 'domcontentloaded', referer: page.url() });
    await page.waitForTimeout(2500);

    for (let attempt = 0; attempt < 3; attempt++) {
      const inputsCount = await page.locator('input[type="radio"], input[type="checkbox"]').count();
      if (inputsCount > 0) break;
      const clicked = await clickFirstVisible(page, examStartButtons(page), 2500);
      if (clicked) await page.waitForTimeout(3500);
      else break;
    }

    console.log(`🌐 URL examen: ${page.url()}`);

    // Buscar el frame (incluyendo mainFrame) que REALMENTE tenga inputs del examen.
    // Probamos cada frame con document.querySelectorAll directo (no locator) para evitar
    // que el locator cross-frame confunda el conteo.
    let target = null;
    let bestCount = 0;
    for (const frame of page.frames()) {
      try {
        const count = await frame.evaluate(() => document.querySelectorAll('input[type="radio"], input[type="checkbox"]').length);
        if (count > bestCount) {
          bestCount = count;
          target = frame;
        }
      } catch (_) { /* frame detached */ }
    }
    if (!target) target = page.mainFrame();
    console.log(`   📋 Inputs radio/checkbox en target: ${bestCount} (frame: ${target === page.mainFrame() ? 'main' : target.url() || '<sin url>'})`);

    const domSample = await target.evaluate(() => {
      const els = document.querySelectorAll('input[type="radio"], input[type="checkbox"]');
      return Array.from(els).slice(0, 6).map(e => ({ name: e.name, value: e.value, id: e.id }));
    });
    console.log(`   🔬 Primeros inputs en DOM:`, JSON.stringify(domSample));

    // Aplicar respuestas en una sola evaluate() para evitar race conditions con el timer del examen.
    console.log(`📝 Aplicando ${answers.length} respuestas...`);
    const toApply = answers
      .filter(a => a.inputName && a.optionValue != null)
      .map(a => ({ questionIndex: a.questionIndex, inputName: a.inputName, optionValue: String(a.optionValue) }));

    const applyResult = await target.evaluate(items => {
      const out = { applied: 0, missed: [], debug: {
        totalInputs: document.querySelectorAll('input[type="radio"], input[type="checkbox"]').length,
        itemsReceived: items.length,
        firstItem: items[0] || null,
        firstInputName: (document.querySelectorAll('input[type="radio"]')[0] || {}).name || null,
      }};
      for (const it of items) {
        let el = document.getElementById(`${it.inputName}a${it.optionValue}`);
        if (!el) {
          const q = document.querySelectorAll(`input[name="${it.inputName}"]`);
          for (const r of q) {
            if (r.value === it.optionValue) { el = r; break; }
          }
        }
        if (!el) {
          out.missed.push({ questionIndex: it.questionIndex, reason: 'no encontrado en DOM', tryId: `${it.inputName}a${it.optionValue}` });
          continue;
        }
        // Disparar un click real (activa onclick/onchange handlers del framework del campus).
        el.click();
        if (el.checked) out.applied++;
        else out.missed.push({ questionIndex: it.questionIndex, reason: 'click no marcó el input' });
      }
      return out;
    }, toApply);
    console.log(`   🔬 Debug evaluate:`, JSON.stringify(applyResult.debug));

    const applied = applyResult.applied;
    const missed = applyResult.missed.concat(
      answers.filter(a => !a.inputName || a.optionValue == null)
             .map(a => ({ questionIndex: a.questionIndex, reason: 'sin inputName/optionValue' }))
    );
    console.log(`   ✅ Aplicadas: ${applied}/${answers.length}`);
    if (missed.length) {
      console.log(`   ⚠️ No aplicadas: ${missed.length}`);
      for (const m of missed) console.log(`      Q${m.questionIndex}: ${m.reason}`);
    }
    console.log(`   ✅ Aplicadas: ${applied}/${answers.length}`);
    if (missed.length) {
      console.log(`   ⚠️ No aplicadas: ${missed.length}`);
      for (const m of missed) console.log(`      Q${m.questionIndex}: ${m.reason}`);
    }

    // Doble verificación: contar radios efectivamente marcados en el target.
    const checkedCount = await target.locator('input[type="radio"]:checked, input[type="checkbox"]:checked').count();
    console.log(`   🔎 Radios marcados en DOM: ${checkedCount}`);

    ensureDumpDir();
    const shot = path.join(DUMP_DIR, `fill-${code}-applied.png`);
    await page.screenshot({ path: shot, fullPage: true });
    console.log(`📸 ${shot}`);

    // BLINDAJE anti-entrega-en-0/incompleta. Aplica a CUALQUIER modo que entregue (submit y review).
    // Bug previo: 'applied < answers.length' no cubría answers.length===0 (0<0 es false) → entregaba vacío → nota 0.
    const wouldSubmit = mode === 'submit' || mode === 'review';
    if (wouldSubmit && (answers.length === 0 || applied === 0 || checkedCount === 0)) {
      console.log(`🛑 ABORT: 0 respuestas para entregar (answers=${answers.length}, applied=${applied}, marcados=${checkedCount}). NO entrego examen vacío.`);
      return { code, applied, missed: missed.length, mode, aborted: 'zero-answers' };
    }
    if (wouldSubmit && applied < answers.length) {
      console.log(`🛑 ABORT: solo ${applied}/${answers.length} respuestas aplicadas. No entrego examen incompleto.`);
      console.log('   Revisá el screenshot, corregí el schema/respuestas, y volvé a correr fill-exam.');
      return { code, applied, missed: missed.length, mode, aborted: 'incomplete-answers' };
    }
    if (wouldSubmit && checkedCount < answers.length) {
      console.log(`🛑 ABORT: DOM muestra ${checkedCount} marcados pero hay ${answers.length} respuestas. Discrepancia.`);
      return { code, applied, missed: missed.length, mode, aborted: 'dom-mismatch' };
    }

    if (mode === 'submit') {
      console.log('📤 Buscando botón de entregar...');
      // Aceptar cualquier confirm() nativo que dispare el submit.
      page.on('dialog', async d => {
        console.log(`   💬 Diálogo nativo: ${d.type()} "${d.message()}" → accept`);
        await d.accept();
      });

      // Click directo al botón por name="btnEntregar" (lo vimos en el HTML). Esperar navegación.
      const urlBefore = page.url();
      try {
        const submitLocator = target.locator('input[name="btnEntregar"], input[type="submit"][value*="Entregar" i], button:has-text("Entregar")').first();
        await Promise.all([
          page.waitForURL(u => u !== urlBefore, { timeout: 10000 }).catch(() => null),
          submitLocator.click({ timeout: 4000 }),
        ]);
      } catch (e) {
        console.log(`   ⚠️ Click falló: ${e.message}. Intento submit programático del form.`);
        await target.evaluate(() => {
          const f = document.forms['PreguntaTest'] || document.querySelector('form');
          if (f) f.submit();
        });
      }

      await page.waitForTimeout(2500);
      // Puede aparecer un modal HTML extra con botón "Sí/Confirmar" (no un confirm nativo).
      await clickFirstVisible(page, [
        page.getByRole('button', { name: /Sí|Confirmar|Aceptar|Entregar/i }),
        page.locator('input[type="submit"][value*="Sí" i]'),
        page.locator('input[type="button"][value*="Confirmar" i]'),
      ], 2500);
      await page.waitForTimeout(3500);

      const post = path.join(DUMP_DIR, `fill-${code}-submitted.png`);
      await page.screenshot({ path: post, fullPage: true });
      const urlAfter = page.url();
      const navigated = urlAfter !== urlBefore;
      console.log(`📤 URL antes: ${urlBefore}`);
      console.log(`📤 URL después: ${urlAfter}`);
      console.log(`📤 Navegó: ${navigated ? 'SÍ' : 'NO'}. Screenshot: ${post}`);
      if (!navigated) {
        console.log('⚠️ La página NO navegó. El examen probablemente NO se entregó. Revisá el screenshot.');
      }
    } else if (mode === 'dry') {
      console.log('\n👉 MODO DRY: respuestas aplicadas. NO se entrega y NO se toca el botón "Entregar".');
      console.log(`👉 ${applied}/${answers.length} aplicadas · ${checkedCount} marcadas en el DOM. Revisalas en la ventana.`);
      console.log('👉 Si está todo OK, entregá VOS manualmente en la ventana. ENTER acá solo cierra el navegador (no entrega).');
      await waitEnter('ENTER para cerrar (no entrega): ');
    } else {
      console.log('\n👉 Respuestas aplicadas pero NO entregadas (modo review).');
      console.log('👉 Revisá el navegador. Cuando estés listo, presioná ENTER acá para entregar automáticamente.');
      console.log('👉 O cerrá con Ctrl+C si preferís entregar manualmente.');
      await waitEnter('ENTER para entregar: ');
      const submitted = await clickFirstVisible(page, [
        page.getByRole('button', { name: /Entregar|Finalizar|Enviar/i }),
        page.locator('input[type="submit"][value*="Entregar" i]'),
        page.locator('input[type="submit"][value*="Finalizar" i]'),
        page.locator('a:has-text("Entregar")'),
        page.locator('button:has-text("Entregar")'),
      ], 4000);
      if (submitted) {
        await page.waitForTimeout(2500);
        await clickFirstVisible(page, [
          page.getByRole('button', { name: /Sí|Confirmar|Aceptar|Entregar/i }),
          page.locator('input[type="submit"][value*="Sí" i]'),
        ], 2500);
        await page.waitForTimeout(3000);
        console.log('📤 Entregado.');
      } else {
        console.log('⚠️ No encontré botón de entregar.');
      }
    }

    return { code, applied, missed: missed.length, mode };
  });
}

async function cmdListPending(modArg) {
  const mod = modArg ? parseInt(modArg, 10) : null;
  const latest = findLatestPendingJson();
  if (!latest) throw new Error('No hay dumps/pending-*.json. Corré explore-pending primero.');
  const out = [];
  for (const m of latest.modules || []) {
    if (mod && m.num !== mod) continue;
    for (const t of m.topics || []) {
      if (t.examCode && !t.completed) {
        out.push({
          module: m.num,
          moduleTitle: m.title,
          topic: t.num || null,
          topicTitle: t.title,
          examCode: t.examCode,
          examUrl: t.examUrl,
        });
      }
    }
  }
  console.log(`Pendientes${mod ? ` M${mod}` : ''}: ${out.length}`);
  for (const p of out) console.log(`   ${p.examCode} — ${p.topicTitle}`);
  return out;
}

async function cmdDumpHome() {
  return withBrowser(async ({ page }) => {
    await page.goto(HOME_URL, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(3000);
    await dumpDebug(page, 'home');
    return { url: page.url() };
  });
}

async function cmdOpenModule(numArg) {
  const num = parseInt(numArg, 10);
  if (!num) throw new Error('Uso: open-module <n>');
  return withBrowser(async ({ page }) => {
    await gotoTemario(page);
    await clickExpandirTodo(page);
    const clicked = await clickFirstVisible(page, [
      page.getByText(new RegExp(`^M[oó]dulo\\s+${num}\\b`, 'i')),
      page.locator(`a:has-text("Modulo ${num}")`),
    ], 5000);
    if (!clicked) throw new Error(`No se encontró Módulo ${num}`);
    await page.waitForTimeout(4000);
    ensureDumpDir();
    const html = await page.content();
    const file = path.join(DUMP_DIR, `modulo-${num}-${Date.now()}.html`);
    fs.writeFileSync(file, html, 'utf8');
    console.log(`💾 ${file}`);
    return { module: num, url: page.url(), file };
  });
}

// ===================== Helpers compartidos de examen =====================
// NOTA: por ahora cmdFillExam mantiene su versión inline (probada en vivo). Estos helpers
// los usa do-exam (sesión única). Unificar fill-exam con ellos más adelante (dedup pendiente).

// Normaliza respuestas de varios schemas al canónico {questionIndex, inputName, optionValue}.
function normalizeAnswers(rawAnswers, questions) {
  return rawAnswers.map(a => {
    const directValue = a.optionValue ?? a.value;
    if (a.inputName && directValue != null) {
      return { questionIndex: a.questionIndex ?? a.index ?? a.q ?? null, inputName: a.inputName, optionValue: String(directValue), optionLabel: a.optionLabel || a.label || a.choiceText || '' };
    }
    const qIdx = a.q ?? a.index ?? a.questionIndex ?? null;
    if (qIdx != null && a.selected != null && questions.length) {
      const q = questions.find(x => x.index === qIdx);
      if (q && q.options) {
        const cIdx = parseInt(a.selected, 10) - 1; // 1-based → 0-based
        if (q.options[cIdx]) return { questionIndex: qIdx, inputName: q.inputName, optionValue: String(q.options[cIdx].value), optionLabel: q.options[cIdx].label };
      }
    }
    const cIdx = a.choiceIndex ?? null;
    if (qIdx != null && cIdx != null && questions.length) {
      const q = questions.find(x => x.index === qIdx);
      if (q && q.options && q.options[cIdx]) return { questionIndex: qIdx, inputName: q.inputName, optionValue: String(q.options[cIdx].value), optionLabel: q.options[cIdx].label };
    }
    return { questionIndex: qIdx, inputName: null, optionValue: null, optionLabel: a.choiceText || a.label || '' };
  });
}

// Abre la URL del examen y, si hace falta, clickea la confirmación hasta ver inputs.
async function openExamLive(page, examUrl) {
  await page.goto(examUrl, { waitUntil: 'domcontentloaded', referer: page.url() });
  await page.waitForTimeout(2500);

  // Are the question inputs already present in ANY frame?
  const hasInputs = async () => {
    for (const fr of page.frames()) {
      try {
        if (await fr.locator('input[type="radio"], input[type="checkbox"]').count() > 0) return true;
      } catch (_) { /* frame detached */ }
    }
    return false;
  };

  // If we're still on the confirmation page ("¿Desea hacer el examen?"), click "start".
  for (let attempt = 0; attempt < 3 && !(await hasInputs()); attempt++) {
    const clicked = await clickFirstVisible(page, examStartButtons(page), 4000);
    if (!clicked) break;
    await page.waitForTimeout(3500);
  }

  // The exam page (FALTemarioTest.aspx) often COMMITS before its questions render on a
  // degraded campus — extracting immediately yields 0 questions and aborts AFTER the
  // exam was already opened, leaving a half-used attempt ("ingresado, no terminado").
  // Aborting post-open is the worst outcome, so be very tolerant here: poll up to ~2 min
  // for the inputs to appear, and reload once midway (the exam body sometimes needs a
  // fresh load to populate). This is the fix for the "zero-questions" abort on a slow campus.
  const start = Date.now();
  const deadline = start + 120000;
  let reloaded = false;
  while (Date.now() < deadline) {
    if (await hasInputs()) break;
    if (!reloaded && Date.now() - start > 40000) {
      console.log('   ↻ Preguntas aún no renderizan — recargo la página del examen una vez...');
      await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
      reloaded = true;
    }
    await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(2500);
  }
  console.log(`🌐 URL examen: ${page.url()}`);
}

// Devuelve el frame (incluido mainFrame) que realmente tiene los inputs del examen.
async function pickExamFrame(page) {
  let target = null, bestCount = 0;
  for (const frame of page.frames()) {
    try {
      const count = await frame.evaluate(() => document.querySelectorAll('input[type="radio"], input[type="checkbox"]').length);
      if (count > bestCount) { bestCount = count; target = frame; }
    } catch (_) { /* frame detached */ }
  }
  if (!target) target = page.mainFrame();
  console.log(`   📋 Inputs en target: ${bestCount} (frame: ${target === page.mainFrame() ? 'main' : target.url() || '<sin url>'})`);
  return { target, count: bestCount };
}

// Aplica respuestas en una sola evaluate() (evita races con el timer). Devuelve {applied, missed}.
async function applyAnswersToExam(target, answers) {
  const toApply = answers
    .filter(a => a.inputName && a.optionValue != null)
    .map(a => ({ questionIndex: a.questionIndex, inputName: a.inputName, optionValue: String(a.optionValue) }));
  const applyResult = await target.evaluate(items => {
    const out = { applied: 0, missed: [], debug: {
      totalInputs: document.querySelectorAll('input[type="radio"], input[type="checkbox"]').length,
      itemsReceived: items.length,
      firstItem: items[0] || null,
    }};
    for (const it of items) {
      let el = document.getElementById(`${it.inputName}a${it.optionValue}`);
      if (!el) {
        const q = document.querySelectorAll(`input[name="${it.inputName}"]`);
        for (const r of q) { if (r.value === it.optionValue) { el = r; break; } }
      }
      if (!el) { out.missed.push({ questionIndex: it.questionIndex, reason: 'no encontrado en DOM' }); continue; }
      el.click(); // dispara onclick/onchange del framework del campus
      if (el.checked) out.applied++;
      else out.missed.push({ questionIndex: it.questionIndex, reason: 'click no marcó' });
    }
    return out;
  }, toApply);
  console.log(`   🔬 Debug:`, JSON.stringify(applyResult.debug));
  const missed = applyResult.missed.concat(
    answers.filter(a => !a.inputName || a.optionValue == null)
           .map(a => ({ questionIndex: a.questionIndex, reason: 'sin inputName/optionValue' }))
  );
  return { applied: applyResult.applied, missed };
}

// Entrega el examen aceptando el confirm() nativo. Devuelve {navigated, urlAfter, screenshot}.
async function submitExam(page, target, code) {
  console.log('📤 Entregando...');
  page.on('dialog', async d => { console.log(`   💬 Diálogo nativo: ${d.type()} "${d.message()}" → accept`); await d.accept(); });
  const urlBefore = page.url();
  try {
    const submitLocator = target.locator('input[name="btnEntregar"], input[type="submit"][value*="Entregar" i], button:has-text("Entregar")').first();
    await Promise.all([
      page.waitForURL(u => u !== urlBefore, { timeout: 10000 }).catch(() => null),
      submitLocator.click({ timeout: 4000 }),
    ]);
  } catch (e) {
    const msg = e.message.split('\n')[0];
    // El click puede "fallar" porque la navegación de la entrega tardó más que el
    // timeout, PERO la navegación ya se disparó. Si la URL cambió, la entrega salió:
    // NO reintentar (el fallback chocaría contra un contexto en plena navegación).
    if (page.url() !== urlBefore) {
      console.log(`   ✓ El click disparó la navegación (${msg}). Entrega en curso, no reintento.`);
    } else {
      console.log(`   ⚠️ Click falló: ${msg}. Intento submit programático.`);
      try {
        await target.evaluate(() => { const f = document.forms['PreguntaTest'] || document.querySelector('form'); if (f) f.submit(); });
      } catch (e2) {
        const msg2 = e2.message.split('\n')[0];
        // "Execution context was destroyed" / "frame detached" durante el evaluate
        // significa que la página navegó: la entrega SE EJECUTÓ. No es un fallo.
        if (/context was destroyed|because of a navigation|frame.*detached|not attached/i.test(msg2)) {
          console.log(`   ✓ El submit programático navegó (${msg2}). Entrega en curso.`);
        } else {
          console.log(`   ⚠️ Submit programático falló: ${msg2}`);
        }
      }
    }
  }
  await page.waitForTimeout(2500);
  await clickFirstVisible(page, [
    page.getByRole('button', { name: /Sí|Confirmar|Aceptar|Entregar/i }),
    page.locator('input[type="submit"][value*="Sí" i]'),
  ], 2500).catch(() => false);
  await page.waitForTimeout(3500).catch(() => null);
  ensureDumpDir();
  const post = path.join(DUMP_DIR, `fill-${code}-submitted.png`);
  // El screenshot nunca debe tumbar la confirmación de entrega.
  await page.screenshot({ path: post, fullPage: true }).catch(() => null);
  const urlAfter = page.url();
  const navigated = urlAfter !== urlBefore;
  console.log(`📤 URL después: ${urlAfter} · navegó: ${navigated ? 'SÍ' : 'NO'}`);
  return { navigated, urlAfter, screenshot: post };
}

// Lee el tiempo restante del examen ("Tiempo para realizar el examen: 0h 44m 27s" o "HH:MM:SS").
async function readExamRemainingSeconds(page) {
  try {
    return await page.evaluate(() => {
      const txt = document.body ? (document.body.innerText || '') : '';
      let m = txt.match(/(\d+)\s*h\s*(\d+)\s*m\s*(\d+)\s*s/i);
      if (m) return (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]);
      m = txt.match(/\b(\d{1,2}):(\d{2}):(\d{2})\b/);
      if (m) return (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]);
      return null;
    });
  } catch (_) { return null; }
}

// do-exam: UNA sola sesión. Abre el examen (arranca timer), extrae preguntas, ESPERA (browser
// abierto) a que el orquestador escriba exams/respuestas-<code>.json, aplica y entrega. La espera
// está acotada por el timer del examen (aborta sin entregar si se agota).
async function cmdDoExam(modArg, topArg, modeArg) {
  const moduleNum = parseInt(modArg, 10);
  const topicNum = parseInt(topArg, 10);
  const mode = (modeArg || 'submit').toLowerCase(); // 'submit' (default) | 'dry' (no entrega)
  if (!moduleNum || !topicNum) throw new Error('Uso: do-exam <modulo> <tema> [submit|dry]');
  const code = `M${moduleNum}T${topicNum}`;
  const POLL_MS = 3000;

  // Machine-readable outcome for the scheduler wrapper (scripts/tick.js): it reads
  // this to decide success vs. Telegram rescue. Written on every exit path.
  const resultPath = path.join(DUMP_DIR, `do-result-${code}.json`);
  const finish = (r) => {
    try {
      ensureDumpDir();
      fs.writeFileSync(resultPath, JSON.stringify({ code, at: new Date().toISOString(), ...r }, null, 2), 'utf8');
    } catch (_) { /* never let result-writing mask the real outcome */ }
    return r;
  };
  if (fs.existsSync(resultPath)) { try { fs.unlinkSync(resultPath); } catch (_) {} }

  const latest = findLatestPendingJson();
  if (!latest) throw new Error('Falta dumps/pending-*.json. Corré explore-pending.');
  const allTopics = (latest.modules || []).flatMap(m => (m.topics || []).map(t => ({ ...t, _module: m.num })));
  const topic = allTopics.find(t => t._module === moduleNum && t.examCode === code);
  if (!topic) throw new Error(`No encontré ${code} en el último scan.`);

  // do-exam espera un SENTINELA final (respuestas-<code>.submit.json), no el archivo crudo que
  // escribe exam-support. El orquestador lo publica como último paso (post apply-grade), atómico,
  // ya con la nota objetivo aplicada. Así se evita el race de levantar la versión nota-10 a medias.
  const answersPath = path.join(__dirname, '..', 'exams', `respuestas-${code}.submit.json`);
  if (fs.existsSync(answersPath)) { fs.unlinkSync(answersPath); console.log(`🗑️  Borrado sentinela previo de ${code}`); }

  return withBrowser(async ({ page }) => {
    await gotoTemario(page);
    await clickExpandirTodo(page);

    let examUrl = topic.examUrl;
    if (!examUrl) {
      const fresh = await scanModuleProgress(page, moduleNum);
      examUrl = (fresh.topics || []).find(t => t.examCode === code)?.examUrl;
    }
    if (!examUrl) throw new Error(`No encontré URL del examen ${code}.`);

    // 1) Abrir examen (arranca timer) + extraer preguntas — browser queda ABIERTO.
    console.log(`🎯 Abriendo examen ${code} (sesión única)`);
    await openExamLive(page, examUrl);

    // Single-session campus: if opening the exam bounced us to login or shows an
    // access-denied page, Mike is logged in elsewhere and the campus kicked the
    // bot AFTER login. The exam never opened, so NO attempt was burned — abort and
    // signal the conflict so the scheduler sends the "log out" Telegram + retries.
    const postOpenUrl = page.url();
    const postOpenBody = await page.content().catch(() => '');
    if (isLoginPage(postOpenUrl) || /Permiso de acceso denegado/i.test(postOpenBody)) {
      ensureDumpDir();
      await page.screenshot({ path: path.join(DUMP_DIR, `do-${code}-session-conflict.png`), fullPage: true }).catch(() => null);
      console.log(`🔒 Conflicto de sesión al abrir ${code} (url: ${postOpenUrl}). El examen NO abrió. Abortando sin gastar intento.`);
      return finish({ code, aborted: 'session-conflict', remaining: null });
    }

    const { target } = await pickExamFrame(page);
    const remaining0 = await readExamRemainingSeconds(page);
    // Adaptive cushion: reserve up to 10 min (35% of the timer) so a failed delivery
    // leaves Mike time to finish by hand; never below the 120s anti-zero floor.
    const SAFETY_MARGIN_S = computeSafetyMargin(remaining0);
    console.log(`⏱️  Tiempo restante al abrir: ${remaining0 != null ? `${remaining0}s (~${Math.floor(remaining0/60)}m)` : 'desconocido'} | margen reservado: ${SAFETY_MARGIN_S}s`);

    const extracted = await extractExamQuestions(target);
    ensureDumpDir();
    const examFile = path.join(DUMP_DIR, `exam-${code}.json`);
    fs.writeFileSync(examFile, JSON.stringify({ examCode: code, module: moduleNum, topic: topicNum, topicTitle: topic.title || topic.topicTitle, timestamp: new Date().toISOString(), url: page.url(), ...extracted }, null, 2), 'utf8');
    fs.writeFileSync(path.join(DUMP_DIR, `exam-${code}.html`), await page.content(), 'utf8');
    console.log(`📝 Preguntas detectadas: ${extracted.questionCount} → ${examFile}`);
    if (extracted.questionCount === 0) {
      await page.screenshot({ path: path.join(DUMP_DIR, `exam-${code}.png`), fullPage: true });
      finish({ code, aborted: 'zero-questions', remaining: remaining0 });
      throw new Error('0 preguntas extraídas. NO espero respuestas. Revisá HTML/screenshot.');
    }

    // 2) ESPERAR (browser abierto) el archivo de respuestas, acotado por el timer.
    const budgetS = (remaining0 != null ? remaining0 : 1800) - SAFETY_MARGIN_S;
    const startWait = Date.now();
    console.log(`⏳ Esperando ${answersPath} (presupuesto ~${Math.max(0, Math.floor(budgetS))}s)...`);
    let answersDoc = null;
    while (true) {
      if (fs.existsSync(answersPath)) {
        await page.waitForTimeout(1500); // settle contra escrituras a medias
        try { answersDoc = JSON.parse(fs.readFileSync(answersPath, 'utf8')); break; }
        catch (_) { /* archivo a medio escribir: reintentar */ }
      }
      const elapsedS = (Date.now() - startWait) / 1000;
      const remainingNow = await readExamRemainingSeconds(page);
      if ((remainingNow != null && remainingNow <= SAFETY_MARGIN_S) || elapsedS >= budgetS) {
        await page.screenshot({ path: path.join(DUMP_DIR, `do-${code}-timeout.png`), fullPage: true });
        console.log(`🛑 ABORT: se agotó el tiempo esperando respuestas (restante=${remainingNow}s). NO entrego.`);
        return finish({ code, aborted: 'timeout-waiting-answers', remaining: remainingNow });
      }
      await page.waitForTimeout(POLL_MS);
    }

    // 3) Aplicar
    let rawAnswers = answersDoc.answers || answersDoc.respuestas || answersDoc;
    if (!Array.isArray(rawAnswers)) throw new Error('El JSON de respuestas no tiene array.');
    const answers = normalizeAnswers(rawAnswers, extracted.questions || []);
    console.log(`📝 Aplicando ${answers.length} respuestas...`);
    const { applied, missed } = await applyAnswersToExam(target, answers);
    console.log(`   ✅ Aplicadas: ${applied}/${answers.length}`);
    for (const m of missed) console.log(`      ⚠️ Q${m.questionIndex}: ${m.reason}`);
    const checkedCount = await target.locator('input[type="radio"]:checked, input[type="checkbox"]:checked').count();
    console.log(`   🔎 Marcados en DOM: ${checkedCount}`);
    await page.screenshot({ path: path.join(DUMP_DIR, `fill-${code}-applied.png`), fullPage: true });

    // 4) Blindaje anti-entrega-en-0/incompleta
    const remNow = await readExamRemainingSeconds(page);
    if (answers.length === 0 || applied === 0 || checkedCount === 0) {
      console.log(`🛑 ABORT: 0 respuestas (answers=${answers.length}, applied=${applied}, marcados=${checkedCount}). NO entrego vacío.`);
      return finish({ code, applied, checkedCount, aborted: 'zero-answers', remaining: remNow });
    }
    if (applied < answers.length || checkedCount < answers.length) {
      console.log(`🛑 ABORT: incompleto (aplicadas ${applied}, marcadas ${checkedCount}, esperadas ${answers.length}). NO entrego.`);
      return finish({ code, applied, checkedCount, aborted: 'incomplete', remaining: remNow });
    }

    if (mode === 'dry') {
      console.log('\n👉 MODO DRY: aplicado, NO entrego. ENTER cierra (no entrega).');
      await waitEnter('ENTER para cerrar (no entrega): ');
      return finish({ code, applied, checkedCount, mode: 'dry' });
    }

    // 5) Entregar
    const sub = await submitExam(page, target, code);
    const submitted = sub.navigated && /Entregar\.aspx/i.test(sub.urlAfter);
    console.log(submitted ? '✅ Examen ENTREGADO.' : '⚠️ Entrega dudosa: revisá el screenshot.');
    return finish({ code, applied, checkedCount, submitted, urlAfter: sub.urlAfter });
  });
}

// ---------------------------------------------------------------------------
// do-pendientes — open pending non-exam resources to mark them viewed
// ---------------------------------------------------------------------------

const { extractPendingResources, isExamHref } = require('./navigator-helpers');

/**
 * Open up to maxN pending non-exam resources from the temario to mark them
 * as viewed server-side.
 *
 * Recon confirmed (obs #245): a single page.goto to FALTemarioNavRequest.aspx
 * marks the resource as COMPLETED on the server. No SCORM playback needed.
 *
 * Safety guarantee (NON-NEGOTIABLE):
 *   - Only URLs matching /FALTemarioNavRequest\.aspx/i are opened.
 *   - isExamHref() rejects any URL containing Test, Examen, Confirmar, or Entregar.
 *   - Per-resource errors are caught and logged; iteration continues.
 *
 * Result is written to dumps/pendientes-result.json so control-core.js can
 * read it after the spawn completes.
 *
 * @param {string|number} [maxNArg=25] - Maximum resources to open (CLI arg)
 */
async function cmdDoPendientes(maxNArg) {
  // Fix: `parseInt(...) || 25` turns 0 into 25 (0 is falsy).
  // Correct: treat NaN as the default, but honour explicit 0 (valid no-op).
  const _parsed = parseInt(maxNArg, 10);
  const maxN = Math.max(0, Number.isNaN(_parsed) ? 25 : _parsed);

  return withBrowser(async ({ page }) => {
    // Establish campus session (FALConvocatorias -> course -> temario).
    await gotoTemario(page);
    // The "Expandir todo" control is an <a href="FALTemario.aspx?Accion=expandirtodo">
    // that triggers a FULL navigation, so clicking it races with page.content()
    // ("page is navigating"). Navigate to the expanded URL directly instead — it is
    // deterministic and renders every resource <li> before we parse. Without this the
    // temario stays collapsed (0 FALTemarioNavRequest links) and we'd scan 0 pending.
    // The expanded temario is heavy (~3.5MB, ~1983 resources) and the campus can be
    // slow, so allow a generous navigation timeout (the 30s default is not enough).
    await page.goto(`${BASE_URL}/campus-in/FALTemario.aspx?Accion=expandirtodo`, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(2000);

    // Grab the full HTML of the temario page for pure parsing
    const html = await page.content();

    // Pure extraction: collect all pending non-exam resources in DOM order
    const allPending = extractPendingResources(html);
    const scannedPending = allPending.length;
    console.log(`\n📋 Pending resources found: ${scannedPending}`);

    // Safety filter: only FALTemarioNavRequest hrefs (belt-and-suspenders on top
    // of extractPendingResources which already filters, but isExamHref double-checks).
    const toOpen = allPending
      .filter(r => /FALTemarioNavRequest\.aspx/i.test(r.href) && !isExamHref(r.href))
      .slice(0, maxN);

    const skipped = scannedPending - toOpen.length;
    console.log(`📂 Will open: ${toOpen.length} (maxN=${maxN}, skipped=${skipped})`);

    let attempted = 0;
    const errors = [];

    for (const resource of toOpen) {
      // Resolve the (relative) href against the temario page URL, which lives under
      // /campus-in/. Prepending BASE_URL alone drops the /campus-in/ segment and the
      // request 404s (ERR_HTTP_RESPONSE_CODE_FAILURE). new URL() resolves it correctly.
      const absoluteHref = new URL(resource.href, page.url()).toString();

      // Safety double-check before opening (belt-and-suspenders)
      if (!/FALTemarioNavRequest\.aspx/i.test(absoluteHref) || isExamHref(absoluteHref)) {
        console.log(`   ⛔ SKIP (exam/unsafe): ${absoluteHref}`);
        errors.push({ href: absoluteHref, reason: 'exam-or-unsafe' });
        continue;
      }

      console.log(`   🌐 Opening M${resource.idModulo} L${resource.idLeccion}: ${resource.label}`);
      // The resource is a heavy SCORM frameset that often never settles, and a slow
      // campus can even time out 'commit'. Per recon, the FALTemarioNavRequest handler
      // registers the visit server-side on the REQUEST itself — so a load/commit timeout
      // is NOT fatal (the request was still sent). We confirm what actually registered
      // with a re-scan below, so we never over-report here.
      try {
        await page.goto(absoluteHref, { waitUntil: 'commit', timeout: 20000 });
      } catch (e) {
        console.log(`   ⏳ goto no asentó (campus lento); request enviado igual`);
      }
      attempted++;
      // Throttle: ~1500ms between requests to avoid hammering the server
      await page.waitForTimeout(1500);
    }

    // Confirm what ACTUALLY got marked completed: re-scan the expanded temario and diff.
    // A request that never reached the server won't have registered, so the honest
    // "opened" count is (attempted resources that are no longer pending).
    let opened = 0;
    if (attempted > 0) {
      await page.goto(`${BASE_URL}/campus-in/FALTemario.aspx?Accion=expandirtodo`, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
      await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
      await page.waitForTimeout(2000);
      const stillPending = new Set(extractPendingResources(await page.content()).map(r => String(r.idLeccion)));
      opened = toOpen.filter(r => !stillPending.has(String(r.idLeccion))).length;
      console.log(`   ✅ Confirmados completados (re-scan): ${opened}/${attempted}`);
    }

    const result = {
      ok: true,
      scannedPending,
      attempted,
      opened,
      skipped,
      errors,
      at: new Date().toISOString(),
    };

    ensureDumpDir();
    const resultFile = path.join(DUMP_DIR, 'pendientes-result.json');
    fs.writeFileSync(resultFile, JSON.stringify(result, null, 2), 'utf8');
    console.log(`\n💾 Result: ${resultFile}`);
    console.log(`   scannedPending=${scannedPending} opened=${opened} skipped=${skipped} errors=${errors.length}`);

    return result;
  });
}

const COMMANDS = {
  login: cmdLogin,
  'extract-modules': cmdExtractModules,
  'scan-progress': cmdScanProgress,
  'explore-pending': cmdExplorePending,
  'download-topic': cmdDownloadTopic,
  'take-exam': cmdTakeExam,
  'assist-exam': cmdAssistExam,
  'fill-exam': cmdFillExam,
  'do-exam': cmdDoExam,
  'list-pending': cmdListPending,
  'dump-page': cmdDumpPage,
  'dump-home': cmdDumpHome,
  'open-module': cmdOpenModule,
  'apply-grade': cmdApplyGrade,
  'do-pendientes': cmdDoPendientes,
};

function cmdApplyGrade(modArg, topArg, gradeArg) {
  // Delegar al script externo para mantener el navigator como orquestador.
  const { spawnSync } = require('child_process');
  const script = path.join(__dirname, 'apply-grade.js');
  const res = spawnSync(process.execPath, [script, modArg, topArg, gradeArg], { stdio: 'inherit' });
  if (res.status !== 0) process.exit(res.status || 1);
}

async function runCli(argv) {
  const [cmd, ...rest] = argv;
  if (!cmd || !COMMANDS[cmd]) {
    console.log('Comandos: ' + Object.keys(COMMANDS).join(', '));
    process.exit(cmd ? 1 : 0);
  }
  const result = await COMMANDS[cmd](...rest);
  console.log('✅ Resultado:');
  console.dir(result, { depth: null });
}

module.exports = {
  runCli,
  cmdLogin,
  cmdExtractModules,
  cmdDumpPage,
  cmdOpenModule,
};

if (require.main === module) {
  runCli(process.argv.slice(2)).catch(err => {
    console.error('❌', err.message);
    process.exit(1);
  });
}
