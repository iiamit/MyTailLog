package com.mytaillog.core.domain

import kotlinx.io.buffered
import kotlinx.io.files.Path
import kotlinx.io.files.SystemFileSystem
import kotlinx.io.readString
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonPrimitive

/** Diffs used by the fixture tests (packages/shared/fixtures). Numbers compare as doubles, so 2100 equals 2100.0. */
internal object JsonDiff {
    /**
     * One way: every key `expected` names must equal `actual`, arrays element by element; keys only `actual` has are
     * ignored. For the readable per-rule views. Returns the path of the first mismatch, or null.
     */
    fun subset(expected: JsonElement, actual: JsonElement?, path: String = ""): String? = when (expected) {
        is JsonObject -> if (actual !is JsonObject) path else
            expected.entries.firstNotNullOfOrNull { (k, v) -> subset(v, actual[k] ?: JsonNull, "$path.$k") }
        is JsonArray -> if (actual !is JsonArray || actual.size != expected.size) "$path (length)" else
            expected.indices.firstNotNullOfOrNull { subset(expected[it], actual[it], "$path[$it]") }
        is JsonNull -> if (actual == null || actual is JsonNull) null else path
        is JsonPrimitive -> primitive(expected, actual, path)
    }

    /**
     * Both ways (TST-07): the union of keys must agree, so a field added on one side only fails. A missing key equals
     * null (the TypeScript JSON leaves out `undefined`, Kotlin writes `null`; due-fuzz.json drops nulls to stay small).
     * Returns the first mismatch as "path (expected != actual)", or null. Array elements with a `key` or `itemKey` name
     * it in the path.
     */
    fun both(expected: JsonElement?, actual: JsonElement?, path: String = ""): String? {
        val e = expected ?: JsonNull
        val a = actual ?: JsonNull
        return when {
            e is JsonObject && a is JsonObject -> (e.keys + a.keys.filter { it !in e.keys })
                .firstNotNullOfOrNull { k -> both(e[k], a[k], "$path.$k") }
            e is JsonArray && a is JsonArray -> if (e.size != a.size) "$path (length ${e.size} != ${a.size})" else
                e.indices.firstNotNullOfOrNull { both(e[it], a[it], "$path[${label(e[it], it)}]") }
            e is JsonNull || a is JsonNull -> if (e is JsonNull && a is JsonNull) null else "$path (${show(e)} != ${show(a)})"
            e is JsonPrimitive && a is JsonPrimitive -> primitive(e, a, path)
            else -> "$path (${show(e)} != ${show(a)})"
        }
    }

    private fun label(el: JsonElement, i: Int): String {
        val o = el as? JsonObject ?: return "$i"
        val k = (o["key"] ?: o["itemKey"]) as? JsonPrimitive ?: return "$i"
        return "$i ${k.content}"
    }

    private fun primitive(e: JsonPrimitive, actual: JsonElement?, path: String): String? {
        if (actual !is JsonPrimitive || actual is JsonNull) return "$path (${show(e)} != ${show(actual)})"
        val same = when {
            e.isString || actual.isString -> e.isString == actual.isString && e.content == actual.content
            e.booleanOrNull != null -> e.booleanOrNull == actual.booleanOrNull
            else -> e.doubleOrNull != null && e.doubleOrNull == actual.doubleOrNull
        }
        return if (same) null else "$path (${show(e)} != ${show(actual)})"
    }

    private fun show(el: JsonElement?): String = (el?.toString() ?: "null").let { if (it.length > 90) it.take(87) + "..." else it }

    /** Reads a fixture: committed JSON from FIXTURES_DIR, or a `.json.gz` that Gradle unpacked (unpackFixtures). */
    fun read(file: String): String {
        val path = if (file.endsWith(".gz")) Path(UNPACKED_FIXTURES_DIR, file.removeSuffix(".gz")) else Path(FIXTURES_DIR, file)
        return SystemFileSystem.source(path).buffered().use { it.readString() }
    }

    fun int(el: JsonElement?): Int? = (el as? JsonPrimitive)?.takeIf { it !is JsonNull }?.jsonPrimitive?.content?.toDoubleOrNull()?.toInt()
}
