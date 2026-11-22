# Modelo de datos y dialecto

<!-- Sale de CLAUDE.md (que quedó como índice el 22 nov 2026). -->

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
