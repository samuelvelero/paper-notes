#!/usr/bin/env node
/* Casos de oro de la búsqueda para el núcleo de Android, sacados de los
   archivos de la WEB (pb_public/js/searchcore.js y tokenizer.js):

     node android/scripts/oro-busqueda.js [ruta/a/tokenizer.json]

   · golden/busqueda.json: rankings, fusiones, fragmentos, trozos y hashes
     de unas notas inventadas → BusquedaTest.
   · golden/tokens.json (solo si se da el tokenizer.json de
     Xenova/multilingual-e5-small): los ids de una lista de textos difíciles
     → TokenizerTest. tokenizer.js da los mismos ids que la librería de
     Hugging Face (comprobado sobre más de mil trozos de notas reales).
   No se editan a mano. */
'use strict';
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..');
const SC = require(path.join(root, 'pb_public/js/searchcore.js'));
const OUT = path.join(__dirname, '..', 'core/src/test/resources/golden');

const notas = [
  { id: 'n01', title: 'Receta de ají de gallina', plain: 'Receta de ají de gallina\nPollo deshilachado, ají amarillo, pan remojado en leche y pecanas.', updated: '2026-11-01 10:00:00.000Z' },
  { id: 'n02', title: 'Cumpleaños de mamá', plain: 'Cumpleaños de mamá\nEs el 3 de diciembre. Comprarle flores y una torta de chocolate.', updated: '2026-11-02 10:00:00.000Z' },
  { id: 'n03', title: 'Reunión con el contador', plain: 'Reunión con el contador\nLlevar boletas y recibos por honorarios del mes. #trabajo', updated: '2026-11-03 10:00:00.000Z' },
  { id: 'n04', title: 'Lista de compras', plain: 'Lista de compras\npan\nleche\nhuevos', updated: '2026-11-04 10:00:00.000Z' },
  { id: 'n05', title: 'Ideas para el viaje a Cusco', plain: 'Ideas para el viaje a Cusco\nMachu Picchu, Valle Sagrado, aclimatarse con mate de coca.', updated: '2026-11-05 10:00:00.000Z' },
  { id: 'n06', title: '', plain: 'Nota sin título con espacio duro y   espacios   repetidos', updated: '2026-11-06 10:00:00.000Z' },
  { id: 'n07', title: 'Ñandú y pingüino', plain: 'Ñandú y pingüino\nANIMALES del zoológico: ñandú, pingüino, cóndor andino.', updated: '2026-11-07 10:00:00.000Z' },
  { id: 'n08', title: 'Pan de masa madre', plain: 'Pan de masa madre\n' + 'Alimentar la masa madre cada día con harina y agua. '.repeat(40), updated: '2026-11-08 10:00:00.000Z' },
  { id: 'n09', title: 'Emojis 😀 y números ①②', plain: 'Emojis 😀 y números ①②\nFamilia 👨‍👩‍👧 y bandera 🇵🇪; 3.14 y 1,000.', updated: '2026-11-09 10:00:00.000Z' },
  { id: 'n10', title: 'Reunion de padres', plain: 'Reunion de padres\nEn el colegio, el jueves a las 7pm.', updated: '2026-11-10 10:00:00.000Z' },
  { id: 'n11', title: 'Transcripción larga', plain: 'Transcripción larga\n' + Array.from({ length: 60 }, (_, i) => `Párrafo ${i + 1}: lo que se dijo en la reunión del vecindario sobre los gatos y la seguridad.`).join('\n\n'), updated: '2026-11-11 10:00:00.000Z' },
];
const consultas = ['pan', 'reunion', 'REUNIÓN contador', 'reunon contadr', 'nandu', 'pinguino condor', 'mama', 'cusco viaje', 'x', 'gatos seguridad', 'masa', 'zoologico', '😀', '3', 'honorarios mes', 'leche', 'colegio jueves', 'chocolate flores', 'machu pichu', 'aji'];

const casos = consultas.map(q => {
  const toks = SC.tokens(q);
  const words = SC.wordRank(notas, toks).map(n => n.id);
  const tris = SC.triRank(notas, toks).map(n => n.id);
  return {
    q, toks, words, tris,
    lexical: SC.lexical(notas, q).map(n => n.id),
    rrf: SC.rrf([['word', words], ['tri', tris], ['vec', ['n05', 'n02']]]).map(([id, s]) => [id, +s.toFixed(10)]),
    fragments: notas.map(n => SC.fragment(n, toks)),
  };
});
const out = {
  notas, casos,
  trozos: notas.map(n => SC.chunks(n.title, n.plain)),
  hashes: notas.map(n => SC.textHash(n.title + '\n' + n.plain)),
  fold: ['ÁRBOL Ñandú', 'naïve café', 'á combinada', 'İstanbul', 'ẞ'].map(s => [s, SC.fold(s)]),
};
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'busqueda.json'), JSON.stringify(out, null, 1) + '\n');
console.log('golden/busqueda.json:', casos.length, 'consultas');

const tj = process.argv[2];
if (tj) {
  const { Tokenizer } = require(path.join(root, 'pb_public/js/tokenizer.js'));
  const tok = new Tokenizer(fs.readFileSync(tj, 'utf8'));
  const textos = [
    'query: ¿Dónde dejé la receta de ají de gallina?', 'passage: El cumpleaños de mamá es el 3 de diciembre.', '  Hola   mundo  ',
    'ÁRBOL, Ñandú y pingüino — ¡qué tal!', 'Tel: +51 987 654 321 · correo@ejemplo.com', 'Ｆｕｌｌｗｉｄｔｈ ① ｶﾀｶﾅ ﬁ ½',
    'emoji 😀👍🏽 🇵🇪 family 👨‍👩‍👧', 'línea1\nlínea2\tTab\r\nfin', '- [ ] comprar pan\n- [x] **negrita** ~~tachado~~ #etiqueta [[otra nota]]',
    '日本語のテキストと中文', 'Привет, как дела?', 'naïve café résumé coöperate', 'á é combinados', 'zero​width nbsp',
    'xxxxxÿ\u0000ctrl\u0007', 'https://notes.samukis.example/shared/abc_DEF-123', '3.14159 1,000,000 2026-11-17 18:37', '   ', '',
    'Ŋ ŧ ǅ ǈ ǋ', 'Ⅻ ㎏ ™ ℃ ﷺ', '　ideográfico em sep', ...notas.map(n => 'passage: ' + n.plain.slice(0, 600)),
  ];
  const t = textos.map(s => ({ s, ids: tok.encode(s, 512) }));
  fs.writeFileSync(path.join(OUT, 'tokens.json'), JSON.stringify(t) + '\n');
  console.log('golden/tokens.json:', t.length, 'textos');
}
