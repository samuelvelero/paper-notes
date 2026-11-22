/* ═══════════════ report.js — «Reportar un problema» ═══════════════
   Manda una tarea al backlog de Claude en la app de tareas «Do» (proyecto
   «Backlog Paper Notes» → «Inbox») con lo que hace falta para reproducir el
   problema sin preguntar: la pantalla, la nota abierta (id y título, NUNCA
   su contenido), la versión, el tema, el navegador y los últimos errores de
   consola con hora local. Claude lo lee con el conector MCP de Do (ver
   «Backlog y autonomía» en CLAUDE.md).

   La web no habla con Do: lo manda a POST /api/report de su propio servidor,
   que lo reenvía (pb_hooks/report.pb.js). Sin conexión el reporte NO se
   pierde: espera en localStorage y sale en el siguiente connect() que vaya
   bien (afterSync), como todo en esta app.

   Va en el <head>, antes que los demás scripts, a propósito: así el registro
   de errores ya escucha cuando cargan los otros, que es justo cuando un error
   de arranque deja la app en blanco. Lo que usa del resto (st, PBC, toast,
   openModal…) solo se toca al pulsar el botón, cuando ya existe.

   Android tiene el suyo (Reporte.kt) con el mismo formato. Sin atajo de
   teclado: la app solo tiene ⌘N y ⌘F, y reportar no es algo de cada minuto. */
'use strict';

const REP_DEST = 'Backlog Paper Notes → Inbox';
const REP_MAX = 20;            // errores que se guardan; el reporte manda los 10 últimos
const REP_KEY = 'notas.reportes';
const _repErr = [];

function repPush(kind, parts) {
  try {
    const txt = parts.map(p => {
      /* Por forma y no con instanceof: un Error de un worker o de otro
         contexto no es instanceof del Error de esta ventana. */
      if (p && typeof p === 'object' && typeof p.message === 'string') return p.stack || ((p.name || 'Error') + ': ' + p.message);
      if (p && typeof p === 'object') { try { return JSON.stringify(p); } catch (_) { return String(p); } }
      return String(p);
    }).join(' ').slice(0, 600);
    _repErr.push({ t: new Date().toTimeString().slice(0, 8), kind, txt });   // hora LOCAL
    if (_repErr.length > REP_MAX) _repErr.shift();
  } catch (_) { /* el registro nunca puede ser el que rompe */ }
}
(function repHook() {
  if (typeof console === 'undefined') return;
  const orig = console.error;
  console.error = function (...a) { repPush('error', a); return orig.apply(this, a); };
  if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('error', e => repPush('uncaught', [e.error || e.message, e.filename ? '@ ' + String(e.filename).split('/').pop() + ':' + e.lineno : '']));
    window.addEventListener('unhandledrejection', e => repPush('promise', [e.reason]));
  }
})();

const REP_VIEWS = { list: 'Lista de notas', note: 'Nota abierta', folders: 'Carpetas', settings: 'Ajustes', trash: 'Eliminadas', history: 'Historial de versiones' };

/* Dónde estaba. Cada dato por su cuenta: el reporte sale justo cuando algo
   va mal, y que falte uno no puede tumbar el resto. */
function repContext() {
  const lines = [];
  const add = fn => { try { const l = fn(); if (l) lines.push(l); } catch (e) { lines.push('- (no se pudo leer: ' + e.message + ')'); } };
  add(() => {
    let v = '- Pantalla: ' + (REP_VIEWS[st.view] || st.view);
    if (st.view === 'list') {
      const f = st.folder === null ? 'Todo' : st.folder === '' ? 'Notas' : '«' + ((folderById(st.folder) || {}).name || st.folder) + '»';
      v += ' · carpeta ' + f + (st.tag ? ' · #' + st.tag : '') + (st.q ? ' · buscando' : '');
    }
    return v;
  });
  add(() => {
    const id = st.noteId || (st.view === 'history' ? st.histId : null);
    const n = id && noteById(id);
    return n ? `- Nota abierta: «${n.title || 'sin título'}» (${n.id})${n.trashed_at ? ' · en la papelera' : ''}` : '';
  });
  add(() => '- Ruta: ' + location.pathname + location.search + location.hash);
  add(() => '- Web ' + (typeof APP_V !== 'undefined' ? 'v' + APP_V : '—') + (navigator.serviceWorker && navigator.serviceWorker.controller ? ' · con service worker' : ''));
  add(() => '- Tema: ' + (matchMedia('(prefers-color-scheme: dark)').matches ? 'oscuro' : 'claro') + ' (del sistema)');
  add(() => `- Ventana: ${innerWidth}×${innerHeight} @${devicePixelRatio || 1}x`);
  add(() => '- Navegador: ' + navigator.userAgent);
  add(() => '- Red: ' + (PBC.local ? 'sin cuenta' : !navigator.onLine ? 'sin conexión' : Net.alive ? 'servidor ok' : 'sin servidor') + (typeof _syncErr !== 'undefined' && _syncErr ? ' · último fallo de sync: ' + _syncErr : ''));
  return lines;
}

function repNotes(note, queued) {
  const out = ['Reporte desde la web · ' + new Date().toLocaleString('es-PE'), '', ...repContext()];
  if (queued != null) out.push(`- Cola de sincronización: ${queued} pendiente${queued === 1 ? '' : 's'}`);
  out.push('');
  const errs = _repErr.slice(-10);
  out.push(errs.length ? `Errores recientes (${errs.length}):` : 'Errores recientes: ninguno');
  errs.forEach(e => out.push(`- [${e.t}] ${e.kind}: ${e.txt.replace(/\n/g, '\n    ')}`));
  if (note) { out.push(''); out.push('Nota: ' + note); }
  return out.join('\n');
}

/* ─── envío y espera ─── */
const repPending = () => { try { return JSON.parse(localStorage.getItem(REP_KEY) || '[]'); } catch (_) { return []; } };
const repSave = list => { try { list.length ? localStorage.setItem(REP_KEY, JSON.stringify(list.slice(-20))) : localStorage.removeItem(REP_KEY); } catch (_) { } };

async function repPost(r) { return PBC.api('POST', '/api/report', { title: r.title, notes: r.notes }); }

async function repSend(note) {
  note = String(note || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  let queued = null;
  try { queued = (await idbGetAllSync()).length; } catch (_) { }
  const r = { title: note || 'Reporte sin nota', notes: repNotes(note, queued) };
  closeModal();
  if (PBC.local || !PBC.token) { repSave([...repPending(), r]); toast('Guardado: se enviará cuando conectes una cuenta'); return r; }
  try {
    await repPost(r);
    toast('Reporte enviado a ' + REP_DEST);
  } catch (e) {
    repSave([...repPending(), r]);
    toast(e.status === 0 ? 'Sin servidor: el reporte se enviará al volver' : 'No se pudo enviar (' + e.message + '); se reintentará', { dur: 6000 });
  }
  return r;
}

/* Sale en cada connect() que va bien. Uno que falla se queda y frena los
   siguientes: el orden importa poco, pero no tiene sentido insistir. */
let _repBusy = false;
async function repFlush() {
  if (_repBusy || PBC.local || !PBC.token) return 0;
  _repBusy = true;
  let sent = 0;
  try {
    let list = repPending();
    while (list.length) {
      try { await repPost(list[0]); } catch (_) { break; }
      list = list.slice(1); repSave(list); sent++;
    }
  } finally { _repBusy = false; }
  if (sent && typeof toast === 'function') toast(sent === 1 ? 'Reporte pendiente enviado' : sent + ' reportes pendientes enviados');
  return sent;
}

function repOpen() {
  if (typeof closePop === 'function') closePop();
  const n = Math.min(_repErr.length, 10), wait = repPending().length;
  openModal(`<div class="md-title">Reportar un problema</div>
    <p class="md-text">Va a <b>${REP_DEST}</b> con esta pantalla${st.noteId ? ', el título de la nota abierta (no su contenido)' : ''}${n ? ` y ${n} error${n > 1 ? 'es' : ''} de consola` : ''}.${wait ? ` Hay ${wait} esperando para enviarse.` : ''}</p>
    <input id="md-in" class="md-input" placeholder="Qué pasó, en una línea" maxlength="300" autocomplete="off">
    <div class="md-acts"><button class="btn" data-act="modalClose">Cancelar</button><button class="btn primary" data-act="modalOk">Enviar</button></div>`,
    () => { repSend(document.getElementById('md-in').value); });
  /* El foco al instante: quien abre esto ya está escribiendo. */
  setTimeout(() => { const i = document.getElementById('md-in'); i && i.focus(); }, 30);
}
