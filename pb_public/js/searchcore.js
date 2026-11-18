/* ═══════════════ searchcore.js — la búsqueda léxica, sin estado ni DOM ═══════════════
   Lo que antes hacía el buscador del servidor (FTS5 de palabras y de
   trigramas fundidos con RRF), en funciones puras. El MISMO archivo lo usan
   la web (search.js), el MCP (mcp/server.js) y los tests, como md.js; la
   app de Android lo calca en `core/Busqueda.kt`.
     · palabras: todas deben aparecer en el título o el cuerpo, sin tildes;
       título ×3 y principio de palabra ×2;
     · trigramas: tolerancia a errores. Por palabra, la fracción de sus
       trigramas que tiene la nota, si llega a la mitad ("reunon" ~ "reunion");
     · RRF (k=60) con los pesos del buscador: palabras 1, trigramas 0,8,
       significado 1 (esa lista la pone quien tenga vectores).
   Las notas son objetos con { id, title, plain, updated }. */
'use strict';
(function (root) {
  const K = { RRF_K: 60, W: { word: 1.0, tri: 0.8, vec: 1.0 }, CAND: 60, CHUNK: 700, OVERLAP: 120, MAX_CHUNKS: 30 };
  const fold = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const WORD = /[\p{L}\p{N}]+/gu, ISW = /[\p{L}\p{N}]/u;
  const tokens = q => fold(q).match(WORD) || [];
  const trigrams = t => { const out = []; for (let i = 0; i + 3 <= t.length; i++) out.push(t.slice(i, i + 3)); return out; };
  /* FNV-1a: ¿cambió el texto desde el último vector? */
  function textHash(s) { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } return (h >>> 0).toString(36); }

  /* Texto plegado de cada nota, cacheado mientras no cambie. */
  const cache = new Map();
  function folded(n) {
    const k = (n.updated || '') + '|' + (n.title || '').length + '|' + (n.plain || '').length;
    let f = cache.get(n.id);
    if (!f || f.k !== k) { f = { k, t: fold(n.title), p: fold(n.plain), grams: null }; cache.set(n.id, f); }
    return f;
  }
  function gramsOf(n) {
    const f = folded(n);
    if (!f.grams) { f.grams = new Set(); for (const w of (f.t + ' ' + f.p).match(WORD) || []) for (const g of trigrams(w)) f.grams.add(g); }
    return f.grams;
  }

  function wordRank(arr, toks) {
    if (!toks.length) return [];
    const scored = [];
    for (const n of arr) {
      const { t, p } = folded(n);
      let score = 0, ok = true;
      for (const w of toks) {
        const it = t.indexOf(w), ip = p.indexOf(w);
        if (it < 0 && ip < 0) { ok = false; break; }
        if (it >= 0) score += (it === 0 || !ISW.test(t[it - 1])) ? 6 : 3;
        if (ip >= 0) score += (ip === 0 || !ISW.test(p[ip - 1])) ? 2 : 1;
      }
      if (ok) scored.push({ n, score });
    }
    return scored.sort((a, b) => b.score - a.score || String(b.n.updated || '').localeCompare(String(a.n.updated || ''))).map(x => x.n);
  }
  function triRank(arr, toks) {
    const terms = toks.filter(t => t.length >= 3).map(trigrams);
    if (!terms.length) return [];
    const scored = [];
    for (const n of arr) {
      const g = gramsOf(n);
      let s = 0;
      for (const grams of terms) { const r = grams.filter(x => g.has(x)).length / grams.length; if (r >= 0.5) s += r; }
      if (s > 0) scored.push({ n, s });
    }
    return scored.sort((a, b) => b.s - a.s).slice(0, K.CAND).map(x => x.n);
  }
  /* [[vista, [ids…]], …] → [[id, puntaje], …] de mayor a menor. */
  function rrf(lists) {
    const score = new Map();
    for (const [view, ids] of lists) ids.slice(0, K.CAND).forEach((id, r) => score.set(id, (score.get(id) || 0) + K.W[view] / (K.RRF_K + r + 1)));
    return [...score.entries()].sort((a, b) => b[1] - a[1]);
  }
  /* Las dos listas léxicas fundidas (lo que hace el MCP; la web suma la
     semántica). Devuelve las notas en orden. */
  function lexical(arr, q) {
    const toks = tokens(q);
    if (!toks.length) return [];
    const byId = new Map(arr.map(n => [n.id, n]));
    return rrf([['word', wordRank(arr, toks).map(n => n.id)], ['tri', triRank(arr, toks).map(n => n.id)]]).map(([id]) => byId.get(id));
  }

  /* Fragmento de ~160 caracteres desde la primera palabra encontrada. */
  function fragment(n, toks) {
    let body = String(n.plain || '').replace(/\s+/g, ' ').trim();
    if (n.title && body.startsWith(n.title)) body = body.slice(n.title.length).trim();
    const f = fold(body);
    let at = -1;
    for (const w of toks) { const i = f.indexOf(w); if (i >= 0 && (at < 0 || i < at)) at = i; }
    if (at < 0) return body.length > 160 ? body.slice(0, 160).replace(/\s+\S*$/, '') + '…' : body;
    /* fold() quita marcas combinantes: el índice plegado casi siempre cae
       en el mismo sitio del original; si no, cae un poco antes. */
    const start = Math.max(0, at - 50);
    let s = body.slice(start, start + 160);
    if (start) s = s.replace(/^\S*\s/, '');
    return (start ? '…' : '') + s.trim() + (start + 160 < body.length ? '…' : '');
  }

  /* Trozos para los vectores: ~700 caracteres con 120 de solape, cortando
     en párrafo o espacio, con el título delante (el vector sabe de qué nota es).
     Como mucho MAX_CHUNKS (~20 000 caracteres): una transcripción de 200
     trozos costaría minutos en un teléfono, y su resto se encuentra igual
     por palabras. */
  function chunks(title, plain) {
    const text = String(plain || '').trim(), head = String(title || '').trim();
    if (!text) return head ? [head] : [];
    const out = [];
    let start = 0;
    while (start < text.length && out.length < K.MAX_CHUNKS) {
      let end = Math.min(text.length, start + K.CHUNK);
      if (end < text.length) {
        let cut = text.lastIndexOf('\n', end);
        if (cut < start + K.CHUNK / 2) cut = text.lastIndexOf(' ', end);
        if (cut >= start + K.CHUNK / 2) end = cut;
      }
      const piece = text.slice(start, end).trim();
      if (piece) out.push(head && !piece.startsWith(head) ? head + '\n\n' + piece : piece);
      if (end >= text.length) break;
      start = Math.max(end - K.OVERLAP, start + 1);
    }
    return out;
  }

  const api = { K, fold, tokens, trigrams, textHash, wordRank, triRank, rrf, lexical, fragment, chunks };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SC = api;
})(typeof self !== 'undefined' ? self : this);
