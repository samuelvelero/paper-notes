// node --test tests/obsidian.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const load = () => import('../importers/obsidian.mjs');

test('frontmatter: se quita y sus tags pasan a etiquetas', async () => {
  const { splitFrontmatter } = await load();
  const r = splitFrontmatter('---\ntitle: X\ntags:\n  - ElRincón\n  - "dos palabras"\nmodified: 2026-09-25\n---\n\nCuerpo');
  assert.deepEqual(r.tags, ['ElRincón', 'dos-palabras']);
  assert.equal(r.rest.trim(), 'Cuerpo');
  assert.deepEqual(splitFrontmatter('---\ntags: [a, "#b"]\n---\nx').tags, ['a', 'b']);
  assert.equal(splitFrontmatter('Sin frontmatter\n---\n').rest, 'Sin frontmatter\n---\n');
});

test('carpeta: recorta a N niveles y quita prefijos', async () => {
  const { folderFor } = await load();
  assert.equal(folderFor('Nota.md'), '');
  assert.equal(folderFor('Proyectos/ERDM/Wiki/Civ/1. Lo básico/X.md', { niveles: 2, quitar: ['Proyectos'] }), 'ERDM / Wiki');
  assert.equal(folderFor('2026/W41.md'), '2026');
});

test('título: index toma la carpeta, Untitled la primera línea', async () => {
  const { titleFor } = await load();
  assert.equal(titleFor('Casos/Gatita Bebita/index.md', ''), 'Gatita Bebita');
  assert.equal(titleFor('Wiki/2. Cómo funciona/Index.md', ''), 'Cómo funciona');
  assert.equal(titleFor('Untitled 3.md', '\n\n- **Mañana** entregar 6pm\nmás'), '- Mañana entregar 6pm');
  assert.equal(titleFor('Plan 2026-2029.md', 'x'), 'Plan 2026-2029');
});

test('cuerpo: imágenes, adjuntos y enlaces', async () => {
  const { convertBody } = await load();
  const resolve = t => ({
    'a.png': { kind: 'image', id: 'abc123' },
    'doc.pdf': { kind: 'file' },
    'Carpeta/index': { kind: 'note', title: 'Carpeta' },
    'Otra': { kind: 'note', title: 'Otra' },
  })[t] || null;
  const out = convertBody('Texto ![[a.png|300]] y ![[doc.pdf]]\nVer [[Carpeta/index#Sección|aquí]] y [[Otra]] y [[No existe]]\n![x](https://e.com/i.png)', resolve);
  assert.match(out, /\n\n!\[a\]\(attachments\/abc123\)\n\n/);
  assert.match(out, /\*📎 Adjunto en Obsidian: doc\.pdf\*/);
  assert.match(out, /\[\[Carpeta\|aquí\]\]/);
  assert.match(out, /\[\[Otra\]\] y \[\[No existe\]\]/);
  assert.match(out, /!\[x\]\(https:\/\/e\.com\/i\.png\)/);
});

test('dimensiones de PNG', async () => {
  const { imageSize } = await load();
  const png = Buffer.alloc(32); png.writeUInt32BE(0x89504e47, 0); png.writeUInt32BE(640, 16); png.writeUInt32BE(480, 20);
  assert.deepEqual(imageSize(png), { width: 640, height: 480 });
  assert.deepEqual(imageSize(Buffer.from('nada')), { width: 0, height: 0 });
});
