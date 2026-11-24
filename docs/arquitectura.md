# Arquitectura

<!-- Sale de CLAUDE.md (que quedó como índice el 22 nov 2026). -->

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
  conflictos, y vacía la papelera. `report.pb.js` (`POST /api/report`) reenvía el
  botón «Reportar un problema» al endpoint de reportes de Do (`DO_REPORT_URL`,
  ver «Backlog y autonomía» en CLAUDE.md). `share.pb.js` sirve las notas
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
  orden en que se cargan: `report.js` (en el `<head>`, antes que todo: registra
  los errores de arranque y es el botón «Reportar un problema»),
  `morphdom.js` y `prosemirror.js` (vendorizados),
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
  carpetas de la barra lateral con `data-drop`, reordenar carpetas arrastrando
  entre hermanas (renumera `folders.order` a «0001», «0002»…) y contraerlas
  (por dispositivo, `notas.collapsed` en localStorage), y el menú contextual propio:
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
