package com.samukis.papernotes.core

import java.text.BreakIterator
import java.util.Base64

/**
 * El tokenizador de multilingual-e5-small (XLM-RoBERTa, SentencePiece
 * Unigram), calco de `pb_public/js/tokenizer.js`: los dos deben dar los
 * MISMOS ids que la librería `tokenizers` de Hugging Face (casos de oro en
 * golden/tokens.json, sacados de ella con android/scripts/oro-busqueda.js).
 *  1. Precompiled: trie de doble arreglo (Darts) con el reemplazo nmt_nfkc
 *     de cada grafema o carácter; luego " {2,}" → " ".
 *  2. Metaspace: " " → "▁", "▁" delante, se parte antes de cada "▁".
 *  3. Unigram: Viterbi; lo desconocido vale min − 10 y los <unk> seguidos
 *     se funden.
 *  4. <s> … </s>.
 * Se construye con lo que importa del tokenizer.json (lo lee quien tenga
 * el archivo; aquí no hay JSON para que el núcleo siga sin dependencias).
 */
class Tokenizer(charsmapBase64: String, vocab: List<Pair<String, Double>>, private val unkId: Int, especiales: Set<Int>) {
    private val arr: IntArray
    private val norm: ByteArray
    private val mapa = HashMap<String, Int>(vocab.size * 2)
    private val scores = DoubleArray(vocab.size) { vocab[it].second }
    private val unkScore: Double
    private val maxLen: Int

    init {
        val bytes = Base64.getDecoder().decode(charsmapBase64)
        val trieSize = le(bytes, 0)
        arr = IntArray(trieSize / 4) { le(bytes, 4 + it * 4) }
        norm = bytes.copyOfRange(4 + trieSize, bytes.size)
        var min = Double.POSITIVE_INFINITY; var max = 0
        for ((i, v) in vocab.withIndex()) {
            if (i in especiales) continue
            mapa[v.first] = i
            if (v.second < min) min = v.second
            val l = v.first.codePointCount(0, v.first.length); if (l > max) max = l
        }
        unkScore = min - 10
        maxLen = max
    }

    private fun le(b: ByteArray, o: Int) = (b[o].toInt() and 0xff) or ((b[o + 1].toInt() and 0xff) shl 8) or ((b[o + 2].toInt() and 0xff) shl 16) or ((b[o + 3].toInt() and 0xff) shl 24)

    /** Darts: el PRIMER prefijo que es clave (el más corto), como la librería. */
    private fun primerPrefijo(key: ByteArray): Int {
        var u = arr[0]
        var pos = (u ushr 10) shl ((u and 512) ushr 6)
        for (b in key) {
            val c = b.toInt() and 0xff
            if (c == 0) break
            pos = pos xor c
            if (pos !in arr.indices) return -1
            u = arr[pos]
            if ((u and 0x800000ff.toInt()) != c) return -1
            pos = pos xor ((u ushr 10) shl ((u and 512) ushr 6))
            if (((u ushr 8) and 1) == 1) return arr[pos] and 0x7fffffff
        }
        return -1
    }
    private fun transformar(trozo: String): String? {
        val i = primerPrefijo(trozo.toByteArray(Charsets.UTF_8))
        if (i < 0) return null
        var fin = i
        while (fin < norm.size && norm[fin] != 0.toByte()) fin++
        return String(norm, i, fin - i, Charsets.UTF_8)
    }
    private fun precompilado(s: String): String {
        val out = StringBuilder(s.length)
        val bi = BreakIterator.getCharacterInstance()
        bi.setText(s)
        var a = bi.first(); var b = bi.next()
        while (b != BreakIterator.DONE) {
            val g = s.substring(a, b)
            val t = if (g.toByteArray(Charsets.UTF_8).size < 6) transformar(g) else null
            if (t != null) out.append(t) else {
                var i = 0
                while (i < g.length) {
                    val n = Character.charCount(g.codePointAt(i))
                    val ch = g.substring(i, i + n)
                    out.append(transformar(ch) ?: ch)
                    i += n
                }
            }
            a = b; b = bi.next()
        }
        return out.toString()
    }
    fun normalizar(s: String) = precompilado(s).replace(Regex(" {2,}"), " ")

    fun pretokenizar(s: String): List<String> {
        if (s.isEmpty()) return emptyList()
        var m = s.replace(' ', '▁')
        if (!m.startsWith("▁")) m = "▁$m"
        val out = ArrayList<String>()
        val cur = StringBuilder()
        for (c in m) {
            if (c == '▁' && cur.isNotEmpty()) { out += cur.toString(); cur.setLength(0) }
            cur.append(c)
        }
        if (cur.isNotEmpty()) out += cur.toString()
        return out
    }

    private fun viterbi(palabra: String): List<Int> {
        val chars = ArrayList<String>()
        var k = 0
        while (k < palabra.length) { val n = Character.charCount(palabra.codePointAt(k)); chars += palabra.substring(k, k + n); k += n }
        val n = chars.size
        val score = DoubleArray(n + 1) { Double.NEGATIVE_INFINITY }
        val desde = IntArray(n + 1) { -1 }; val tok = IntArray(n + 1) { -1 }
        score[0] = 0.0
        for (i in 0 until n) {
            if (desde[i] < 0 && i > 0) continue
            val base = score[i]
            var uno = false
            val pieza = StringBuilder()
            var l = 1
            while (l <= maxLen && i + l <= n) {
                pieza.append(chars[i + l - 1])
                val id = mapa[pieza.toString()]
                if (id != null) {
                    val c = base + scores[id]; val j = i + l
                    if (desde[j] < 0 || c > score[j]) { score[j] = c; desde[j] = i; tok[j] = id }
                    if (l == 1) uno = true
                }
                l++
            }
            if (!uno) {
                val c = base + unkScore; val j = i + 1
                if (desde[j] < 0 || c > score[j]) { score[j] = c; desde[j] = i; tok[j] = unkId }
            }
        }
        val ids = ArrayList<Int>()
        var j = n
        while (j > 0) { ids += tok[j]; j = desde[j] }
        ids.reverse()
        return ids.filterIndexed { x, id -> !(id == unkId && x > 0 && ids[x - 1] == unkId) }
    }

    /** Ids con <s> (0) y </s> (2); `max` recorta el texto, no los especiales. */
    fun codificar(texto: String, max: Int = 0): IntArray {
        val ids = ArrayList<Int>()
        for (w in pretokenizar(normalizar(texto))) ids.addAll(viterbi(w))
        val cuerpo = if (max > 0) ids.take(max - 2) else ids
        return IntArray(cuerpo.size + 2).also { a -> a[0] = 0; cuerpo.forEachIndexed { i, v -> a[i + 1] = v }; a[a.size - 1] = 2 }
    }
}
