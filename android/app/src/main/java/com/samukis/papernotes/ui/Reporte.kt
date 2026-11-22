package com.samukis.papernotes.ui

import android.content.Context
import android.content.res.Configuration
import android.os.Build
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.samukis.papernotes.BuildConfig
import com.samukis.papernotes.data.Almacen
import com.samukis.papernotes.data.ErrorApi
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * «Reportar un problema» (el mismo de la web, `pb_public/js/report.js`, con
 * el mismo formato): una tarea en Do, «Backlog Paper Notes» → «Inbox», con
 * la pantalla, la nota abierta (id y título, NUNCA su contenido), la
 * versión, el tema, el teléfono y los últimos errores con hora local.
 *
 * El teléfono no habla con Do: lo manda a `POST /api/report` de su servidor,
 * que lo reenvía (pb_hooks/report.pb.js). Sin red, sin cuenta o con la sesión
 * vencida, el reporte espera en las preferencias y sale al volver la app a
 * la vista (`reintentar`, desde PaperApp): igual que todo en esta app.
 *
 * «Errores» aquí son los que anota la app (`anotar`: respuestas de error del
 * servidor, fallos al fundir) y el último cierre inesperado, que guarda el
 * manejador de `instalar()` y se manda una vez.
 */
object Reporte {
    private const val MAX = 20
    private val errores = ArrayDeque<String>()
    private val hora = SimpleDateFormat("HH:mm:ss", Locale.US)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val json = Json { ignoreUnknownKeys = true }

    private fun prefs(ctx: Context) = ctx.getSharedPreferences("reportes", Context.MODE_PRIVATE)
    private fun archivoCierre(ctx: Context) = File(ctx.filesDir, "ultimo-cierre.txt")

    /** El cierre inesperado se escribe a disco antes de morir: se lee en el siguiente arranque. */
    fun instalar(ctx: Context) {
        val previo = Thread.getDefaultUncaughtExceptionHandler()
        val f = archivoCierre(ctx)
        Thread.setDefaultUncaughtExceptionHandler { t, e ->
            runCatching { f.writeText("${SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(Date())} · hilo ${t.name}\n${e.stackTraceToString().take(3000)}") }
            previo?.uncaughtException(t, e)
        }
    }

    fun anotar(tipo: String, texto: String) {
        synchronized(errores) {
            errores.addLast("[${hora.format(Date())}] $tipo: ${texto.take(600)}")
            while (errores.size > MAX) errores.removeFirst()
        }
    }
    fun cuantos() = synchronized(errores) { minOf(errores.size, 10) }

    /** El texto de las notas de la tarea. El que lo lee es Claude. */
    fun notas(ctx: Context, alm: Almacen, ui: Ui, nota: String): String {
        val out = ArrayList<String>()
        out += "Reporte desde Android · " + SimpleDateFormat("d/M/yyyy, HH:mm:ss", Locale("es", "PE")).format(Date())
        out += ""
        fun add(f: () -> String?) { try { f()?.let { out += it } } catch (e: Exception) { out += "- (no se pudo leer: ${e.message})" } }
        add {
            when (val p = ui.actual) {
                is Pantalla.Lista -> "- Pantalla: Lista de notas · carpeta " + when (val c = ui.carpeta) {
                    null -> "Todo"; "" -> "Notas"; else -> "«" + (alm.datos.carpeta(c)?.name ?: c) + "»"
                } + (ui.etiqueta?.let { " · #$it" } ?: "") + (if (ui.q.isNotEmpty()) " · buscando" else "")
                is Pantalla.Nota -> "- Pantalla: Nota abierta"
                else -> "- Pantalla: " + p.toString().substringAfterLast('.')
            }
        }
        add {
            val id = (ui.pila.lastOrNull { it is Pantalla.Nota } as? Pantalla.Nota)?.id
            val n = id?.let { alm.datos.nota(it) }
            if (n != null) "- Nota abierta: «${n.title.ifEmpty { "sin título" }}» (${n.id})${if (n.trashedAt.isNotEmpty()) " · en la papelera" else ""}" else null
        }
        add { "- Android ${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})" }
        add {
            val oscuro = (ctx.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
            "- Tema: " + (if (oscuro) "oscuro" else "claro") + " (del sistema)"
        }
        add { val m = ctx.resources.displayMetrics; "- Pantalla física: ${m.widthPixels}×${m.heightPixels} @${m.density}x" }
        add { "- Teléfono: ${Build.MANUFACTURER} ${Build.MODEL} · Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})" }
        add { "- Red: " + (if (alm.local) "sin cuenta" else if (alm.vencida) "sesión vencida" else if (alm.sinRed) "sin servidor" else "servidor ok") + " · cola: ${alm.pendientes} pendiente" + (if (alm.pendientes == 1) "" else "s") }
        out += ""
        val errs = synchronized(errores) { errores.toList().takeLast(10) }
        out += if (errs.isEmpty()) "Errores recientes: ninguno" else "Errores recientes (${errs.size}):"
        errs.forEach { out += "- " + it.replace("\n", "\n    ") }
        val cierre = archivoCierre(ctx)
        if (cierre.exists()) runCatching { out += ""; out += "Último cierre inesperado (" + cierre.readText().replace("\n", "\n    ") + ")" }
        if (nota.isNotEmpty()) { out += ""; out += "Nota: $nota" }
        return out.joinToString("\n")
    }

    // ─── la espera ───
    private fun pendientes(ctx: Context): List<JsonObject> =
        runCatching { (json.parseToJsonElement(prefs(ctx).getString("lista", "[]")!!) as JsonArray).map { it.jsonObject } }.getOrElse { emptyList() }
    private fun guardar(ctx: Context, l: List<JsonObject>) { prefs(ctx).edit().putString("lista", JsonArray(l.takeLast(20)).toString()).apply() }
    fun esperando(ctx: Context) = pendientes(ctx).size

    private suspend fun subir(alm: Almacen, r: JsonObject) { alm.api.pedir("POST", "/api/report", r) }

    fun enviar(ctx: Context, alm: Almacen, ui: Ui, nota: String) {
        val limpia = nota.replace(Regex("\\s+"), " ").trim().take(300)
        val r = JsonObject(mapOf("title" to JsonPrimitive(limpia.ifEmpty { "Reporte sin nota" }), "notes" to JsonPrimitive(notas(ctx, alm, ui, limpia))))
        archivoCierre(ctx).delete()   // el cierre va en ESTE reporte; no se repite
        if (alm.local || alm.sesion == null || alm.vencida) {
            guardar(ctx, pendientes(ctx) + r); ui.avisar("Guardado: se enviará cuando haya sesión"); return
        }
        scope.launch {
            try { subir(alm, r); ui.avisar("Reporte enviado a Backlog Paper Notes") }
            catch (e: ErrorApi) {
                guardar(ctx, pendientes(ctx) + r)
                ui.avisar(if (e.status == 0) "Sin servidor: el reporte se enviará al volver" else "No se pudo enviar (${e.message}); se reintentará")
            }
        }
    }

    /** Al volver la app a la vista. Uno que falla frena los siguientes: no tiene sentido insistir. */
    fun reintentar(ctx: Context, alm: Almacen) {
        if (alm.local || alm.sesion == null || alm.vencida) return
        val l = pendientes(ctx)
        if (l.isEmpty()) return
        scope.launch {
            var quedan = pendientes(ctx)
            while (quedan.isNotEmpty()) {
                try { subir(alm, quedan.first()) } catch (e: ErrorApi) { break }
                quedan = quedan.drop(1); guardar(ctx, quedan)
            }
        }
    }
}

/** La hoja de «Reportar un problema»: una línea y Enviar (vacía también vale). */
fun Ui.pedirReporte(ctx: Context, alm: Almacen) {
    val n = Reporte.cuantos(); val esperan = Reporte.esperando(ctx)
    val conNota = ((pila.lastOrNull() as? Pantalla.Nota) != null)
    hoja = {
        var v by remember { mutableStateOf(TextFieldValue("")) }
        val foco = remember { FocusRequester() }
        fun ok() { hoja = null; Reporte.enviar(ctx, alm, this, v.text) }
        Column(Modifier.padding(14.dp)) {
            Texto("Reportar un problema", size = 19.sp, weight = FontWeight.Medium)
            Spacer(Modifier.height(8.dp))
            Texto("Va a Backlog Paper Notes → Inbox con esta pantalla" + (if (conNota) ", el título de la nota abierta (no su contenido)" else "") +
                (if (n > 0) " y $n error${if (n > 1) "es" else ""}" else "") + "." + (if (esperan > 0) " Hay $esperan esperando para enviarse." else ""),
                size = 13.5.sp, color = C.muted, lineHeight = 18.5.sp)
            Spacer(Modifier.height(14.dp))
            Campo(v, { v = it }, "Qué pasó, en una línea", Modifier.focusRequester(foco), alTerminar = ::ok)
            Spacer(Modifier.height(18.dp))
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)) {
                BotonTexto("Cancelar") { hoja = null }
                BotonTexto("Enviar", primario = true, alPulsar = ::ok)
            }
        }
        LaunchedEffect(Unit) { runCatching { foco.requestFocus() } }
    }
}
