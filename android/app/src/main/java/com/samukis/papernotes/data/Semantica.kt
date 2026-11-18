package com.samukis.papernotes.data

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.util.JsonReader
import android.util.JsonToken
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.samukis.papernotes.core.Busqueda
import com.samukis.papernotes.core.Tokenizer
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.LongBuffer
import java.util.concurrent.Executors
import kotlin.math.sqrt

/**
 * La búsqueda por significado, en el teléfono: lo mismo que
 * pb_public/js/embed-worker.js + search.js de la web.
 *  - multilingual-e5-small cuantizado (ONNX Runtime) y el tokenizador del
 *    núcleo (core/Tokenizer.kt, probado contra la librería de Hugging Face).
 *  - El modelo (~135 MB) se baja UNA vez, de tu servidor (/models/) y si no
 *    responde, de Hugging Face; y solo por Wi-Fi (o red sin medir), salvo que
 *    se pida a mano desde Ajustes.
 *  - Un vector por trozo (core/Busqueda.trozos), guardados en vecs.db con
 *    un hash del texto: solo se recalcula lo que cambió.
 *  - Todo en un hilo propio: ni la interfaz ni el disco de Almacen esperan.
 */
class Semantica(private val ctx: Context, private val alm: Almacen) {
    enum class Estado { APAGADA, ESPERANDO_WIFI, BAJANDO, PREPARANDO, INDEXANDO, LISTA, ERROR }

    private val prefs = ctx.getSharedPreferences("sesion", Context.MODE_PRIVATE)
    private val hilo = Executors.newSingleThreadExecutor().asCoroutineDispatcher()
    private val scope = CoroutineScope(SupervisorJob() + hilo)
    private val dir = File(ctx.filesDir, "modelo/$MODELO")
    private val db = VecDb(ctx)

    var estado by mutableStateOf(Estado.APAGADA); private set
    var bajado by mutableStateOf(0L); private set
    var total by mutableStateOf(0L); private set
    var hechas by mutableStateOf(0); private set
    var porHacer by mutableStateOf(0); private set
    var error by mutableStateOf(""); private set

    private var tok: Tokenizer? = null
    private var env: OrtEnvironment? = null
    private var sesion: OrtSession? = null
    private val vecs = HashMap<String, Pair<String, FloatArray>>()   // id → (hash, trozos × 384)
    private var arranque: Job? = null
    private var indexado: Job? = null

    val activada get() = prefs.getBoolean("semantica", true)
    val lista get() = estado == Estado.LISTA || estado == Estado.INDEXANDO

    fun activar(v: Boolean) {
        prefs.edit().putBoolean("semantica", v).apply()
        if (v) arrancar(forzar = true) else apagar()
    }

    /** `forzar`: bajar aunque sea por datos móviles (lo pidió en Ajustes). */
    fun arrancar(forzar: Boolean = false) {
        if (!activada || arranque?.isActive == true || sesion != null) { if (sesion != null) programar(0); return }
        arranque = scope.launch {
            try {
                error = ""
                if (!archivosListos() && !forzar && redMedida()) { estado = Estado.ESPERANDO_WIFI; return@launch }
                bajar()
                estado = Estado.PREPARANDO
                tok = leerTokenizer(File(dir, ARCHIVOS[0]))
                env = OrtEnvironment.getEnvironment()
                sesion = env!!.createSession(File(dir, ARCHIVOS[1]).path, OrtSession.SessionOptions().apply { setIntraOpNumThreads(2) })
                if (vecs.isEmpty()) vecs.putAll(db.todos())
                estado = Estado.INDEXANDO
                indexar()
            } catch (e: Exception) {
                android.util.Log.w("Paper", "semántica", e)
                error = e.message ?: e.javaClass.simpleName
                estado = Estado.ERROR
            }
        }
    }
    private fun apagar() {
        arranque?.cancel(); indexado?.cancel()
        scope.launch { runCatching { sesion?.close() }; sesion = null; estado = Estado.APAGADA }
    }

    private fun redMedida(): Boolean = runCatching {
        val cm = ctx.getSystemService(ConnectivityManager::class.java)
        val caps = cm.getNetworkCapabilities(cm.activeNetwork) ?: return true
        !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
    }.getOrDefault(true)

    // ─── bajar el modelo ───
    private fun valido(f: File, i: Int): Boolean {
        if (!f.exists()) return false
        val primero = f.inputStream().use { it.read() }
        return if (i == 0) f.length() > 1000 && primero == '{'.code else f.length() > 1_000_000 && primero != '<'.code
    }
    private fun archivosListos() = ARCHIVOS.indices.all { valido(File(dir, ARCHIVOS[it]), it) }
    private fun bajar() {
        dir.mkdirs(); File(dir, "onnx").mkdirs()
        for ((i, nombre) in ARCHIVOS.withIndex()) {
            val f = File(dir, nombre)
            if (valido(f, i)) continue
            estado = Estado.BAJANDO
            val fuentes = listOfNotNull(alm.sesion?.base?.let { "$it/models/$MODELO/$nombre" }, "$HF/$nombre")
            var ok = false
            for (u in fuentes) if (runCatching { descargar(u, f) }.isSuccess && valido(f, i)) { ok = true; break }
            if (!ok) throw IllegalStateException("no pude bajar el modelo (ni de tu servidor ni de Hugging Face)")
        }
    }
    private fun descargar(url: String, destino: File) {
        val c = URL(url).openConnection() as HttpURLConnection
        try {
            c.connectTimeout = 15_000; c.readTimeout = 60_000
            if (c.responseCode !in 200..299) error("HTTP ${c.responseCode}")
            total = c.contentLengthLong.coerceAtLeast(0); bajado = 0
            val tmp = File(destino.path + ".part")
            c.inputStream.use { i -> tmp.outputStream().use { o ->
                val buf = ByteArray(1 shl 16)
                while (true) { val n = i.read(buf); if (n < 0) break; o.write(buf, 0, n); bajado += n }
            } }
            if (!tmp.renameTo(destino)) error("no pude guardar ${destino.name}")
        } finally { c.disconnect() }
    }

    /** Del tokenizer.json (17 MB) solo hace falta el charsmap, el vocabulario y
     *  los especiales: se lee en flujo, sin armar el árbol entero. */
    private fun leerTokenizer(f: File): Tokenizer {
        var charsmap = ""; var unk = 3
        val vocab = ArrayList<Pair<String, Double>>(250_100); val esp = HashSet<Int>()
        JsonReader(f.bufferedReader(Charsets.UTF_8)).use { r ->
            r.beginObject()
            while (r.hasNext()) when (r.nextName()) {
                "added_tokens" -> { r.beginArray(); while (r.hasNext()) { r.beginObject(); while (r.hasNext()) if (r.nextName() == "id") esp += r.nextInt() else r.skipValue(); r.endObject() }; r.endArray() }
                "normalizer" -> {
                    r.beginObject()
                    while (r.hasNext()) if (r.nextName() == "normalizers") {
                        r.beginArray()
                        while (r.hasNext()) {
                            r.beginObject(); var cm: String? = null
                            while (r.hasNext()) if (r.nextName() == "precompiled_charsmap") cm = r.nextString() else r.skipValue()
                            r.endObject(); if (cm != null) charsmap = cm
                        }
                        r.endArray()
                    } else r.skipValue()
                    r.endObject()
                }
                "model" -> {
                    r.beginObject()
                    while (r.hasNext()) when (r.nextName()) {
                        "unk_id" -> unk = r.nextInt()
                        "vocab" -> { r.beginArray(); while (r.hasNext()) { r.beginArray(); val p = r.nextString(); val s = r.nextDouble(); r.endArray(); vocab += p to s }; r.endArray() }
                        else -> r.skipValue()
                    }
                    r.endObject()
                }
                else -> if (r.peek() == JsonToken.NULL) r.nextNull() else r.skipValue()
            }
            r.endObject()
        }
        if (charsmap.isEmpty() || vocab.isEmpty()) error("tokenizer.json incompleto")
        return Tokenizer(charsmap, vocab, unk, esp)
    }

    // ─── vectores ───
    private fun vector(texto: String): FloatArray {
        val ids = tok!!.codificar(texto, 512); val n = ids.size
        val e = env!!; val s = sesion!!
        fun t(f: (Int) -> Long) = OnnxTensor.createTensor(e, LongBuffer.wrap(LongArray(n, f)), longArrayOf(1, n.toLong()))
        val entradas = HashMap<String, OnnxTensor>()
        entradas["input_ids"] = t { ids[it].toLong() }
        entradas["attention_mask"] = t { 1L }
        if ("token_type_ids" in s.inputNames) entradas["token_type_ids"] = t { 0L }
        try {
            s.run(entradas).use { r ->
                @Suppress("UNCHECKED_CAST")
                val h = (r[0].value as Array<Array<FloatArray>>)[0]
                val v = FloatArray(DIM)
                for (fila in h) for (k in 0 until DIM) v[k] += fila[k]
                var norma = 0f; for (x in v) norma += x * x
                norma = sqrt(norma).takeIf { it > 0 } ?: 1f
                for (k in 0 until DIM) v[k] /= norma
                return v
            }
        } finally { entradas.values.forEach { it.close() } }
    }

    /** Tras cada cambio de datos (lo llama Almacen): reindexa en unos segundos. */
    fun programar(ms: Long = 3000) {
        if (sesion == null) return
        indexado?.cancel()
        indexado = scope.launch { delay(ms); indexar() }
    }
    private suspend fun indexar() {
        if (sesion == null) return
        val notas = withContext(kotlinx.coroutines.Dispatchers.Main) { alm.datos.notas }
        val ids = notas.mapTo(HashSet()) { it.id }
        val idas = vecs.keys.filter { it !in ids }
        idas.forEach { vecs.remove(it) }; db.quitar(idas)
        val faltan = notas.filter { vecs[it.id]?.first != Busqueda.hash(it.title + "\n" + it.plain) }
        porHacer = faltan.size; hechas = 0
        if (faltan.isNotEmpty()) estado = Estado.INDEXANDO
        for (n in faltan) {
            val h = Busqueda.hash(n.title + "\n" + n.plain)
            val trozos = Busqueda.trozos(n.title, n.plain)
            val v = FloatArray(trozos.size * DIM)
            trozos.forEachIndexed { i, t -> vector("passage: $t").copyInto(v, i * DIM) }
            vecs[n.id] = h to v; db.poner(n.id, h, v)
            hechas++
        }
        estado = Estado.LISTA
    }

    /** Ids por cercanía a `q` dentro de `arr`: los que se despegan del resto
     *  (z ≥ 2,2), como la web. Vacío si el modelo no está. */
    suspend fun cercanas(q: String, arr: List<Nota>): List<String> = withContext(hilo) {
        if (sesion == null) return@withContext emptyList()
        val qv = vector("query: $q")
        val out = ArrayList<Pair<String, Float>>()
        for (n in arr) {
            val v = vecs[n.id]?.second ?: continue
            if (v.isEmpty()) continue
            var mejor = -1f
            var o = 0
            while (o < v.size) { var d = 0f; for (k in 0 until DIM) d += v[o + k] * qv[k]; if (d > mejor) mejor = d; o += DIM }
            out += n.id to mejor
        }
        out.sortByDescending { it.second }
        if (out.size < 8) return@withContext out.take(2).map { it.first }
        val media = out.sumOf { it.second.toDouble() } / out.size
        val sd = sqrt(out.sumOf { (it.second - media) * (it.second - media) } / out.size).takeIf { it > 0 } ?: 1.0
        out.filter { (it.second - media) / sd >= Z }.take(20).map { it.first }
    }

    fun etiqueta(): String = when {
        !activada -> "Apagada"
        estado == Estado.ESPERANDO_WIFI -> "Esperando Wi-Fi para bajar el modelo (~135 MB). Toca para bajarlo ya."
        estado == Estado.BAJANDO -> if (total > 0) "Bajando el modelo: ${bajado / 1_048_576} de ${total / 1_048_576} MB" else "Bajando el modelo…"
        estado == Estado.PREPARANDO -> "Preparando el modelo…"
        estado == Estado.INDEXANDO && porHacer > 0 -> "Leyendo notas: $hechas de $porHacer"
        estado == Estado.LISTA || estado == Estado.INDEXANDO -> "Lista"
        estado == Estado.ERROR -> "No disponible: $error. Toca para reintentar."
        else -> "Esperando…"
    }

    companion object {
        const val MODELO = "multilingual-e5-small"
        const val HF = "https://huggingface.co/Xenova/multilingual-e5-small/resolve/main"
        val ARCHIVOS = listOf("tokenizer.json", "onnx/model_quantized.onnx")
        const val DIM = 384
        const val Z = 2.2
    }
}

/** vecs(id, h, v): el hash del texto y los vectores en float32 little-endian. */
private class VecDb(ctx: Context) : SQLiteOpenHelper(ctx, "vecs.db", null, 1) {
    override fun onCreate(db: SQLiteDatabase) { db.execSQL("CREATE TABLE vecs (id TEXT PRIMARY KEY, h TEXT NOT NULL, v BLOB NOT NULL)") }
    override fun onUpgrade(db: SQLiteDatabase, old: Int, new: Int) {}
    fun todos(): Map<String, Pair<String, FloatArray>> {
        val out = HashMap<String, Pair<String, FloatArray>>()
        readableDatabase.rawQuery("SELECT id, h, v FROM vecs", null).use { c ->
            while (c.moveToNext()) {
                val b = ByteBuffer.wrap(c.getBlob(2)).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer()
                out[c.getString(0)] = c.getString(1) to FloatArray(b.remaining()).also { b.get(it) }
            }
        }
        return out
    }
    fun poner(id: String, h: String, v: FloatArray) {
        val b = ByteBuffer.allocate(v.size * 4).order(ByteOrder.LITTLE_ENDIAN); b.asFloatBuffer().put(v)
        writableDatabase.insertWithOnConflict("vecs", null, ContentValues().apply { put("id", id); put("h", h); put("v", b.array()) }, SQLiteDatabase.CONFLICT_REPLACE)
    }
    fun quitar(ids: List<String>) { if (ids.isEmpty()) return; val db = writableDatabase; db.beginTransaction(); try { ids.forEach { db.delete("vecs", "id = ?", arrayOf(it)) }; db.setTransactionSuccessful() } finally { db.endTransaction() } }
}
