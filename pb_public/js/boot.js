/* ═══════════════ boot.js — arranque ═══════════════
   1) pinta desde IndexedDB al instante, 2) busca el servidor (connect en
   sync.js: sesión, cola, descarga, realtime) y, si no está, sigue sin él.
   La app nunca espera al servidor: solo el PRIMER inicio de sesión lo
   necesita, y ni eso en el modo sin cuenta. */
'use strict';
const APP_V = document.querySelector('script[src*="boot.js"]').src.replace(/.*v=/, '');

async function loadAll() {
  const [no, fo, at] = await Promise.all([PBC.listAll('notes', '-updated'), PBC.listAll('folders', 'order,name'), PBC.listAll('attachments', '-created', 'id,note,file,kind,width,height')]);
  const ops = await idbGetAllSync();
  const pending = new Set(ops.map(o => o.id));
  /* Gana lo local que aún no subió, y lo local MÁS NUEVO que lo bajado: una
     edición que subió mientras duraba esta descarga ya no está en la cola,
     pero lo que trajo el listado es de antes. */
  const keepLocal = (local, fetched, kind) => {
    const byId = new Map(local.map(x => [x.id, x]));
    const out = local.filter(x => pending.has(x.id));
    for (const r of fetched) {
      if (pending.has(r.id)) continue;
      const mine = byId.get(r.id);
      out.push(mine && mine.updated && r.updated && mine.updated > r.updated ? mine : fromRec[kind](r));
    }
    return out;
  };
  notes = keepLocal(notes, no, 'notes');
  folders = keepLocal(folders, fo, 'folders');
  const pendAtt = attachments.filter(a => a.pending);
  attachments = at.map(fromRec.attachments).concat(pendAtt.filter(p => !at.some(a => a.id === p.id)));
  await Promise.all([idbClear('notes'), idbClear('folders'), idbClear('attachments')]);
  notes.forEach(n => idbPut('notes', n));
  folders.forEach(f => idbPut('folders', f));
  attachments.filter(a => !a.pending).forEach(a => idbPut('attachments', a));
}

/* `soft`: hay notas en el dispositivo y se puede cerrar («Ahora no»). */
function showLogin(msg, soft) {
  const l = document.getElementById('login'); if (!l) return;
  l.classList.add('on');
  l.classList.toggle('soft', !!soft);
  const e1 = document.getElementById('lg-err'); if (e1) e1.textContent = msg || '';
  const e2 = document.getElementById('lg-email'); if (e2 && !e2.value) e2.value = localStorage.getItem('pb_email') || '';
  const sub = document.getElementById('lg-sub');
  if (sub) sub.textContent = PBC.local ? 'Conecta una cuenta: tus notas de este navegador se suben a ella.' : soft ? 'Tu sesión venció. Tus notas siguen aquí; entra para sincronizarlas.' : 'Entra con tu cuenta';
}
function hideLogin() { const l = document.getElementById('login'); if (l) l.classList.remove('on'); }
/* La sesión venció: sin notas locales hay que entrar; con ellas, la app
   sigue y la barra de red ofrece entrar cuando se quiera. */
function onSessionLost() {
  Net.alive = false; Net.sessionLost = true;
  if (!_dataReady) showLogin('Sesión vencida, entra de nuevo.');
  netOk();
}
/* Sin cuenta: lo que se escriba queda en la cola, que sube entera el día
   que se conecte una cuenta. */
function useLocal() {
  PBC.local = true;
  hideLogin();
  boot();
}
function authMsg(e) {
  const m = (e && e.message) || '';
  if (/failed to authenticate|invalid credentials/i.test(m)) return 'Correo o contraseña incorrectos.';
  if (/failed to fetch|networkerror|network request/i.test(m)) return 'Sin conexión con el servidor.';
  return m || 'No pude iniciar sesión.';
}
async function doLogin() {
  const email = document.getElementById('lg-email').value.trim();
  const pass = document.getElementById('lg-pass').value;
  const b = document.getElementById('lg-btn'); b.disabled = true;
  const err = document.getElementById('lg-err'); err.textContent = '';
  try {
    const d = await PBC.login(email, pass);
    if (d.record && d.record.settings) applyAccountSettings(d.record.settings);
    document.getElementById('lg-pass').value = ''; b.disabled = false;
    const wasLocal = PBC.local;
    PBC.local = false; Net.sessionLost = false; Net.next = 0;
    hideLogin();
    if (wasLocal) toast('Subiendo las notas de este navegador a tu cuenta…');
    boot();
  }
  catch (e) { b.disabled = false; err.textContent = authMsg(e); }
}
function showUpdateBar() {
  if (swUpdateReady) return;
  swUpdateReady = true;
  if (st.view !== 'note') paint();
  toast('Hay una versión nueva', { action: 'Actualizar', dur: 30000, onAction: () => location.reload() });
}

/* ?note=<id> (enlace a una nota), ?new=1 (atajo), ?title/?text/?url (share target) */
function handleLaunchParams() {
  if (!location.search) return;
  const p = new URLSearchParams(location.search);
  const limpiar = () => { try { history.replaceState({}, '', '/'); } catch (_) { } };
  const note = p.get('note');
  if (note) { limpiar(); if (noteById(note)) openNote(note); return; }
  const sTitle = (p.get('title') || '').trim(), sText = (p.get('text') || '').trim(), sUrl = (p.get('url') || '').trim();
  if (sTitle || sText || sUrl) {
    limpiar();
    const n = newNote('');
    const body = [sTitle ? `# ${sTitle}` : '', sText && sText !== sUrl ? sText : '', sUrl ? sUrl : ''].filter(Boolean).join('\n\n');
    n.body = settings.autoTitle && !sTitle ? `# \n\n${body}` : body;
    deriveNote(n); delete n.fresh;
    notes.unshift(n); createRec('notes', n);
    openNote(n.id); toast('Guardado como nota nueva');
    return;
  }
  if (p.get('new')) { limpiar(); startNew(); return; }
  if (p.get('fresh')) { limpiar(); setTimeout(() => toast('App actualizada'), 400); return; }
  limpiar();
}

let _booted = false;
async function boot() {
  if (!_booted && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').then(reg => {
      if (reg.waiting) showUpdateBar();
      reg.addEventListener('updatefound', () => { const nw = reg.installing; if (nw) nw.addEventListener('statechange', () => { if (nw.state === 'installed' && navigator.serviceWorker.controller) showUpdateBar(); }); });
    }).catch(() => {});
    navigator.serviceWorker.addEventListener('message', e => { if (e.data && e.data.type === 'UPDATE_READY') showUpdateBar(); });
  }
  const first = !_booted; _booted = true;
  settings.autoTitle = LS.get('autoTitle', true);

  const [no, fo, at] = await Promise.all([idbGetAll('notes'), idbGetAll('folders'), idbGetAll('attachments')]);
  notes = no; folders = fo; attachments = at;
  await restoreBlobUrls();
  const hasLocal = !!(notes.length || folders.length);

  /* Nadie ha entrado nunca y no hay modo sin cuenta: la pantalla de entrada. */
  if (!PBC.token && !PBC.local && !hasLocal) { showLogin(); return; }

  if (hasLocal || PBC.local) { _dataReady = true; hideLogin(); paint(); if (first) handleLaunchParams(); }
  if (PBC.local) { netOk(); afterSync(); return; }
  if (!PBC.token) { onSessionLost(); afterSync(); return; }

  const ok = navigator.onLine && await connect(true);
  if (!ok && !_dataReady) {
    if (Net.sessionLost) showLogin('Sesión vencida, entra de nuevo.');
    else showLogin('No pude conectar con el servidor. Puedes usar la app sin cuenta mientras tanto.');
    return;
  }
  if (!hasLocal && first) handleLaunchParams();
  if (!ok) afterSync();   // sin servidor: la búsqueda y lo guardado igual
  netOk();
}
boot();
