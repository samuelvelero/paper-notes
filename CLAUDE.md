# Paper Notes (samukis-notes): contexto del proyecto

App de notas personal al estilo **Apple Notes**: self-hosted, sin servidores de
terceros para sincronizar, **offline-first de verdad** (la web y Android
funcionan sin servidor, búsqueda incluida, y sincronizan al volver a
encontrarlo), con búsqueda muy rápida (léxica y semántica, en el dispositivo)
y un conector MCP para que Claude lea y escriba notas. Hermana de la app de
tareas «Do» (estilo Things 3) y hereda su fórmula a propósito: PocketBase +
Caddy + túnel de Cloudflare en un servidor de casa, PWA vanilla local-first,
MCP en Node sin dependencias y una app nativa de Android.

Habla con Samuel en **español**, casual pero técnico. Valora la honestidad
sobre las limitaciones y las decisiones ya tomadas (no las reabras sin razón).
El plan completo, con fases y criterios de «hecho», está en `PLAN.md`.

**El repo es público.** Nada de secretos, IPs de la tailnet, alias SSH ni
rutas del servidor en archivos versionados. Los secretos viven en el `.env`
del servidor (ignorado); los datos del despliegue, fuera del repo.

## Índice

Este archivo es el núcleo. El detalle está en `docs/` y hay que leerlo
antes de tocar esa parte:

| Archivo | Qué hay |
|---|---|
| `docs/arquitectura.md` | Stack: PocketBase y hooks, Caddy, la web módulo a módulo, búsqueda, MCP, Android |
| `docs/datos.md` | Colecciones, reglas, derivados, versionado y conflictos, papelera, compartir, dialecto Markdown |
| `docs/desarrollo.md` | PocketBase local, pruebas (`node --test`, smokes), importadores de iCloud y Obsidian |
| `docs/despliegue.md` | `git push casa main` = producción, Docker Compose, modelos |
| `docs/ui-hyperos.md` | La UI (la de Notas de HyperOS): tokens, pantallas, barra de edición |
| `android/CLAUDE.md` | La app nativa: módulos, reglas, compilar, publicar la beta |
| `mcp/README.md` | El contrato del conector MCP |

Lo mínimo que no se puede olvidar aunque no se abra nada más:

- **Esquema**: `pb_migrations/` es la fuente de verdad. Nada se crea ni se
  edita a mano en el panel: migración nueva, prueba en local, despliegue.
- **Hooks**: cada handler corre en un runtime aparte y no ve lo del nivel
  superior del archivo; lo compartido va en un `*_lib.js` con `require`
  dentro del handler.
- **La web**: scripts clásicos en el orden de `index.html`, cero frameworks,
  cero build. Sin servidor arranca de IndexedDB y nunca espera a la red;
  todo cambio va a la cola (`sync_queue`) con `base_version` si toca `body`.
  **Nada se baja sin `auth-refresh` ok** (con un token vencido los listados
  salen vacíos). Con una nota abierta `paint()` no repinta `#content`.
- **`?v=N`**: al editar cualquier js/css se sube el de TODOS en
  `index.html` (Caddy los cachea un año).
- **Caddy**: nunca comprimir `text/event-stream` (mata el SSE).
- La app se autentica con `users`, **nunca con `_superusers`**.

## Convenciones

- Cero dependencias de build. Lo externo se vendoriza en un archivo y se
  documenta en `docs/arquitectura.md` (ProseMirror es la única con build).
- Comentarios en español que explican el porqué, no el qué.
- Nada se borra desde el MCP: como máximo, a papelera.
- Pruebas: `node --test tests/*.test.js` (corren en el pre-push). Para lo
  de la web, `tests/harness.js` carga los scripts REALES en `node:vm` con
  un DOM y un IndexedDB de mentira (ver su cabecera); `tests/flujo.test.js`
  es la red mínima: crear, editar, mover, papelera, borrar y la cola.
  Android: `cd android && ./gradlew :core:test assembleDebug`
  (`JAVA_HOME` = el jbr de Android Studio).

## Backlog y autonomía (22 nov 2026)

Samuel no quiere mantener la app conversando en vivo: deja sus observaciones
en un backlog y Claude las trabaja solo. **No hay paso de revisión**: Samuel
es el único usuario y el tester, así que lo terminado va directo a
producción. La red de seguridad son los tests, no una persona.

**Dónde vive el backlog: en la app de tareas Do**, proyecto **«Backlog
Paper Notes»** (área Claude), y se lee y se escribe con el conector MCP
`tareas` (`tareas_listar` con `proyecto: "Backlog Paper Notes"` y
`detalle: true`, `tarea_actualizar`, `tarea_completar`, `tarea_crear`). No
hay `BACKLOG.md`: un botón de la app no puede escribir en git, y así Samuel
lo ve en el teléfono. Secciones:

| Sección | Qué hay | Quién la mueve |
|---|---|---|
| **Inbox** | Las observaciones de Samuel tal cual, y los reportes del botón | Samuel escribe; Claude vacía |
| **Preguntas** | Lo que Claude no entendió (la pregunta en las notas: **no adivines**) y las propuestas | Samuel contesta en las notas (o escribe «ok») y la devuelve a Inbox |
| **Listo para trabajar** | Reescrito con «Hecho cuando: …» en las notas (el original debajo, en «Original:») | Claude |
| *(completada)* | Hecho y desplegado. En las notas: qué cambió y el hash del commit (`git revert <hash>` lo deshace) | Claude |

**El botón «Reportar un problema»** (web: `js/report.js`, en la barra
lateral, en Ajustes y en el ⋮ de la nota; Android: `ui/Reporte.kt`, en
Ajustes y en el ⋮ de la nota) crea una tarea en Inbox con la nota de Samuel
como título y, en las notas: la pantalla, la nota abierta (id y título,
**nunca su contenido**), la versión, el tema, el navegador o el teléfono, el
estado de la red y la cola, y los últimos 10 errores con hora local (Android
añade el último cierre inesperado). Camino: cliente → `POST /api/report` de
este servidor (`pb_hooks/report.pb.js`, exige sesión) → el endpoint
**genérico** de Do `POST /report/<REPORT_TOKEN>` con `{ app: "Paper Notes",
title, notes }` (URL en `DO_REPORT_URL` del `.env`; Do crea el proyecto o la
sección si faltan). Sin red o sin cuenta el reporte espera en el dispositivo
y sale al reconectar. Sin atajo de teclado: la app solo tiene ⌘N y ⌘F.

**Qué hace Claude solo y qué propone primero:**
- **Solo, hasta producción**: bugs, pulido visual o de texto que no cambia
  cómo se usa algo, textos, tests, documentación y ordenar el Inbox.
- **Propone primero** (tarea en Preguntas con «Propuesta: …» en las notas, y
  no se toca hasta que Samuel escriba «ok» ahí): una función nueva, un cambio
  de estructura (módulos, esquema de PocketBase, sincronización, formato
  Markdown), de datos (migraciones, algo que reescriba notas existentes) o de
  dependencias (vendorizar o actualizar algo, el modelo de búsqueda), y el
  flujo de despliegue.

**Cómo se trabaja un elemento:**
1. **Todo bug empieza con un test que lo reproduce y falla** (`tests/`; lo
   de la web, con el harness). Después el arreglo, y el test pasa. Si de
   verdad no se puede reproducir en un test (algo solo visual o solo del
   dispositivo), se dice en las notas de la tarea por qué.
2. La suite entera en verde (`node --test tests/*.test.js`; si tocó Android,
   además `./gradlew :core:test assembleDebug`). **Nunca `--no-verify`.**
3. Si tocó js/css de la web: subir el `?v=N` de todo `index.html`.
4. **Un commit por elemento**, con los archivos añadidos POR NOMBRE (nunca
   `git add -A`: otras sesiones pueden estar trabajando en este checkout),
   y `git push casa main` (producción) y `git push github main`. Si tocó
   `pb_hooks/` o `pb_migrations/`, PocketBase del servidor necesita
   `docker compose restart pocketbase` (ver `docs/despliegue.md`); si tocó
   Android, `android/scripts/publicar-beta.sh`.
5. Completar la tarea con lo que cambió y el hash del commit en las notas.

**Frenos:**
- Como mucho **5 elementos por pasada**.
- Con el árbol de trabajo sucio (otra sesión a medias) no se toca nada: se
  apunta en el log y se sale.
- Si un despliegue rompe algo, primero `git revert` y su despliegue; luego
  el test. **Dos reverts seguidos → parar** y crear una tarea en Preguntas
  explicando qué pasa.

**La tarea programada**: Windows Task Scheduler («Paper Notes · trabajar
backlog», cada noche a las 3:30, y al encender si el PC estaba apagado)
corre `backlog/trabajar.ps1`, que lanza `claude -p` con `backlog/PROMPT.md`
y deja el log en `backlog/logs/` (fuera de git; se borran a los 30 días).
A mano: `Start-ScheduledTask -TaskName "Paper Notes · trabajar backlog"`,
o abrir una sesión y decir «trabaja el backlog».
