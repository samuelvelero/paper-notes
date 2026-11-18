/* ═══════════════ search.js — la búsqueda, entera en el dispositivo ═══════════════
   Lo que antes hacía el buscador del servidor (buscador/, retirado), aquí:
   tres listas fundidas con RRF (k=60), con los mismos pesos y trozos.
     · palabras: cada palabra debe aparecer (como prefijo de palabra pesa
       más) en el título o el cuerpo, sin tildes;
     · trigramas: tolerancia a errores. Una palabra cuenta si la nota tiene
       al menos la mitad de sus trigramas ("reunon" ~ "reunion");
     · significado: multilingual-e5-small en un worker (embed-worker.js),
       un vector por trozo de ~700 caracteres, guardados en IndexedDB
       (`vecs`) con un hash del texto para no recalcular lo que no cambió.
   Mientras se escribe va solo lo léxico (instantáneo); si no hay nada,
   entran los trigramas. Intro funde las tres. Sin modelo (desactivado,
   bajándose o sin red la primera vez) Intro funde las dos léxicas. */
'use strict';

/* Lo léxico (palabras, trigramas, RRF, fragmentos, trozos) vive en
   searchcore.js, compartido con el MCP. Aquí: el estado y la semántica. */
const SRCH = { Z: 2.2 };   // calibrado con ~150 notas reales: lo pertinente da z 2,2–3,7; lo ajeno, ≤ 1,9
const sTokens = SC.tokens;

/* Lo que se busca mientras se escribe (listNotes): palabras, y si no hay
   nada, trigramas (errores de escritura). */
function localSearch(arr, q) {
  const toks = sTokens(q);
  if (!toks.length) return arr.slice().sort(noteCmp);
  const exact = SC.wordRank(arr, toks);
  return exact.length ? exact : SC.triRank(arr, toks);
}

/* ─── la semántica ─── */
const Sem = {
  status: 'off',            // off | cargando | indexando | lista | error
  what: '', got: 0, total: 0, done: 0, todo: 0, err: '',
  vecs: new Map(),          // id → { h, v: Float32Array (trozos × 384) }
  worker: null, _seq: 0, _wait: new Map(), _timer: null, _running: false,
  enabled: () => LS.get('semantic', true),
  ready() { return this.status === 'lista' || this.status === 'indexando'; },
  async start() {
    if (!this.enabled() || this.worker || typeof Worker === 'undefined') return;
    this.status = 'cargando'; this.err = ''; this._paint();
    for (const r of await idbGetAll('vecs')) this.vecs.set(r.id, r);
    this.worker = new Worker(`/js/embed-worker.js?v=${APP_V}`);
    this.worker.onmessage = e => this._msg(e.data);
    this.worker.onerror = e => { this._fail(e.message || 'el worker falló'); };
    this.worker.postMessage({ t: 'init', base: PBC.base, v: APP_V });
  },
  stop() {
    if (this.worker) this.worker.terminate();
    this.worker = null; this.status = 'off'; this._wait.forEach(w => w.reject(new Error('apagada'))); this._wait.clear(); this._paint();
  },
  _fail(msg) { this.status = 'error'; this.err = msg; if (this.worker) this.worker.terminate(); this.worker = null; this._paint(); },
  _msg(m) {
    if (m.t === 'progress') { this.what = m.what; this.got = m.got; this.total = m.total; this._paint(); }
    else if (m.t === 'ready') { this.status = 'indexando'; this.schedule(0); }
    else if (m.t === 'error') this._fail(m.msg);
    else if (m.t === 'vecs') { const w = this._wait.get(m.id); this._wait.delete(m.id); if (w) m.error ? w.reject(new Error(m.error)) : w.resolve(m.vecs); }
  },
  embed(texts) {
    return new Promise((resolve, reject) => {
      if (!this.worker) return reject(new Error('sin modelo'));
      const id = ++this._seq; this._wait.set(id, { resolve, reject });
      this.worker.postMessage({ t: 'embed', id, texts });
    });
  },
  chunks: n => SC.chunks(n.title, n.plain),
  hashOf: n => SC.textHash((n.title || '') + '\n' + (n.plain || '')),
  schedule(ms) { clearTimeout(this._timer); this._timer = setTimeout(() => this.index(), ms == null ? 3000 : ms); },
  async index() {
    if (this._running || !this.worker || this.status === 'cargando') return;
    this._running = true;
    try {
      const ids = new Set(notes.map(n => n.id));
      for (const id of [...this.vecs.keys()]) if (!ids.has(id)) { this.vecs.delete(id); idbDelete('vecs', id); }
      const todo = notes.filter(n => { const r = this.vecs.get(n.id); return !r || r.h !== this.hashOf(n); });
      this.todo = todo.length; this.done = 0;
      if (todo.length) { this.status = 'indexando'; this._paint(); }
      for (const n of todo) {
        if (!this.worker) return;
        const h = this.hashOf(n), parts = this.chunks(n);
        const v = parts.length ? await this.embed(parts.map(p => 'passage: ' + p)) : new Float32Array(0);
        const rec = { id: n.id, h, v };
        this.vecs.set(n.id, rec); idbPut('vecs', rec);
        this.done++;
        if (this.done % 5 === 0) this._paint();
      }
      this.status = 'lista'; this._paint();
    } catch (e) { if (this.worker) { this.status = 'lista'; console.warn('índice semántico', e); } }
    finally { this._running = false; }
  },
  /* Notas por cercanía (el mejor trozo de cada una), de más a menos. */
  async rank(q, arr) {
    const qv = await this.embed(['query: ' + q]);
    const out = [];
    for (const n of arr) {
      const r = this.vecs.get(n.id); if (!r || !r.v.length) continue;
      let best = -1;
      for (let o = 0; o < r.v.length; o += 384) { let d = 0; for (let k = 0; k < 384; k++) d += r.v[o + k] * qv[k]; if (d > best) best = d; }
      out.push({ n, d: best });
    }
    out.sort((a, b) => b.d - a.d);
    /* e5 aprieta los cosenos: lo que no tiene nada que ver saca 0,80–0,84 y
       lo pertinente 0,82–0,88, según la pregunta. No hay cifra fija que
       sirva; vale lo que se DESPEGA del resto para ESTA pregunta (z ≥ Z). */
    if (out.length < 8) return out.slice(0, 2).map(x => x.n);
    const mean = out.reduce((s, x) => s + x.d, 0) / out.length;
    const sd = Math.sqrt(out.reduce((s, x) => s + (x.d - mean) ** 2, 0) / out.length) || 1;
    return out.filter(x => (x.d - mean) / sd >= SRCH.Z).slice(0, 20).map(x => x.n);
  },
  _pt: null,
  _paint() { clearTimeout(this._pt); this._pt = setTimeout(() => { if (typeof schedulePaint === 'function' && (st.view === 'settings' || (st.view === 'list' && st.q))) schedulePaint(); }, 200); },
  label() {
    const mb = x => (x / 1048576).toFixed(0);
    if (!this.enabled()) return 'Apagada';
    if (this.status === 'cargando') return this.total ? `Bajando ${this.what}: ${mb(this.got)} de ${mb(this.total)} MB` : this.what === 'preparando' ? 'Preparando el modelo…' : 'Cargando el modelo…';
    if (this.status === 'indexando') return this.todo ? `Leyendo notas: ${this.done} de ${this.todo}` : 'Lista';
    if (this.status === 'lista') return 'Lista';
    if (this.status === 'error') return 'No disponible: ' + this.err;
    return 'Apagada';
  },
};

/* Intro: las tres listas fundidas, dentro del ámbito (carpeta, etiqueta). */
async function deepSearch(q, arr) {
  const t0 = performance.now();
  const toks = sTokens(q);
  if (!toks.length) return { results: [], took_ms: 0 };
  const lists = [['word', SC.wordRank(arr, toks).map(n => n.id)], ['tri', SC.triRank(arr, toks).map(n => n.id)]];
  let semantic = false;
  if (Sem.ready() && sNorm(q).trim().length >= 3) {
    try { lists.push(['vec', (await Sem.rank(q.trim(), arr)).map(n => n.id)]); semantic = true; } catch (e) { console.warn('semántica', e); }
  }
  const results = SC.rrf(lists).slice(0, 30).map(([id, score]) => { const n = noteById(id); return { id, score, fragment: n ? SC.fragment(n, toks) : '' }; });
  return { results, took_ms: Math.round(performance.now() - t0), semantic };
}
