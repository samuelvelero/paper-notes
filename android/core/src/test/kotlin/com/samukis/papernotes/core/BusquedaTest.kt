package com.samukis.papernotes.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.double
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals

/** Casos de oro de la web (android/scripts/oro-busqueda.js). */
class BusquedaTest {
    private data class N(override val id: String, override val title: String, override val plain: String, override val updated: String) : Busqueda.Doc

    private val oro = Json.parseToJsonElement(javaClass.getResource("/golden/busqueda.json")!!.readText(Charsets.UTF_8)).jsonObject
    private val notas = oro["notas"]!!.jsonArray.map { it.jsonObject.let { o -> N(o.s("id"), o.s("title"), o.s("plain"), o.s("updated")) } }
    private fun JsonObject.s(k: String) = this[k]!!.jsonPrimitive.content
    private fun JsonObject.l(k: String) = this[k]!!.jsonArray.map { it.jsonPrimitive.content }

    @Test fun `plegar como la web`() {
        for (p in oro["fold"]!!.jsonArray) { val a = p.jsonArray; assertEquals(a[1].jsonPrimitive.content, Busqueda.fold(a[0].jsonPrimitive.content)) }
    }

    @Test fun `rankings, fusion y fragmentos como searchcore_js`() {
        for (c in oro["casos"]!!.jsonArray.map { it.jsonObject }) {
            val q = c.s("q")
            val toks = Busqueda.tokens(q)
            assertEquals(c.l("toks"), toks, "tokens de $q")
            val words = Busqueda.palabrasRank(notas, toks).map { it.id }
            val tris = Busqueda.trigramasRank(notas, toks).map { it.id }
            assertEquals(c.l("words"), words, "palabras de $q")
            assertEquals(c.l("tris"), tris, "trigramas de $q")
            assertEquals(c.l("lexical"), Busqueda.fundir(notas, q).map { it.first }, "léxica de $q")
            val rrf = Busqueda.rrf(listOf("word" to words, "tri" to tris, "vec" to listOf("n05", "n02")))
            val esperado = c["rrf"]!!.jsonArray.map { it.jsonArray }
            assertEquals(esperado.map { it[0].jsonPrimitive.content }, rrf.map { it.first }, "rrf de $q")
            esperado.zip(rrf).forEach { (e, r) -> assertEquals(e[1].jsonPrimitive.double, r.second, 1e-9, "puntaje rrf de $q") }
            val frags = c.l("fragments")
            notas.forEachIndexed { i, n -> assertEquals(frags[i], Busqueda.fragmento(n.title, n.plain, toks), "fragmento de ${n.id} con $q") }
        }
    }

    @Test fun `trozos y hashes como searchcore_js`() {
        val trozos = oro["trozos"]!!.jsonArray
        val hashes = oro["hashes"]!!.jsonArray
        notas.forEachIndexed { i, n ->
            assertEquals(trozos[i].jsonArray.map { it.jsonPrimitive.content }, Busqueda.trozos(n.title, n.plain), "trozos de ${n.id}")
            assertEquals(hashes[i].jsonPrimitive.content, Busqueda.hash(n.title + "\n" + n.plain), "hash de ${n.id}")
        }
    }
}

/**
 * Necesita el tokenizer.json del modelo (17 MB, no va en git):
 *   ./gradlew :core:test -Ptokenizer=/ruta/a/tokenizer.json
 * Sin él, la prueba no hace nada.
 */
class TokenizerTest {
    @Test fun `mismos ids que la libreria de Hugging Face`() {
        val ruta = System.getProperty("tokenizer").orEmpty()
        if (ruta.isEmpty() || !File(ruta).exists()) { println("TokenizerTest: sin -Ptokenizer, se salta"); return }
        val t = Json.parseToJsonElement(File(ruta).readText(Charsets.UTF_8)).jsonObject
        val charsmap = t["normalizer"]!!.jsonObject["normalizers"]!!.jsonArray.map { it.jsonObject }.first { it["type"]!!.jsonPrimitive.content == "Precompiled" }["precompiled_charsmap"]!!.jsonPrimitive.content
        val modelo = t["model"]!!.jsonObject
        val vocab = modelo["vocab"]!!.jsonArray.map { it.jsonArray.let { p -> p[0].jsonPrimitive.content to p[1].jsonPrimitive.double } }
        val especiales = t["added_tokens"]!!.jsonArray.map { it.jsonObject["id"]!!.jsonPrimitive.int }.toSet()
        val tok = Tokenizer(charsmap, vocab, modelo["unk_id"]!!.jsonPrimitive.int, especiales)
        val casos = Json.parseToJsonElement(javaClass.getResource("/golden/tokens.json")!!.readText(Charsets.UTF_8)).jsonArray
        for (c in casos.map { it.jsonObject }) {
            val s = c["s"]!!.jsonPrimitive.content
            assertEquals(c["ids"]!!.jsonArray.map { it.jsonPrimitive.int }, tok.codificar(s, 512).toList(), "ids de ${s.take(60)}")
        }
    }
}
