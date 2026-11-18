# samukis-notes — contexto del proyecto

App de notas personal al estilo **Apple Notes**: self-hosted, sin servidores de
terceros para sincronizar, **offline-first de verdad** (la web y Android
funcionan sin servidor, búsqueda incluida, y sincronizan al volver a
encontrarlo), con búsqueda muy rápida (léxica y semántica, en el dispositivo)
y un conector MCP para que Claude lea y escriba notas. Hermana de la app de tareas
(estilo Things 3) y hereda su fórmula a propósito: PocketBase + Caddy + túnel
de Cloudflare en un servidor de casa, PWA vanilla local-first, MCP en Node sin
dependencias, y una app nativa de Android ("Notas") cuando la web esté madura.

Habla con Samuel en **español**, casual pero técnico. Valora honestidad sobre
limitaciones y decisiones ya tomadas (no las reabras sin razón). El plan
completo, con fases y criterios de "hecho", está en `PLAN.md`.

**El repo es público.** Nada de secretos, IPs de la tailnet, alias SSH ni
rutas del servidor en archivos versionados. Los secretos viven en el `.env`
del servidor (ignorado); los datos del despliegue, fuera del repo.

## Stack

- **Backend**: PocketBase v0.39.6 (binario Go, SQLite embebido), fijado en
  `pocketbase/Dockerfile`. Sirve API REST, realtime (SSE) y la PWA estática
  (`pb_public/`) desde el mismo origen. Con `--migrationsDir pb_migrations`
  y `--hooksDir pb_hooks`.
- **Esquema**: `pb_migrations/` es la fuente de verdad. **No se crean ni
  editan colecciones a mano en el panel**: se escribe una migración nueva
  (`<timestamp>_<nombre>.js`), se prueba en local y se despliega.
- **Hooks** (`pb_hooks/`, JS sobre goja): `notes.pb.js` pone el dueño,
  deriva `title`/`plain`/`tags`/`links` del `body`, lleva `version` y
  conflictos, y vacía la papelera. `share.pb.js` sirve las notas
  compartidas: `/shared/<token>` (página `pb_public/shared.html` +
  `js/shared.js`, sin login ni SW) y `/api/shared/<token>` (título, cuerpo,
  URLs de sus imágenes; nada si está en la papelera). Lo compartido entre handlers va en
  `notes_lib.js` porque **cada handler corre en un runtime aparte y no ve
  las funciones del nivel superior del archivo**.
- **Caddy** (`caddy/Caddyfile`): comprime, pone `Cache-Control` y separa las
  dos entradas: `:8093` (tailnet/LAN, todo abierto) y `:8094` (pública, solo
  `127.0.0.1`, con el panel, el login de superusuario y el registro cerrados).
  Sirve también `/models/` desde `data/modelos` (el modelo de la búsqueda
  por significado; se llena con `scripts/modelos.sh`).
  La pública la recoge un cloudflared que corre en el host y la publica como
  `notes.samukis.xyz`. Nunca comprimir `text/event-stream` (mata el SSE).
- **Web** (`pb_public/`): HTML+CSS+JS vanilla, cero frameworks, cero build,
  local-first (IndexedDB + cola de sync + SSE), como tareas. Archivos, en el
  orden en que se cargan: `morphdom.js` y `prosemirror.js` (vendorizados),
  `md.js` (derivados), `mdpm.js` (Markdown ↔ documento ProseMirror, con el
  esquema del dialecto), `icons.js`, `state.js` (arrays, consultas, ajustes),
  `searchcore.js` (búsqueda léxica pura, compartida con el MCP), `search.js`
  (la búsqueda del dispositivo y la semántica `Sem`), `idb.js`, `toast.js`,
  `sync.js` (PBC, `Net`/`connect`: buscar el servidor y ponerse al día, cola
  con `base_version`, imágenes en caché, realtime, barra de red), `editor.js` (la única pieza que sabe de
  ProseMirror: `editorOpen/editorMarkdown/editorSet/editorCmd/editorState`),
  `render.js` (HTML de cada vista + `paint()` con morph), `actions.js`
  (handler delegado `data-act`, autoguardado con debounce de 800 ms y
  guardado inmediato al salir, menús, modales, arrastrar tarjetas a las
  carpetas de la barra lateral con `data-drop`, y el menú contextual propio:
  clic derecho = menú de la app; Shift+clic derecho y los campos de texto
  dejan el del navegador), `boot.js`.
  Con una nota abierta `paint()` NO repinta `#content` (ahí vive el editor).
  **Sin servidor**: arranca de IndexedDB y nunca espera a la red; `connect()`
  lo busca con espera creciente y, al encontrarlo, renueva la sesión, sube
  la cola, baja todo y vuelve el realtime (también tras un corte del SSE).
  **Nada se baja sin `auth-refresh` ok**: con un token vencido PocketBase
  trata al cliente como invitado y los listados salen vacíos. Sesión
  vencida = la app sigue y la barra ofrece entrar. **Sin cuenta**
  (`notas.mode=local`): la cola crece sin subir y sube entera al conectar
  una cuenta. Las imágenes subidas las guarda el SW en `notas-imagenes`.
  **ProseMirror** se reconstruye con `scripts/vendor-prosemirror.sh`
  (esbuild, IIFE global `PM`); es la única vendorización con build.
  **UI: la de Notas de HyperOS**, documentada en `docs/ui-hyperos.md` (tokens,
  pantallas, barra de edición). Sin pestaña de tareas, sin asistente de IA en
  el editor; fondos de nota "estilizados" en v2 (`notes.theme`, aún sin campo).
  Las `#etiquetas` y los `[[enlaces]]` son texto decorado en el editor, no
  nodos. Las reglas de entrada convierten `# `, `- `, `1. `, `[] `, `> `,
  ```` ``` ````, `---`, `**x**`, `~~x~~`, `++x++` y `` `x` `` al teclear.
- **Búsqueda** (en cada dispositivo; el servicio `buscador` del servidor se
  retiró el 17 nov 2026: su modelo de ~900 MB tumbaba la laptop de 1.8 GB).
  Tres listas fundidas con RRF (k=60): palabras (prefijos, sin tildes,
  título ×3), trigramas (errores de escritura) y significado. Lo léxico es
  `pb_public/js/searchcore.js` (web y MCP) y `android/core/Busqueda.kt`
  (calco, casos de oro). La semántica: **multilingual-e5-small** cuantizado
  (ONNX, 384 dim, "query: "/"passage: ", media + norma), un vector por trozo
  de ~700 caracteres (máx. 30 por nota), solo se recalcula lo que cambió
  (hash FNV del texto). Se queda lo que se DESPEGA para esa pregunta
  (z ≥ 2,2): e5 aprieta los cosenos y un umbral fijo no sirve. En la web va
  en un worker (`embed-worker.js` + ONNX Runtime Web 1.31.1 vendorizado en
  `js/ort/`, un hilo) con `tokenizer.js`, un tokenizador XLM-R propio
  (Precompiled + Metaspace + Unigram) que da los mismos ids que la librería
  de Hugging Face; en Android, `core/Tokenizer.kt` (su calco) y ONNX Runtime.
  El modelo (`tokenizer.json` + `onnx/model_quantized.onnx`, ~135 MB) se
  baja una vez: de `/models/` del propio servidor y si no, de Hugging Face
  (`Xenova/multilingual-e5-small`); se valida lo que llega (PocketBase
  responde 200 con su index.html a cualquier ruta). Cambiar de modelo =
  otra carpeta en `/models/` y recalcular vectores.
- **MCP** (`mcp/server.js`): un archivo, sin dependencias, modo stdio y modo
  HTTP tras `/mcp/<MCP_PATH_TOKEN>` (servicio `mcp`, Caddy lo enruta en las
  dos entradas). Siete herramientas en español (`notas_buscar`, `nota_leer`,
  `nota_crear`, `nota_agregar`, `nota_actualizar`, `notas_recientes`,
  `carpetas_listar`). Se autentica como usuario de `users` con
  `MCP_NOTAS_EMAIL`/`MCP_NOTAS_PASSWORD`; busca con `searchcore.js` (palabras
  + trigramas) sobre los textos de todas las notas: sin significado, que vive
  en los dispositivos. Lee antes de
  escribir (`base_version`), solo manda `body`, nunca borra: `papelera: true`
  como máximo. Las carpetas deben existir (`crear_carpeta: true` para crear).
  Contrato en `mcp/README.md`.
- **Android** (`android/`, Fase 5): Kotlin + Compose (solo `foundation`),
  SQLite a pelo, offline-first. Tiles de ajustes rápidos, «Compartir a Paper
  Notes», widgets. Su contexto propio está en `android/CLAUDE.md`. El APK
  público trae el servidor vacío; las releases van con etiqueta `android-v*`.

## Modelo de datos (resumen; el detalle en la migración)

- `users` (auth de PocketBase): la app se autentica aquí, **nunca con
  `_superusers`** (se saltan todas las API Rules). `createRule = null`: las
  cuentas las crea el superusuario. `settings` (json) guarda los ajustes.
- Todas las colecciones de datos llevan `owner` y reglas
  `owner = @request.auth.id`. La de creación acepta `owner` ausente (el hook
  lo pone) o igual al propio usuario: PocketBase comprueba la regla **en seco
  antes de los hooks**, así que no puede exigir un campo que el hook pondrá.
- `notes.body` es Markdown y es lo único que escribe el cliente. `title`,
  `plain`, `tags`, `links` son derivados por `pb_public/js/md.js` (el mismo
  archivo en web, hooks y MCP) en hooks de modelo: lo que mande el cliente en
  esos campos se ignora.
- Versionado: el cliente manda `base_version` al editar `body`. Si es menor
  que la del servidor, gana la que llega, la anterior va a `note_versions`
  (`reason=conflict`) y la respuesta lleva `X-Note-Conflict: <versión>`.
  Cambios que no tocan `body` (mover, fijar, papelera) no suben `version`.
- Papelera: `trashed_at`; el cron `papelera` borra de verdad a los 30 días.
- Compartir: `notes.share` = token aleatorio (128 bits, base64url) que pone
  el cliente; vacío = no compartida. La nota se lee sin cuenta en
  `notes.samukis.xyz/shared/<token>`. No sube `version`.
- Párrafos vacíos: en el Markdown, cada línea vacía que el usuario deja con
  Enter son dos líneas en blanco de más (`mdpm.js`); así sobreviven al
  guardar. Una sola línea en blanco sigue siendo la separación normal.
- `folders.parent` es autorreferencia (carpetas anidadas, cascada al borrar).
- `attachments.kind = ink` queda reservado para trazos de lápiz.

### Dialecto Markdown

```
# Título   ## Subtítulo   ### Encabezado
**negrita** *cursiva* ~~tachado~~ ++subrayado++ `código`
- viñeta   1. numerada   - [ ] por hacer   - [x] hecho
> cita   ```bloque```   ---   ![alt](attachments/<id>)   [[otra nota]]   #etiqueta
```

El título NO es un slot: es la primera línea si lleva formato `# `. Una nota
puede empezar por cuerpo; `title` se deriva igual para listas y búsqueda.

## Desarrollo local

Sin Docker: un binario de PocketBase 0.39.6 fuera del repo y

```bash
pocketbase serve --http=127.0.0.1:8790 --dir <carpeta-de-datos> --publicDir pb_public --hooksDir pb_hooks --migrationsDir pb_migrations
```

En Windows PocketBase **no se reinicia solo** al cambiar un hook: hay que
pararlo y arrancarlo. Las migraciones ya aplicadas no se vuelven a aplicar:
para probar un cambio de esquema, carpeta de datos nueva.

Pruebas (sin npm):

```bash
node --test tests/*.test.js
```

```bash
PB_URL=http://127.0.0.1:8790 PB_ADMIN_EMAIL=… PB_ADMIN_PASSWORD=… node tests/api-smoke.mjs
```

`mdpm.test.js` carga el ProseMirror vendorizado en un `vm` y hace el viaje
Markdown → doc → Markdown con el esquema real. Para probar la web a mano:
PocketBase local (arriba), un usuario de prueba creado por la API y el
navegador en `http://127.0.0.1:8790`. El modelo semántico baja de Hugging
Face (en local no hay `/models/`). El panel del navegador de la app de
escritorio no registra service workers en `127.0.0.1`: para probar el modo
sin servidor, un Chrome aparte (puppeteer-core) contra el PocketBase local,
apagándolo y encendiéndolo.

`api-smoke.mjs` crea dos usuarios ficticios, verifica dueño, derivados,
versiones, conflicto, aislamiento entre usuarios, carpetas y papelera, y los
borra. Vale contra el servidor real. `mcp-smoke.mjs` arranca `mcp/server.js` por stdio con un usuario
ficticio y recorre las siete herramientas contra ese mismo servidor.

## Importadores (`importers/`)

- **iCloud Notes**: dos scripts para la consola del navegador con la sesión
  abierta en icloud.com/notes (la CSP de iCloud no deja hablar con localhost,
  así que cada uno descarga un archivo) y uno de Node. `icloud-extract.js`
  saca el texto con formato de cada nota (`getTopoText()`) más carpetas y
  etiquetas (`maps.json`); `icloud-adjuntos-extract.js` recorre la zona
  "Notes" de CloudKit con el `CloudKit` JS de la página y empaqueta fotos,
  dibujos, vistas previas y URLs en `icloud-adjuntos.bin`, que
  `icloud-adjuntos.mjs` desempaqueta en `adjuntos/`. `icloud.mjs <notas>`
  convierte al dialecto, crea carpetas anidadas, sube las imágenes a
  `attachments` y enlaza `![nombre](attachments/<id>)`; es idempotente
  (`imported_from = icloud:<id>`, `adjuntos/subidos.json`). Se autentica como
  usuario (`NOTAS_EMAIL`/`NOTAS_PASSWORD`) o como superusuario fijando el dueño
  (`NOTAS_ADMIN_*` + `NOTAS_OWNER`). `--dry` enseña el Markdown sin subir.
- **Obsidian**: `obsidian.mjs <bóveda>` recorre los `.md` (salta carpetas
  con punto, las de `--excluir` y las notas vacías), quita el frontmatter
  (sus `tags` pasan a `#etiquetas`), recorta las carpetas a `--niveles`
  (2) tras quitar los prefijos de `--quitar`, sube las imágenes de `![[…]]`
  y `![](…)` a `attachments` y reescribe los `[[enlaces]]` al título nuevo
  (`index.md` toma el nombre de su carpeta). Idempotente con
  `imported_from = obsidian:<ruta>` (ignora las de la papelera) y
  `--estado` para las imágenes subidas. Mismas credenciales que iCloud.
  Cada nota nueva se indexa luego en cada dispositivo, no en el servidor.

## Despliegue

Como tareas: un remoto `casa` apunta a un repo bare en el servidor cuyo
`post-receive` hace `git reset --hard` sobre el working tree. `git push casa
main` **es producción en el acto**, por eso el pre-push (`git config
core.hooksPath scripts/hooks`) comprueba sintaxis y tests antes.

En el servidor: `docker compose up -d --build`. Un cambio en `pb_hooks/` o
`pb_migrations/` se recoge al reiniciar PocketBase (`docker compose restart
pocketbase`); uno en `pb_public/` no necesita nada. Backup = la carpeta
`data/pb_data`. El modelo de la búsqueda por significado se baja una vez con
`sh scripts/modelos.sh` (a `data/modelos`, que Caddy sirve en `/models/`).
Al retirar un servicio del compose: `docker compose up -d --remove-orphans`.

## Convenciones

- Cero dependencias de build. Lo externo se vendoriza en un archivo y se
  documenta aquí.
- Assets con `?v=N` en `index.html`; subirlo al editar js/css (Caddy los
  cachea un año).
- Comentarios en español que explican el porqué, no el qué.
- Cada handler de hook hace su `require` dentro.
- Nada se borra desde el MCP: como máximo, a papelera.
