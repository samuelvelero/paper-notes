'use strict';
/* ═══════════ El flujo de una nota: crear, editar, mover, papelera, borrar ═══════════

   La red mínima antes de desplegar (ver «Backlog y autonomía» en CLAUDE.md).
   Cada paso pasa por el código real de actions.js / sync.js / idb.js y
   comprueba DOS cosas: que la nota quedó bien en memoria y en IndexedDB, y
   que el cambio quedó EN LA COLA para subir. Lo segundo es lo que se rompe en
   silencio: la pantalla se ve bien y el cambio nunca llega al servidor ni a
   los otros dispositivos. Al final, que la cola de verdad sube al volver. */

const { test, describe, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { loadApp } = require('./harness.js');

const app = loadApp();
const opsDe = (ops, id) => ops.filter(o => o.id === id);

beforeEach(() => app.reset());

describe('crear', () => {
  test('una nota nueva entra en la lista, en IndexedDB y en la cola como POST', async () => {
    app.run('startNew()');
    const n = app.notes[0];
    assert.ok(n && n.fresh, 'hay una nota nueva marcada como recién creada');
    assert.equal(app.st.view, 'note');
    assert.equal(app.st.noteId, n.id);
    assert.ok(await app.stored('notes', n.id), 'guardada en IndexedDB');
    const ops = opsDe(await app.queue(), n.id);
    assert.equal(ops.length, 1);
    assert.equal(ops[0].method, 'POST');
    assert.equal(ops[0].body.id, n.id, 'el id lo decide el cliente: así funciona sin servidor');
  });

  test('si se cierra vacía, no queda ni en la lista ni en la cola (como Apple Notes)', async () => {
    app.run('startNew()');
    const id = app.notes[0].id;
    app.run('closeNote()');
    assert.ok(!app.notes.some(n => n.id === id));
    assert.equal(opsDe(await app.queue(), id).length, 0, 'el DELETE anula el POST que nunca subió');
    assert.equal(await app.stored('notes', id), undefined);
  });

  test('escribir en una nota nueva y salir la guarda: el POST lleva el cuerpo', async () => {
    app.run('startNew()');
    const n = app.notes[0];
    app.mount(n.id);
    app.editor.type('# Lista de la compra\n\nleche');
    app.run('closeNote()');
    assert.equal(n.title, 'Lista de la compra');
    assert.equal(n.fresh, undefined);
    const ops = opsDe(await app.queue(), n.id);
    assert.equal(ops.length, 1);
    assert.equal(ops[0].method, 'POST', 'sigue siendo un POST: el PATCH se fundió en él');
    assert.equal(ops[0].body.body, '# Lista de la compra\n\nleche');
    assert.equal(ops[0].body.base_version, undefined, 'un POST no lleva base_version');
    assert.equal((await app.stored('notes', n.id)).body, '# Lista de la compra\n\nleche');
  });
});

describe('editar', () => {
  test('el autoguardado (800 ms) encola un PATCH con base_version', async () => {
    const n = app.note('# Viaje\n\nmaletas');
    app.run(`openNote(${JSON.stringify(n.id)})`);
    app.mount(n.id);
    app.editor.type('# Viaje\n\nmaletas y pasaporte');
    assert.equal(opsDe(await app.queue(), n.id).length, 0, 'antes del debounce no hay nada');
    app.timers();
    const ops = opsDe(await app.queue(), n.id);
    assert.equal(ops.length, 1);
    assert.equal(ops[0].method, 'PATCH');
    assert.equal(ops[0].body.body, '# Viaje\n\nmaletas y pasaporte');
    assert.equal(ops[0].body.base_version, 1, 'la versión que el usuario vio al empezar');
    assert.equal(n.plain.includes('pasaporte'), true, 'los derivados se recalculan en el cliente');
  });

  test('salir de la nota guarda YA, sin esperar el debounce', async () => {
    const n = app.note('Hola');
    app.run(`openNote(${JSON.stringify(n.id)})`);
    app.mount(n.id);
    app.editor.type('Hola, mundo');
    app.run('closeNote()');
    const ops = opsDe(await app.queue(), n.id);
    assert.equal(ops.length, 1);
    assert.equal(ops[0].body.body, 'Hola, mundo');
  });

  test('dos guardados seguidos son UNA operación y conservan la base_version más antigua', async () => {
    const n = app.note('uno');
    app.run(`openNote(${JSON.stringify(n.id)})`);
    app.mount(n.id);
    app.editor.type('uno dos'); app.run('flushSave()');
    await app.settle();
    n.version = 2;   // como si el servidor hubiera contestado entretanto con otra versión
    app.editor.type('uno dos tres'); app.run('flushSave()');
    const ops = opsDe(await app.queue(), n.id);
    assert.equal(ops.length, 1);
    assert.equal(ops[0].body.body, 'uno dos tres');
    assert.equal(ops[0].body.base_version, 1);
  });

  test('sin cambios no se encola nada', async () => {
    const n = app.note('igual');
    app.run(`openNote(${JSON.stringify(n.id)})`);
    app.mount(n.id);
    app.run('closeNote()');
    assert.equal(opsDe(await app.queue(), n.id).length, 0);
  });
});

describe('mover', () => {
  test('mover a una carpeta encola el folder y se puede deshacer', async () => {
    const f = app.folder('Recetas');
    const n = app.note('# Pan');
    app.run(`moveNoteTo(${JSON.stringify(n.id)}, ${JSON.stringify(f.id)})`);
    assert.equal(n.folder, f.id);
    let ops = opsDe(await app.queue(), n.id);
    assert.equal(ops.length, 1);
    assert.equal(ops[0].method, 'PATCH');
    assert.equal(ops[0].body.folder, f.id);
    assert.equal(ops[0].body.base_version, undefined, 'mover no toca el cuerpo: no sube versión');
    assert.equal((await app.stored('notes', n.id)).folder, f.id);
    app.lastToast.onAction();
    ops = opsDe(await app.queue(), n.id);
    assert.equal(n.folder, '');
    assert.equal(ops[0].body.folder, '', 'deshacer también viaja');
  });

  test('mover a la carpeta en la que ya está no hace nada', async () => {
    const n = app.note('# Pan');
    app.run(`moveNoteTo(${JSON.stringify(n.id)}, '')`);
    assert.equal((await app.queue()).length, 0);
  });
});

describe('papelera y borrar', () => {
  test('a la papelera: trashed_at, sale de la lista activa y se encola', async () => {
    const n = app.note('# Vieja', { pinned: true });
    app.run(`openNote(${JSON.stringify(n.id)})`);
    app.run(`trashNote(${JSON.stringify(n.id)})`);
    assert.ok(n.trashed_at);
    assert.equal(n.pinned, false);
    assert.equal(app.st.view, 'list', 'si estaba abierta, se cierra');
    assert.ok(!app.run('active()').includes(n));
    const ops = opsDe(await app.queue(), n.id);
    assert.equal(ops.length, 1);
    assert.equal(ops[0].body.trashed_at, n.trashed_at);
  });

  test('restaurar la saca de la papelera y se encola', async () => {
    const n = app.note('# Vieja', { trashed_at: '2026-11-20T10:00:00Z' });
    app.run(`(() => { const n = noteById(${JSON.stringify(n.id)}); n.trashed_at = ''; queueSave('notes', n); })()`);
    const ops = opsDe(await app.queue(), n.id);
    assert.equal(ops[0].body.trashed_at, '');
  });

  test('borrar para siempre encola un DELETE y la quita de IndexedDB', async () => {
    const n = app.note('# Para borrar', { trashed_at: '2026-11-20T10:00:00Z' });
    app.run(`notes.splice(notes.indexOf(noteById(${JSON.stringify(n.id)})), 1); removeRec('notes', ${JSON.stringify(n.id)})`);
    const ops = opsDe(await app.queue(), n.id);
    assert.equal(ops.length, 1);
    assert.equal(ops[0].method, 'DELETE');
    assert.equal(await app.stored('notes', n.id), undefined);
  });

  test('vaciar la papelera borra solo lo que está en ella', async () => {
    const a = app.note('# A', { trashed_at: '2026-11-20T10:00:00Z' });
    const b = app.note('# B');
    app.run('emptyTrash()');
    app.run('modalOk()');
    assert.deepEqual([...app.notes.map(n => n.id)], [b.id]);
    const ops = await app.queue();
    assert.deepEqual(ops.map(o => [o.id, o.method]), [[a.id, 'DELETE']]);
  });
});

describe('la cola sube al volver', () => {
  test('con servidor, drainSyncQueue sube en orden y vacía la cola', async () => {
    const n = app.note('# Sube');
    app.run(`moveNoteTo(${JSON.stringify(n.id)}, '')`);    // no-op
    app.run(`trashNote(${JSON.stringify(n.id)})`);
    app.run('startNew()');
    const nueva = app.notes[0];
    assert.equal((await app.queue()).length, 2);
    app.ctx.localStorage.setItem('pb_token', 'x');
    app.ctx.navigator.onLine = true;
    app.run('Net.alive = true');
    const vistos = [];
    app.server = (method, url, body) => { vistos.push(method + ' ' + url.replace(/.*\/records/, '')); return { status: 200, json: { id: (body && body.id) || url.split('/').pop(), version: 2 } }; };
    await app.run('drainSyncQueue()');
    assert.deepEqual(vistos, ['PATCH /' + n.id, 'POST ']);
    assert.equal((await app.queue()).length, 0);
    assert.equal(nueva.version, 2, 'la respuesta del servidor actualiza la versión local');
  });

  test('sin cuenta (modo local) la cola crece y no sube nada', async () => {
    app.ctx.localStorage.setItem('notas.mode', 'local');
    app.ctx.navigator.onLine = true;
    app.server = () => { throw new Error('no debería llamar al servidor'); };
    app.run('startNew()');
    await app.run('drainSyncQueue()');
    assert.equal((await app.queue()).length, 1);
    assert.equal(app.fetches.length, 0);
  });
});
