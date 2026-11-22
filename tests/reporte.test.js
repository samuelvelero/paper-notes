'use strict';
/* «Reportar un problema»: lo que arma la web (report.js) y lo que el
   servidor reenvía al endpoint de reportes de Do (pb_hooks/report_lib.js). */

const { test, describe, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const lib = require('../pb_hooks/report_lib.js');
const { loadApp } = require('./harness.js');

describe('servidor: lo que se reenvía al endpoint de Do', () => {
  test('va con app = Paper Notes, el título limpio y las notas', () => {
    assert.deepEqual(lib.cleanReport({ title: '  El buscador\n no ve tildes ', notes: 'contexto', app: 'Otra' }),
      { app: 'Paper Notes', title: 'El buscador no ve tildes', notes: 'contexto' });
  });

  test('título vacío o enorme: se limpia y se recorta; las notas, a 8000', () => {
    assert.equal(lib.cleanReport({ title: '  \n ' }).title, 'Reporte sin nota');
    assert.equal(lib.cleanReport({ title: 'a'.repeat(500) }).title.length, 300);
    assert.equal(lib.cleanReport({ notes: 'b'.repeat(9000) }).notes.length, 8000);
  });

  test('la respuesta de Do: ok devuelve el id; un error se convierte en excepción con su texto', () => {
    assert.deepEqual(lib.readDoResponse({ statusCode: 200, json: { ok: true, id: 't1', proyecto: 'Backlog Paper Notes', seccion: 'Inbox' } }),
      { ok: true, id: 't1', proyecto: 'Backlog Paper Notes', seccion: 'Inbox' });
    assert.throws(() => lib.readDoResponse({ statusCode: 400, json: { ok: false, error: '"app" no válido' } }), /app" no válido/);
    assert.throws(() => lib.readDoResponse({ statusCode: 404, json: {} }), /HTTP 404/);
  });
});

describe('web: lo que lleva el reporte', () => {
  const app = loadApp();
  beforeEach(() => app.reset());

  test('la nota abierta va con id y título, NUNCA con su contenido', () => {
    const n = app.note('# Contraseñas del router\n\nclave-secreta-123');
    app.run(`openNote(${JSON.stringify(n.id)})`);
    const txt = app.run('repNotes("se colgó")');
    assert.match(txt, /Pantalla: Nota abierta/);
    assert.ok(txt.includes(`«Contraseñas del router» (${n.id})`));
    assert.ok(!txt.includes('clave-secreta-123'), 'el cuerpo no sale de la app');
    assert.match(txt, /Web v0/);
    assert.match(txt, /Tema: (claro|oscuro)/);
    assert.match(txt, /Navegador: harness/);
    assert.match(txt, /Nota: se colgó/);
  });

  test('en la lista dice qué carpeta se veía', () => {
    const f = app.folder('Recetas');
    app.run(`goList(${JSON.stringify(f.id)})`);
    assert.match(app.run('repNotes("")'), /Lista de notas · carpeta «Recetas»/);
  });

  test('los errores de consola: los 10 últimos, con hora local', () => {
    for (let i = 1; i <= 14; i++) app.run(`console.error(new Error('fallo ${i}'))`);
    const txt = app.run('repNotes("")');
    assert.match(txt, /Errores recientes \(10\):/);
    assert.ok(!txt.includes('fallo 4\n') && txt.includes('fallo 5') && txt.includes('fallo 14'));
    assert.match(txt, /- \[\d\d:\d\d:\d\d\] error: Error: fallo 14/);
  });

  test('con servidor: POST /api/report con título y notas', async () => {
    app.ctx.localStorage.setItem('pb_token', 'x');
    app.ctx.navigator.onLine = true;
    app.server = () => ({ status: 200, json: { ok: true, id: 't1' } });
    await app.run('repSend("  algo   raro ")');
    const f = app.fetches.find(x => x.url.endsWith('/api/report'));
    assert.ok(f, 'se llamó al endpoint');
    assert.equal(f.body.title, 'algo raro');
    assert.match(f.body.notes, /Reporte desde la web/);
    assert.match(f.body.notes, /Cola de sincronización: 0 pendientes/);
    assert.equal(app.run('repPending().length'), 0);
  });

  test('sin servidor el reporte NO se pierde: espera y sale al reconectar', async () => {
    app.ctx.localStorage.setItem('pb_token', 'x');
    await app.run('repSend("sin red")');            // app.server = null → fetch falla
    assert.equal(app.run('repPending().length'), 1);
    assert.match(app.toasts.at(-1), /se enviará al volver/);
    const enviados = [];
    app.server = (m, url, body) => { enviados.push(body.title); return { status: 200, json: { ok: true } }; };
    assert.equal(await app.run('repFlush()'), 1);
    assert.deepEqual(enviados, ['sin red']);
    assert.equal(app.run('repPending().length'), 0);
  });

  test('si el servidor responde error (503 sin DO_MCP_URL), también espera', async () => {
    app.ctx.localStorage.setItem('pb_token', 'x');
    app.server = () => ({ status: 503, json: { message: 'no configurado' } });
    await app.run('repSend("x")');
    assert.equal(app.run('repPending().length'), 1);
  });

  test('sin cuenta se guarda para cuando se conecte una', async () => {
    app.ctx.localStorage.setItem('notas.mode', 'local');
    await app.run('repSend("local")');
    assert.equal(app.fetches.length, 0);
    assert.equal(app.run('repPending().length'), 1);
  });
});
