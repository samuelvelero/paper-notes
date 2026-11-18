package com.samukis.papernotes.core

import java.text.Normalizer

/**
 * La búsqueda léxica: calco de `pb_public/js/searchcore.js` (que comparten
 * la web y el MCP), probado contra los mismos casos de oro
 * (android/scripts/oro-busqueda.js → golden/busqueda.json).
 *  - palabras: todas deben aparecer en el título o el cuerpo, sin tildes;
 *    título ×3 y principio de palabra ×2;
 *  - trigramas: tolerancia a errores ("reunon" ~ "reunion");
 *  - RRF (k=60): palabras 1, trigramas 0,8, significado 1.
 * Ojo con lo que en JS es implícito: los índices son de UTF-16 (como
 * String de Kotlin) y `trim()`/`\s` de JS incluyen espacios que
 * `isWhitespace` no (el NBSP), así que aquí van a mano.
 */
object Busqueda {
    const val RRF_K = 60
    const val CAND = 60
    const val CHUNK = 700
    const val OVERLAP = 120
    const val MAX_CHUNKS = 30
    val PESO = mapOf("word" to 1.0, "tri" to 0.8, "vec" to 1.0)

    /** Lo que busca: id, título, texto plano y fecha (para desempatar). */
    interface Doc { val id: String; val title: String; val plain: String; val updated: String }

    fun fold(s: String?): String {
        if (s.isNullOrEmpty()) return ""
        val d = Normalizer.normalize(s.lowercase(), Normalizer.Form.NFD)
        val b = StringBuilder(d.length)
        for (c in d) if (c !in '̀'..'ͯ') b.append(c)
        return b.toString()
    }

    private fun esPalabra(cp: Int) = Character.isLetter(cp) || Character.getType(cp).let { it == Character.DECIMAL_DIGIT_NUMBER.toInt() || it == Character.LETTER_NUMBER.toInt() || it == Character.OTHER_NUMBER.toInt() }
    private fun esPalabraEn(s: String, i: Int) = esPalabra(s[i].code)

    /** /[\p{L}\p{N}]+/gu */
    fun palabras(s: String): List<String> {
        val out = ArrayList<String>()
        var i = 0
        while (i < s.length) {
            val cp = s.codePointAt(i)
            if (esPalabra(cp)) {
                val ini = i
                while (i < s.length && esPalabra(s.codePointAt(i))) i += Character.charCount(s.codePointAt(i))
                out += s.substring(ini, i)
            } else i += Character.charCount(cp)
        }
        return out
    }
    fun tokens(q: String) = palabras(fold(q))
    fun trigramas(t: String): List<String> = if (t.length < 3) emptyList() else (0..t.length - 3).map { t.substring(it, it + 3) }

    /** FNV-1a sobre UTF-16, en base 36: ¿cambió el texto desde el último vector? */
    fun hash(s: String): String {
        var h = 0x811c9dc5.toInt()
        for (c in s) { h = h xor c.code; h *= 0x01000193 }
        return (h.toLong() and 0xffffffffL).toString(36)
    }

    private class Plegado(val k: String, val t: String, val p: String) { var gramas: HashSet<String>? = null }
    private val cache = HashMap<String, Plegado>()
    @Synchronized private fun plegado(n: Doc): Plegado {
        val k = n.updated + "|" + n.title.length + "|" + n.plain.length
        val f = cache[n.id]
        return if (f != null && f.k == k) f else Plegado(k, fold(n.title), fold(n.plain)).also { cache[n.id] = it }
    }
    @Synchronized private fun gramas(n: Doc): HashSet<String> {
        val f = plegado(n)
        return f.gramas ?: HashSet<String>().also { g -> for (w in palabras(f.t + " " + f.p)) g.addAll(trigramas(w)); f.gramas = g }
    }

    fun <T : Doc> palabrasRank(arr: List<T>, toks: List<String>): List<T> {
        if (toks.isEmpty()) return emptyList()
        val out = ArrayList<Pair<T, Int>>()
        for (n in arr) {
            val f = plegado(n)
            var score = 0; var ok = true
            for (w in toks) {
                val it = f.t.indexOf(w); val ip = f.p.indexOf(w)
                if (it < 0 && ip < 0) { ok = false; break }
                if (it >= 0) score += if (it == 0 || !esPalabraEn(f.t, it - 1)) 6 else 3
                if (ip >= 0) score += if (ip == 0 || !esPalabraEn(f.p, ip - 1)) 2 else 1
            }
            if (ok) out += n to score
        }
        return out.sortedWith(compareByDescending<Pair<T, Int>> { it.second }.thenByDescending { it.first.updated }).map { it.first }
    }

    fun <T : Doc> trigramasRank(arr: List<T>, toks: List<String>): List<T> {
        val terms = toks.filter { it.length >= 3 }.map(::trigramas)
        if (terms.isEmpty()) return emptyList()
        val out = ArrayList<Pair<T, Double>>()
        for (n in arr) {
            val g = gramas(n)
            var s = 0.0
            for (gs in terms) { val r = gs.count { it in g }.toDouble() / gs.size; if (r >= 0.5) s += r }
            if (s > 0) out += n to s
        }
        /* sortedByDescending es estable, como Array.sort de JS */
        return out.sortedByDescending { it.second }.take(CAND).map { it.first }
    }

    /** [(vista, ids)] → [(id, puntaje)] de mayor a menor. */
    fun rrf(listas: List<Pair<String, List<String>>>): List<Pair<String, Double>> {
        val score = LinkedHashMap<String, Double>()
        for ((vista, ids) in listas) ids.take(CAND).forEachIndexed { r, id -> score[id] = (score[id] ?: 0.0) + PESO.getValue(vista) / (RRF_K + r + 1) }
        return score.entries.sortedByDescending { it.value }.map { it.key to it.value }
    }

    /** Mientras se escribe: palabras; si no hay nada, trigramas. */
    fun <T : Doc> enVivo(arr: List<T>, q: String): List<T> {
        val toks = tokens(q)
        if (toks.isEmpty()) return arr
        val exactas = palabrasRank(arr, toks)
        return exactas.ifEmpty { trigramasRank(arr, toks) }
    }

    /** Las dos léxicas fundidas, más la semántica si se da (ids ya ordenados). */
    fun fundir(arr: List<Doc>, q: String, semantica: List<String>? = null): List<Pair<String, Double>> {
        val toks = tokens(q)
        if (toks.isEmpty()) return emptyList()
        val listas = mutableListOf("word" to palabrasRank(arr, toks).map { it.id }, "tri" to trigramasRank(arr, toks).map { it.id })
        if (semantica != null) listas += "vec" to semantica
        return rrf(listas)
    }

    // ─── lo que JS hace con \s y trim() ───
    private fun esEspacioJs(c: Char) = c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\u000B' || c == '\u000C' ||
        c == ' ' || c == ' ' || c in ' '..' ' || c == ' ' || c == ' ' || c == ' ' || c == ' ' || c == '　' || c == '﻿'
    fun trimJs(s: String): String {
        var a = 0; var b = s.length
        while (a < b && esEspacioJs(s[a])) a++
        while (b > a && esEspacioJs(s[b - 1])) b--
        return s.substring(a, b)
    }
    private fun colapsarEspacios(s: String): String {
        val b = StringBuilder(s.length); var enEsp = false
        for (c in s) if (esEspacioJs(c)) { if (!enEsp) b.append(' '); enEsp = true } else { b.append(c); enEsp = false }
        return b.toString()
    }

    /** Fragmento de ~160 caracteres desde la primera palabra encontrada. */
    fun fragmento(title: String, plain: String, toks: List<String>): String {
        var body = trimJs(colapsarEspacios(plain))
        if (title.isNotEmpty() && body.startsWith(title)) body = trimJs(body.substring(title.length))
        val f = fold(body)
        var at = -1
        for (w in toks) { val i = f.indexOf(w); if (i >= 0 && (at < 0 || i < at)) at = i }
        if (at < 0) return if (body.length > 160) body.substring(0, 160).replace(Regex("\\s+\\S*$"), "") + "…" else body
        val start = maxOf(0, at - 50)
        var s = body.substring(minOf(start, body.length), minOf(start + 160, body.length))
        if (start > 0) s = s.replaceFirst(Regex("^\\S*\\s"), "")
        return (if (start > 0) "…" else "") + trimJs(s) + (if (start + 160 < body.length) "…" else "")
    }

    /** Trozos para los vectores: ~700 caracteres con 120 de solape, cortando
     *  en párrafo o espacio, título delante, como mucho MAX_CHUNKS. */
    fun trozos(title: String, plain: String): List<String> {
        val text = trimJs(plain); val head = trimJs(title)
        if (text.isEmpty()) return if (head.isNotEmpty()) listOf(head) else emptyList()
        val out = ArrayList<String>()
        var start = 0
        while (start < text.length && out.size < MAX_CHUNKS) {
            var end = minOf(text.length, start + CHUNK)
            if (end < text.length) {
                var cut = text.lastIndexOf('\n', end)
                if (cut < start + CHUNK / 2) cut = text.lastIndexOf(' ', end)
                if (cut >= start + CHUNK / 2) end = cut
            }
            val piece = trimJs(text.substring(start, end))
            if (piece.isNotEmpty()) out += if (head.isNotEmpty() && !piece.startsWith(head)) "$head\n\n$piece" else piece
            if (end >= text.length) break
            start = maxOf(end - OVERLAP, start + 1)
        }
        return out
    }
}
