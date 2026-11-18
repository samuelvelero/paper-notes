/* ═══════════════ tokenizer.js — el tokenizador de multilingual-e5-small ═══════════════
   XLM-RoBERTa (SentencePiece Unigram) leído del `tokenizer.json` de Hugging
   Face, sin librerías. Es una copia fiel de lo que hace `tokenizers` (Rust):
     1. normalizador Precompiled: el `precompiled_charsmap` es un trie de
        doble arreglo (Darts) con el reemplazo nmt_nfkc de cada carácter o
        grafema; luego " {2,}" → " ".
     2. Metaspace: espacios → "▁", "▁" al principio, y se parte antes de
        cada "▁".
     3. Unigram: Viterbi sobre el vocabulario; lo desconocido vale
        min_score − 10 y los <unk> seguidos se funden en uno.
     4. <s> … </s>.
   Por qué a mano: la app de Android hace EXACTAMENTE lo mismo en Kotlin
   (`core/Tokenizer.kt`) y los dos se prueban contra los mismos casos de oro
   sacados de la librería oficial (tests/tokenizer.test.js). transformers.js
   habría sido medio mega más y otra cosa distinta en el teléfono.
   Corre en el worker de embed.js y en Node (los tests). */
'use strict';
(function (root) {
  function b64bytes(s) {
    if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(s, 'base64'));
    const bin = atob(s), out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  /* ─── Precompiled (spm_precompiled) ─── */
  function Precompiled(b64) {
    const bytes = b64bytes(b64);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const trieSize = dv.getUint32(0, true);
    const n = trieSize / 4;
    this.arr = new Uint32Array(n);
    for (let i = 0; i < n; i++) this.arr[i] = dv.getUint32(4 + i * 4, true);
    this.norm = bytes.subarray(4 + trieSize);
  }
  const enc = new TextEncoder(), dec = new TextDecoder();
  /* Darts: todos los prefijos de `key` que son claves; vale el PRIMERO
     (el más corto), igual que la librería. */
  Precompiled.prototype.firstPrefix = function (key) {
    const a = this.arr;
    let pos = 0, u = a[0];
    pos ^= (u >>> 10) << ((u & 512) >>> 6);
    for (let i = 0; i < key.length; i++) {
      const c = key[i];
      if (c === 0) break;
      pos ^= c;
      u = a[pos];
      if ((u & 0x800000ff) >>> 0 !== c) return -1;
      pos ^= (u >>> 10) << ((u & 512) >>> 6);
      if ((u >>> 8) & 1) return a[pos] & 0x7fffffff;
    }
    return -1;
  };
  Precompiled.prototype.transform = function (chunk) {
    const idx = this.firstPrefix(enc.encode(chunk));
    if (idx < 0) return null;
    let end = idx;
    while (end < this.norm.length && this.norm[end] !== 0) end++;
    return dec.decode(this.norm.subarray(idx, end));
  };
  const seg = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
  Precompiled.prototype.normalize = function (s) {
    let out = '';
    const graphemes = seg ? Array.from(seg.segment(s), x => x.segment) : Array.from(s);
    for (const g of graphemes) {
      /* como la librería: el grafema entero si mide menos de 6 bytes y tiene
         reemplazo; si no, carácter por carácter */
      if (enc.encode(g).length < 6) { const t = this.transform(g); if (t !== null) { out += t; continue; } }
      for (const ch of g) { const t = this.transform(ch); out += t === null ? ch : t; }
    }
    return out;
  };

  /* ─── el tokenizador ─── */
  function Tokenizer(json) {
    const t = typeof json === 'string' ? JSON.parse(json) : json;
    const pc = t.normalizer.normalizers.find(x => x.type === 'Precompiled');
    this.pre = new Precompiled(pc.precompiled_charsmap);
    const vocab = t.model.vocab;
    this.map = new Map();
    let min = Infinity, maxLen = 0;
    for (let i = 0; i < vocab.length; i++) {
      const [p, s] = vocab[i];
      if (t.added_tokens.some(a => a.id === i)) continue;   // <s>, <pad>… no salen del texto
      this.map.set(p, i);
      if (s < min) min = s;
      const L = Array.from(p).length; if (L > maxLen) maxLen = L;
    }
    this.scores = Float64Array.from(vocab, v => v[1]);
    this.unkId = t.model.unk_id;
    this.unkScore = min - 10;
    this.maxLen = maxLen;
    this.bos = 0; this.eos = 2;
  }
  Tokenizer.prototype.normalize = function (s) {
    return this.pre.normalize(s).replace(/ {2,}/g, ' ');
  };
  /* Metaspace: " " → "▁", prefijo, y cada trozo empieza en un "▁". */
  Tokenizer.prototype.pretokenize = function (s) {
    if (!s) return [];
    let m = s.replace(/ /g, '▁');
    if (!m.startsWith('▁')) m = '▁' + m;
    const out = [];
    let cur = '';
    for (const ch of m) {
      if (ch === '▁' && cur) { out.push(cur); cur = ''; }
      cur += ch;
    }
    if (cur) out.push(cur);
    return out;
  };
  Tokenizer.prototype.viterbi = function (word) {
    const chars = Array.from(word), n = chars.length;
    const score = new Float64Array(n + 1).fill(-Infinity), from = new Int32Array(n + 1).fill(-1), tok = new Int32Array(n + 1).fill(-1);
    score[0] = 0;
    for (let i = 0; i < n; i++) {
      if (from[i] < 0 && i > 0) continue;
      const base = score[i];
      let single = false, piece = '';
      for (let L = 1; L <= this.maxLen && i + L <= n; L++) {
        piece += chars[i + L - 1];
        const id = this.map.get(piece);
        if (id === undefined) continue;
        const c = base + this.scores[id], j = i + L;
        if (from[j] < 0 || c > score[j]) { score[j] = c; from[j] = i; tok[j] = id; }
        if (L === 1) single = true;
      }
      if (!single) {
        const c = base + this.unkScore, j = i + 1;
        if (from[j] < 0 || c > score[j]) { score[j] = c; from[j] = i; tok[j] = this.unkId; }
      }
    }
    const ids = [];
    for (let j = n; j > 0; j = from[j]) ids.push(tok[j]);
    ids.reverse();
    /* fuse_unk */
    return ids.filter((id, k) => !(id === this.unkId && k > 0 && ids[k - 1] === this.unkId));
  };
  /* Ids con <s> y </s>; `max` recorta el texto (no los especiales). */
  Tokenizer.prototype.encode = function (text, max) {
    const ids = [];
    for (const w of this.pretokenize(this.normalize(String(text)))) for (const id of this.viterbi(w)) ids.push(id);
    const body = max ? ids.slice(0, max - 2) : ids;
    return [this.bos, ...body, this.eos];
  };

  const api = { Tokenizer };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.E5Tok = api;
})(typeof self !== 'undefined' ? self : this);
