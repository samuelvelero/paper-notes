package com.samukis.papernotes

import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import com.samukis.papernotes.core.Busqueda
import com.samukis.papernotes.data.Nota
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import java.time.LocalDateTime
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

/**
 * Las notas para un buscador de fuera (un fork de Quick Search).
 * Solo lectura y solo para apps firmadas con la misma llave: el permiso
 * `LEER_NOTAS` es de firma (ver el manifiesto).
 *
 *  - `content://com.samukis.papernotes.search/search?q=<texto>&limit=<n>`:
 *    la misma búsqueda léxica que la lista (palabras + trigramas, sin la de
 *    significado para que conteste al instante), ya ordenada.
 *  - `content://com.samukis.papernotes.search/items?keys=note:<id>,...`:
 *    esas notas en ese orden (las fijadas en el inicio del buscador).
 *  - `content://com.samukis.papernotes.search/recent?limit=<n>`: las últimas
 *    editadas.
 *
 * Columnas: kind ("note"), id, title, subtitle (fragmento), updated_at (ms).
 * Abrir una: `papernotes://note/<id>`. Es el mismo contrato que Quick Search
 * ya habla con la app Noted, para que el lado del buscador cambie poco.
 */
class Buscador : ContentProvider() {
    override fun onCreate() = true

    override fun query(uri: Uri, projection: Array<out String>?, selection: String?, selectionArgs: Array<out String>?, sortOrder: String?): Cursor {
        val cursor = MatrixCursor(COLUMNAS)
        val ctx = context ?: return cursor
        val alm = ctx.app.alm
        /* La primera vez el proceso puede estar arrancando: espera a SQLite. */
        runBlocking { withTimeoutOrNull(3000) { alm.cargado.await() } }
        val activas = alm.datos.activas
        val limite = uri.getQueryParameter("limit")?.toIntOrNull()?.coerceIn(1, 100) ?: 20
        val (notas, toks) = when (uri.pathSegments.firstOrNull()) {
            "search" -> {
                val q = uri.getQueryParameter("q").orEmpty().trim()
                val porId = activas.associateBy { it.id }
                Busqueda.fundir(activas, q).take(limite).mapNotNull { porId[it.first] } to Busqueda.tokens(q)
            }
            "items" -> {
                val porId = activas.associateBy { it.id }
                uri.getQueryParameter("keys").orEmpty().split(',')
                    .mapNotNull { k -> k.trim().takeIf { it.startsWith("note:") }?.let { porId[it.removePrefix("note:")] } } to emptyList()
            }
            "recent" -> activas.sortedByDescending { it.updated }.take(limite) to emptyList()
            else -> return cursor
        }
        for (n in notas) cursor.addRow(fila(n, toks))
        return cursor
    }

    private fun fila(n: Nota, toks: List<String>): Array<Any?> = arrayOf(
        "note",
        n.id,
        n.title.ifBlank { "Sin título" },
        Busqueda.fragmento(n.title, n.plain, toks).takeIf { it.isNotBlank() },
        milis(n.updated),
    )

    private fun milis(pb: String): Long = runCatching {
        LocalDateTime.parse(pb.take(23), PB).toInstant(ZoneOffset.UTC).toEpochMilli()
    }.getOrDefault(0L)

    override fun getType(uri: Uri): String? = null
    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?) = 0
    override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?) = 0

    private companion object {
        val COLUMNAS = arrayOf("kind", "id", "title", "subtitle", "updated_at")
        val PB: DateTimeFormatter = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss.SSS")
    }
}
