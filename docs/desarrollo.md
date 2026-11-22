# Desarrollo local, pruebas e importadores

<!-- Sale de CLAUDE.md (que quedó como índice el 22 nov 2026). -->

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

`harness.js` carga los scripts reales de la web (report, md, icons, state,
searchcore, search, idb, toast, sync, render, actions) en un `node:vm` con un
DOM de decorado, un IndexedDB en memoria que serializa las transacciones como
el de verdad, `fetch` de mentira (`app.server`) y timers que se disparan a
mano (`app.timers()`). El editor es de mentira (`app.editor.type(md)`); su
viaje Markdown ↔ ProseMirror lo cubre `mdpm.test.js`. `flujo.test.js` usa el
harness para crear, editar, mover, papelera, borrar y subir la cola;
`reporte.test.js`, para el botón de reporte.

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
