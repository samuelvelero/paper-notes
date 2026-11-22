/* ═══════════════ report_lib · el reporte que sale hacia Do ═══════════════

   El botón «Reportar un problema» (web: pb_public/js/report.js; Android:
   Reporte.kt) no escribe en Do: Do es otro servidor con otra cuenta. Le
   manda el reporte a POST /api/report (report.pb.js), y este servidor lo
   reenvía al endpoint GENÉRICO de Do para reportes de apps:
   POST <DO_REPORT_URL> = https://<do>/report/<REPORT_TOKEN>, con
   { app, title, notes }. Do lo deja en «Backlog Paper Notes» → Inbox y crea
   el proyecto o la sección si faltan (es de Do, y sirve igual para las apps
   que vengan: ver «Reportes de otras apps» en el mcp/README.md de Do).

   Va aparte y sin nada de PocketBase para que tests/reporte.test.js lo pruebe. */

const REPORT_APP = 'Paper Notes';

function cleanReport(body) {
  body = body || {};
  const title = String(body.title || '').replace(/\s+/g, ' ').trim().slice(0, 300) || 'Reporte sin nota';
  const notes = String(body.notes || '').slice(0, 8000);
  return { app: REPORT_APP, title, notes };
}

/* `res` = { statusCode, json } de $http.send. */
function readDoResponse(res) {
  const j = (res && res.json) || {};
  if (!res || res.statusCode !== 200 || !j.ok) throw new Error('Do: ' + (j.error || ('HTTP ' + (res && res.statusCode))));
  return { ok: true, id: j.id || '', proyecto: j.proyecto || '', seccion: j.seccion || '' };
}

module.exports = { REPORT_APP, cleanReport, readDoResponse };
