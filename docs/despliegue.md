# Despliegue

<!-- Sale de CLAUDE.md (que quedó como índice el 22 nov 2026). -->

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
