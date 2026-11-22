'use strict';
/* ═══════════════ Banco de pruebas de la web (pb_public/js) ═══════════════

   Los .js de la web no son módulos: son scripts clásicos que comparten el
   ámbito global, en el orden de index.html. Aquí se cargan IGUAL —uno detrás
   de otro, en el mismo contexto de `node:vm`— con el navegador reducido a lo
   mínimo: un DOM de decorado (todo nodo existe y acepta lo que le hagan), un
   IndexedDB en memoria que contesta en microtasks como el de verdad, y
   localStorage/fetch de mentira. Así los tests prueban el código real sin
   tocar ni una línea de la app y sin dependencias (`node --test`).
   La idea es de tareas (Things3_Files/project/tests/harness.js).

   Lo que se deja fuera a propósito:
   · prosemirror.js, mdpm.js y editor.js: el editor necesita un DOM de
     verdad. Se sustituye por un editor de mentira (`app.editor`) con la
     misma API que usa actions.js (ED.view, editorMarkdown, editorCmd…).
     Su viaje Markdown ↔ documento ya lo prueba mdpm.test.js.
   · boot.js: arranca la app (login, SW, red). Lo poco que define y otros
     usan (APP_V, showLogin, onSessionLost) va de mentira.

   El detalle que hay que saber para tocar esto: `let`/`const` del nivel
   superior de un script de vm NO son propiedades del contexto (viven en su
   ámbito léxico). Por eso se leen evaluando DENTRO (`app.run('notes')`), y
   los arrays con getter: la app los reasigna. Las `function` sí son
   propiedades del global, y se pueden pisar desde fuera (`app.ctx.paint`). */

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const JS = path.join(__dirname, '..', 'pb_public', 'js');
const FILES = ['report.js', 'md.js', 'icons.js', 'state.js', 'searchcore.js', 'search.js', 'idb.js', 'toast.js', 'sync.js', 'render.js', 'actions.js'];

/* ─── DOM de decorado ─── */
function fakeEl(id) {
  const cls = new Set();
  return {
    id, value: '', innerHTML: '', textContent: '', dataset: {}, style: {}, children: [], hidden: false,
    classList: { add: (...c) => c.forEach(x => cls.add(x)), remove: (...c) => c.forEach(x => cls.delete(x)), contains: c => cls.has(c), toggle: (c, on) => { (on ?? !cls.has(c)) ? cls.add(c) : cls.delete(c); } },
    addEventListener() {}, removeEventListener() {}, appendChild() {}, remove() {}, focus() {}, blur() {}, select() {}, click() {},
    setAttribute() {}, getAttribute: () => null, querySelector: () => null, querySelectorAll: () => [], closest: () => null,
    getBoundingClientRect: () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }),
  };
}

/* ─── IndexedDB en memoria ───
   Lo justo para idb.js: open/upgrade, transaction().objectStore() con
   get/put/delete/getAll/clear. Cada petición contesta en un microtask (como
   el de verdad) y guarda COPIAS (structuredClone), así un test que muta un
   objeto después de guardarlo no ve el cambio en la base. */
function fakeIndexedDB() {
  const stores = new Map();
  /* Las transacciones van UNA detrás de otra, y las peticiones que una
     transacción hace dentro de sus propios onsuccess siguen siendo suyas: eso
     es lo que garantiza el IndexedDB de verdad para las de escritura sobre el
     mismo store, y de ello depende idbPutSync (lee la operación pendiente y
     la funde en el mismo paso). Sin esto, dos guardados seguidos se pisan. */
  const txs = [];
  let pumping = false;
  const pump = () => {
    while (txs.length) {
      const tx = txs[0];
      if (!tx.reqs.length) { txs.shift(); continue; }
      const { fn, r } = tx.reqs.shift();
      try { r.result = fn(); r.onsuccess && r.onsuccess({ target: r }); }
      catch (e) { r.error = e; r.onerror && r.onerror({ target: r }); }
    }
    pumping = false;
  };
  const schedule = () => { if (!pumping) { pumping = true; queueMicrotask(pump); } };
  const store = (name, tx) => {
    const req = fn => { const r = {}; tx.reqs.push({ fn, r }); schedule(); return r; };
    if (!stores.has(name)) stores.set(name, new Map());
    const m = stores.get(name);
    return {
      get: id => req(() => m.has(id) ? structuredClone(m.get(id)) : undefined),
      put: obj => req(() => { m.set(obj.id, structuredClone(obj)); return obj.id; }),
      delete: id => req(() => { m.delete(id); }),
      getAll: () => req(() => [...m.values()].map(v => structuredClone(v))),
      clear: () => req(() => m.clear()),
    };
  };
  const db = {
    objectStoreNames: { contains: n => stores.has(n) },
    createObjectStore: n => { stores.set(n, new Map()); },
    transaction: () => { const tx = { reqs: [] }; txs.push(tx); return { objectStore: n => store(n, tx) }; },
  };
  return {
    stores,
    api: {
      open() {
        const r = {};
        queueMicrotask(() => { r.result = db; r.onupgradeneeded && r.onupgradeneeded({ target: r }); r.onsuccess && r.onsuccess({ target: r }); });
        return r;
      },
    },
  };
}

function loadApp(opts) {
  opts = opts || {};
  const els = new Map();
  const document = {
    hidden: false,
    getElementById: id => { if (!els.has(id)) els.set(id, fakeEl(id)); return els.get(id); },
    querySelector: () => fakeEl(''), querySelectorAll: () => [],
    createElement: t => fakeEl(t), addEventListener() {}, removeEventListener() {},
    documentElement: fakeEl('html'), body: fakeEl('body'), activeElement: null,
  };
  const ls = new Map();
  const localStorage = { getItem: k => ls.has(k) ? ls.get(k) : null, setItem: (k, v) => ls.set(k, String(v)), removeItem: k => ls.delete(k), clear: () => ls.clear() };
  const idb = fakeIndexedDB();
  const fetches = [];
  /* Responde lo que diga `app.server` (función (method, path, body) → {status, json}); por defecto, sin red. */
  const fetch = async (url, init) => {
    init = init || {};
    const body = init.body ? JSON.parse(init.body) : undefined;
    fetches.push({ url, method: init.method || 'GET', body });
    if (!api.server) throw new TypeError('Failed to fetch');
    const r = await api.server(init.method || 'GET', url, body) || { status: 200, json: {} };
    return { ok: r.status < 400, status: r.status || 200, headers: { get: h => (r.headers || {})[h] || null }, json: async () => r.json || {} };
  };
  const timers = [];
  const ctx = {
    console: opts.console || { log() {}, warn() {}, error() {}, info() {} },
    document, localStorage, indexedDB: idb.api, fetch, structuredClone,
    navigator: { onLine: false, userAgent: 'harness', platform: 'Linux', storage: null, serviceWorker: null, clipboard: null },
    location: { pathname: '/', search: '', hash: '', hostname: '127.0.0.1', origin: 'http://127.0.0.1', href: '/', reload() {} },
    history: { pushState() {}, replaceState() {}, state: null },
    matchMedia: q => ({ matches: false, media: q, addEventListener() {} }),
    innerWidth: 1280, innerHeight: 800, devicePixelRatio: 1,
    /* Los timers no corren solos: los dispara el test (app.timers()). Así un
       autoguardado de 800 ms no hace esperar 800 ms. */
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: id => { if (timers[id - 1]) timers[id - 1].fn = null; },
    setInterval: () => 0, clearInterval() {},
    queueMicrotask, Promise, URL, URLSearchParams, AbortController, Blob: class {}, FormData: class {}, Worker: class { postMessage() {} terminate() {} },
    TextEncoder, TextDecoder, crypto: globalThis.crypto,
    APP_V: '0', swUpdateReady: false,
    showLogin() {}, hideLogin() {}, onSessionLost() {}, loadAll: async () => {},
  };
  ctx.window = ctx; ctx.self = ctx; ctx.globalThis = ctx;
  ctx.addEventListener = () => {}; ctx.removeEventListener = () => {};
  vm.createContext(ctx);
  for (const f of FILES) vm.runInContext(fs.readFileSync(path.join(JS, f), 'utf8'), ctx, { filename: f });

  /* El editor de mentira: guarda un Markdown y avisa como el real. */
  const editor = { md: '', cbs: null };
  vm.runInContext('ED = { view: null }', ctx);
  ctx.editorOpen = (host, md, cbs) => { editor.md = md; editor.cbs = cbs; vm.runInContext('ED.view = {}', ctx); };
  ctx.editorDestroy = () => vm.runInContext('ED.view = null', ctx);
  ctx.editorMarkdown = () => editor.md;
  ctx.editorSet = md => { editor.md = md; };
  ctx.editorCmd = ctx.editorFocus = ctx.editorBlur = () => {};
  ctx.editorHasFocus = () => false;
  ctx.editorState = () => ({});
  editor.type = md => { editor.md = md; editor.cbs && editor.cbs.onChange(); };
  ctx.paint = () => { api.paints++; };
  ctx.paintToolbar = () => {};
  ctx.morph = () => {};
  ctx.toast = (msg, o) => { api.toasts.push(msg); api.lastToast = { msg, ...(o || {}) }; };

  const run = code => vm.runInContext(code, ctx);
  const api = {
    ctx, run, editor, idb, fetches, server: null, paints: 0, toasts: [], lastToast: null,
    get notes() { return run('notes'); },
    get folders() { return run('folders'); },
    get st() { return run('st'); },
    /* Dispara los timers pendientes (debounces de guardado y de la cola). */
    timers() { let n = 0; while (timers.some(t => t.fn)) { const t = timers.find(x => x.fn); const fn = t.fn; t.fn = null; fn(); if (++n > 200) throw new Error('timers en bucle'); } },
    /* Deja que IndexedDB y las promesas se asienten. */
    settle: () => new Promise(r => setImmediate(() => setImmediate(r))),
    async queue() { await api.settle(); return [...(idb.stores.get('sync_queue') || new Map()).values()].sort((a, b) => a.ts - b.ts); },
    async stored(store, id) { await api.settle(); const m = idb.stores.get(store); return m ? m.get(id) : undefined; },
    reset() {
      run('notes = []; folders = []; attachments = []; st.view = "list"; st.folder = null; st.noteId = null; st.modal = null;');
      idb.stores.forEach(m => m.clear());
      timers.length = 0; fetches.length = 0; api.toasts.length = 0; api.paints = 0; api.server = null;
      ctx.navigator.onLine = false; ls.clear();
      editor.md = ''; editor.cbs = null; vm.runInContext('ED.view = null', ctx);
    },
    /* Una nota ya guardada en el servidor (version 1), en memoria y en IDB. */
    note(body, extra) {
      const n = run(`deriveNote(Object.assign({ id: genId(), folder: '', body: ${JSON.stringify(body)}, pinned: false, trashed_at: '', version: 1, created: '2026-11-01T10:00:00Z', updated: '2026-11-01T10:00:00Z', client_updated: '', device: 'web', share: '' }, ${JSON.stringify(extra || {})}))`);
      run('notes').push(n);
      return n;
    },
    folder(name) { const f = run(`({ id: genId(), name: ${JSON.stringify(name)}, parent: '', order: '1', icon: '' })`); run('folders').push(f); return f; },
    /* Monta la nota abierta en el editor de mentira, como hace render.js. */
    mount(id) { run(`mountEditor({}, noteById(${JSON.stringify(id)}))`); },
  };
  return api;
}

module.exports = { loadApp };
