'use strict';
/* ═══════════ Carpetas en la barra lateral: reordenar y contraer ═══════════

   Reordenar escribe `folders.order` (sincroniza y Android ordena igual);
   contraer es solo de este dispositivo (localStorage), nada a la cola. */

const { test, describe, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { loadApp } = require('./harness.js');

const app = loadApp();
const q = JSON.stringify;
const nombres = parent => app.run(`folderChildren(${q(parent)}).map(f => f.name)`);
const sub = (name, parent) => { const f = app.folder(name); f.parent = parent; return f; };

beforeEach(() => app.reset());

describe('reordenar', () => {
  test('soltar antes de una hermana la deja ahí y encola el order de las que cambian', async () => {
    const a = app.folder('A'), b = app.folder('B'), c = app.folder('C');
    a.order = b.order = c.order = '';   // como las del importador
    app.run(`reorderFolder(${q(c.id)}, ${q(a.id)}, false)`);
    assert.deepEqual([...nombres('')], ['C', 'A', 'B']);
    const ops = await app.queue();
    assert.deepEqual(ops.map(o => [o.id, o.kind, o.method, o.body.order]).sort(),
      [[a.id, 'folders', 'PATCH', '0002'], [b.id, 'folders', 'PATCH', '0003'], [c.id, 'folders', 'PATCH', '0001']].sort());
  });

  test('soltar después; una carpeta nueva (Date.now()) cae al final', () => {
    const a = app.folder('A'), b = app.folder('B');
    app.run(`reorderFolder(${q(a.id)}, ${q(b.id)}, true)`);
    assert.deepEqual([...nombres('')], ['B', 'A']);
    const n = app.folder('0-nueva'); n.order = String(Date.now());
    assert.deepEqual([...nombres('')], ['B', 'A', '0-nueva']);
  });

  test('no se reordena con una carpeta de otro nivel ni consigo misma', async () => {
    const a = app.folder('A'), b = app.folder('B'), hija = sub('Hija', a.id);
    app.run(`reorderFolder(${q(hija.id)}, ${q(b.id)}, false)`);
    app.run(`reorderFolder(${q(a.id)}, ${q(a.id)}, false)`);
    assert.equal(hija.parent, a.id);
    assert.equal((await app.queue()).length, 0);
  });
});

describe('contraer', () => {
  test('contraída, sus subcarpetas no se pintan, y se recuerda sin tocar la cola', async () => {
    const a = app.folder('Trabajo'); sub('Clientes', a.id);
    assert.match(app.run(`folderRowsHTML('', 0)`), /Clientes/);
    app.run(`toggleFold(${q(a.id)})`);
    const html = app.run(`folderRowsHTML('', 0)`);
    assert.doesNotMatch(html, /Clientes/);
    assert.match(html, /sd-fold"/, 'la flechita sigue, cerrada');
    assert.deepEqual(JSON.parse(app.ctx.localStorage.getItem('notas.collapsed')), [a.id]);
    assert.equal((await app.queue()).length, 0);
    app.run(`toggleFold(${q(a.id)})`);
    assert.match(app.run(`folderRowsHTML('', 0)`), /Clientes/);
  });

  test('sin subcarpetas no hay flechita', () => {
    app.folder('Sola');
    assert.doesNotMatch(app.run(`folderRowsHTML('', 0)`), /sd-fold/);
  });

  test('abrir una carpeta escondida despliega a sus madres', () => {
    const a = app.folder('A'), b = sub('B', a.id), c = sub('C', b.id);
    app.run(`toggleFold(${q(a.id)}); toggleFold(${q(b.id)})`);
    app.run(`goList(${q(c.id)})`);
    assert.deepEqual(JSON.parse(app.ctx.localStorage.getItem('notas.collapsed')), []);
    assert.match(app.run(`folderRowsHTML('', 0)`), />C</);
  });
});
