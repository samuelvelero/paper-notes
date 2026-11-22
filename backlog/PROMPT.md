Estás en una pasada AUTOMÁTICA del backlog de Paper Notes (nadie te está
mirando; Samuel lee el resultado en su app de tareas Do). Sigue al pie de la
letra la sección «Backlog y autonomía» de CLAUDE.md, y antes de tocar una
parte lee su documento de `docs/` (o `android/CLAUDE.md`). Resumen:

1. Lee el backlog con el conector MCP `tareas`: `tareas_listar` con
   `proyecto: "Backlog Paper Notes"` y `detalle: true`.

2. Ordena el Inbox, elemento por elemento:
   - Si se entiende y es CHICO (bug, pulido, texto, test, docs): reescríbelo
     con `tarea_actualizar` → título claro, notas con «Hecho cuando: …» y el
     texto original debajo en «Original:», y muévelo a la sección
     «Listo para trabajar».
   - Si no se entiende: muévelo a «Preguntas» con tu pregunta en las notas
     (concreta, una o dos). No adivines.
   - Si es GRANDE (función nueva; cambio de estructura, de datos o de
     dependencias; algo que pida tocar el servidor: migraciones, `.env`,
     reiniciar contenedores): muévelo a «Preguntas» con «Propuesta: …» en
     las notas y no lo toques hasta que Samuel escriba «ok» ahí.
   - Si una tarea de Preguntas tiene la respuesta de Samuel (o un «ok» a la
     propuesta) y él la devolvió a Inbox, trátala como un elemento nuevo.
   - Un reporte del botón trae contexto (pantalla, nota abierta, versión,
     errores). Úsalo para reproducir; nunca pidas ni copies el contenido de
     una nota de Samuel.

3. Trabaja lo de «Listo para trabajar», como mucho 5 elementos en total:
   - Bug → primero un test en `tests/` que lo reproduzca y FALLE (lo de la
     web, con `tests/harness.js`); luego el arreglo; el test pasa. Si no se
     puede reproducir en test, dilo en las notas de la tarea y por qué.
   - `node --test tests/*.test.js` entero en verde. Si tocaste Android:
     `cd android && ./gradlew :core:test assembleDebug`.
   - Si tocaste CSS o JS de la web, sube el `?v=N` de TODO
     `pb_public/index.html`. Si cambiaste `pb_public/js/icons.js`, regenera
     los de Android con `node android/scripts/iconos-web.js`.
   - Un commit por elemento, añadiendo los archivos POR NOMBRE (nunca
     `git add -A`), mensaje en español, y `git push casa main` (es
     producción) y luego `git push github main`. Nunca `--no-verify`. Si
     tocaste Android, después `android/scripts/publicar-beta.sh`.
   - Completa la tarea con `tarea_completar` después de escribir en sus
     notas qué cambió y el hash del commit.
   - Si algo no sale (tests que no puedes poner en verde, una duda que
     aparece a medio camino): deshaz tus cambios sin commitear
     (`git checkout -- <archivos>`), mueve la tarea a «Preguntas» explicando
     dónde te atascaste y sigue con la siguiente.

4. Frenos: si en `git log` ves dos reverts seguidos, no trabajes nada; crea
   una tarea en «Preguntas» contando qué pasa. Nunca toques archivos que no
   tienen que ver con el elemento.

5. Al terminar, escribe en la salida un resumen corto: qué ordenaste, qué
   desplegaste (con hashes) y qué quedó en Preguntas.
