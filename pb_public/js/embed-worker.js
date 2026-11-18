/* ═══════════════ embed-worker.js — los vectores, fuera del hilo de la interfaz ═══════════════
   multilingual-e5-small cuantizado (ONNX) con ONNX Runtime Web (wasm, un
   hilo: sin cross-origin isolation no hay SharedArrayBuffer) y el
   tokenizador propio (tokenizer.js). Lo que baja una vez se guarda en la
   Cache Storage `notas-modelo` con una clave fija, venga de donde venga:
     · el modelo y su tokenizer.json: primero de NUESTRO servidor
       (/models/multilingual-e5-small/, fuera de git: pesa 118 MB, más de
       lo que GitHub acepta), y si no responde, de Hugging Face;
     · el runtime (.mjs + .wasm): del propio repo (js/ort/).
   Mensajes: {t:'init', base, v} → progress… / ready / error
             {t:'embed', id, texts} → {t:'vecs', id, vecs} (n×384, Float32Array) */
'use strict';
const ORT_V = '1.31.1';
const MODEL = 'multilingual-e5-small';
const HF = 'https://huggingface.co/Xenova/multilingual-e5-small/resolve/main/';
const FILES = { tok: 'tokenizer.json', onnx: 'onnx/model_quantized.onnx' };
const DIM = 384, MAX_TOKENS = 512;
let tok = null, sess = null, base = '';

const post = (m, tr) => self.postMessage(m, tr || []);
const cacheKey = name => `${self.location.origin}/__modelo/${name}`;

/* Lee con progreso; `null` si la fuente no está o responde mal. */
async function download(url, what) {
  let r;
  try { r = await fetch(url, { cache: 'no-store' }); } catch (_) { return null; }
  if (!r.ok || !r.body) return null;
  const total = +r.headers.get('Content-Length') || 0;
  const reader = r.body.getReader(), parts = [];
  let got = 0, last = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); got += value.length;
    if (Date.now() - last > 250) { last = Date.now(); post({ t: 'progress', what, got, total }); }
  }
  const buf = new Uint8Array(got);
  let o = 0; for (const p of parts) { buf.set(p, o); o += p.length; }
  return buf;
}
/* Un servidor sin el archivo puede contestar 200 con su index.html (el de
   PocketBase lo hace con cualquier ruta que no conoce): se mira qué llegó. */
const LOOKS = {
  json: b => b.length > 1000 && b[0] === 0x7b,                                   // {
  onnx: b => b.length > 1e6 && b[0] !== 0x3c,                                    // no "<"
  wasm: b => b.length > 1e5 && b[0] === 0 && b[1] === 0x61 && b[2] === 0x73 && b[3] === 0x6d,   // \0asm
  mjs: b => b.length > 1000 && b[0] !== 0x3c,
};
async function fetchCached(name, sources, what, kind) {
  const ok = LOOKS[kind];
  const c = await caches.open('notas-modelo');
  const hit = await c.match(cacheKey(name));
  if (hit) { const b = new Uint8Array(await hit.arrayBuffer()); if (ok(b)) return b; await c.delete(cacheKey(name)); }
  for (const src of sources) {
    const buf = await download(src, what);
    if (buf && ok(buf)) {
      try { await c.put(cacheKey(name), new Response(buf)); } catch (_) { /* sin cuota: se usa igual, se bajará otra vez */ }
      return buf;
    }
  }
  throw new Error(`no pude bajar ${what} (ni de tu servidor ni de la red)`);
}

async function init(msg) {
  base = msg.base || '';
  importScripts(`/js/ort/ort.wasm.min.js?v=${msg.v}`, `/js/tokenizer.js?v=${msg.v}`);
  const mjs = await fetchCached(`ort-${ORT_V}.mjs`, [`/js/ort/ort-wasm-simd-threaded.mjs`], 'el motor', 'mjs');
  const wasm = await fetchCached(`ort-${ORT_V}.wasm`, [`/js/ort/ort-wasm-simd-threaded.wasm`], 'el motor', 'wasm');
  const local = `${base}/models/${MODEL}/`;
  const tj = await fetchCached(`${MODEL}/${FILES.tok}`, [local + FILES.tok, HF + FILES.tok], 'el diccionario', 'json');
  const onnx = await fetchCached(`${MODEL}/${FILES.onnx}`, [local + FILES.onnx, HF + FILES.onnx], 'el modelo', 'onnx');
  post({ t: 'progress', what: 'preparando', got: 0, total: 0 });
  tok = new self.E5Tok.Tokenizer(new TextDecoder().decode(tj));
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ort.env.wasm.wasmBinary = wasm.buffer;
  ort.env.wasm.wasmPaths = { mjs: URL.createObjectURL(new Blob([mjs], { type: 'text/javascript' })) };
  sess = await ort.InferenceSession.create(onnx, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
}

/* e5: media de los estados ocultos sobre la máscara, y norma 1. */
async function embedOne(text) {
  const ids = tok.encode(text, MAX_TOKENS), n = ids.length;
  const big = a => new ort.Tensor('int64', BigInt64Array.from(a, BigInt), [1, n]);
  const feeds = { input_ids: big(ids), attention_mask: big(new Array(n).fill(1)) };
  if (sess.inputNames.includes('token_type_ids')) feeds.token_type_ids = big(new Array(n).fill(0));
  const out = (await sess.run(feeds))[sess.outputNames[0]];
  const v = new Float32Array(DIM), h = out.data;
  for (let i = 0; i < n; i++) for (let k = 0; k < DIM; k++) v[k] += h[i * DIM + k];
  let s = 0; for (let k = 0; k < DIM; k++) s += v[k] * v[k];
  s = Math.sqrt(s) || 1;
  for (let k = 0; k < DIM; k++) v[k] /= s;
  return v;
}

let _initP = null;
self.onmessage = async e => {
  const m = e.data || {};
  if (m.t === 'init') {
    _initP = _initP || init(m);
    try { await _initP; post({ t: 'ready', dim: DIM }); }
    catch (err) { _initP = null; post({ t: 'error', msg: String(err && err.message || err) }); }
    return;
  }
  if (m.t === 'embed') {
    try {
      if (!sess) throw new Error('el modelo no está listo');
      const out = new Float32Array(DIM * m.texts.length);
      for (let i = 0; i < m.texts.length; i++) out.set(await embedOne(m.texts[i]), i * DIM);
      post({ t: 'vecs', id: m.id, vecs: out }, [out.buffer]);
    } catch (err) { post({ t: 'vecs', id: m.id, error: String(err && err.message || err) }); }
  }
};
