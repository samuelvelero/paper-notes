/// <reference path="../pb_data/types.d.ts" />
/* ═══════════════ report · «Reportar un problema» → backlog en Do ═══════════════

   POST /api/report  { title, notes }  (con sesión de `users`)
     → POST <DO_REPORT_URL>  { app: 'Paper Notes', title, notes }
     → una tarea en Do, «Backlog Paper Notes» → «Inbox».

   La web y Android no hablan con Do: el token de Do no puede viajar en un
   cliente. Este servidor sí, y la URL (con su token) vive SOLO en el .env
   del servidor. Sin ella, 503: el cliente guarda el reporte y lo reintenta.
   Cada handler corre en su propio runtime: todo va dentro. */

routerAdd('POST', '/api/report', (e) => {
  const lib = require(`${__hooks}/report_lib.js`);
  const url = $os.getenv('DO_REPORT_URL');
  if (!url) return e.json(503, { ok: false, error: 'El servidor no tiene configurado el backlog (DO_REPORT_URL).' });
  try {
    const res = $http.send({
      url, method: 'POST', timeout: 20,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(lib.cleanReport(e.requestInfo().body)),
    });
    return e.json(200, lib.readDoResponse(res));
  } catch (err) {
    console.log('report:', String(err && err.message || err));
    return e.json(502, { ok: false, error: String(err && err.message || err).slice(0, 300) });
  }
}, $apis.requireAuth('users'));
