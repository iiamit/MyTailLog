plugins {
    alias(libs.plugins.kotlin.multiplatform)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.android.kmp.library)
}

// The conformance fixtures live outside this build (13 §2.3); hand their absolute
// path to commonTest so the Android host and the iOS simulator tests read the same files.
val generateFixturesDir = tasks.register("generateFixturesDir") {
    val dir = rootDir.resolve("../../packages/shared/fixtures").normalize().absolutePath
    val out = layout.buildDirectory.dir("generated/fixtures")
    inputs.property("dir", dir)
    outputs.dir(out)
    doLast {
        out.get().file("FixturesDir.kt").asFile.apply {
            parentFile.mkdirs()
            writeText("package com.mytaillog.core.domain\n\nconst val FIXTURES_DIR = \"$dir\"\n")
        }
    }
}

// The payload-key to column table of the sync conflict rules (09 §5.5) is generated from the server's copy in
// packages/shared/fixtures/sync-columns.json (written by build-sync-fixtures.ts from apps/web lib/sync/mutations.ts),
// so the phones' yours/theirs diff and Keep both can never drift from the server's alias table.
val generateSyncColumns = tasks.register("generateSyncColumns") {
    val src = rootDir.resolve("../../packages/shared/fixtures/sync-columns.json").normalize()
    val out = layout.buildDirectory.dir("generated/syncColumns")
    inputs.file(src).withPathSensitivity(PathSensitivity.RELATIVE)
    outputs.dir(out)
    doLast {
        fun lit(s: String) = "\"" + s.replace("\\", "\\\\").replace("\"", "\\\"").replace("$", "\\$") + "\""
        @Suppress("UNCHECKED_CAST")
        val json = groovy.json.JsonSlurper().parse(src) as Map<String, Any?>
        @Suppress("UNCHECKED_CAST")
        val alias = json["columnAlias"] as Map<String, Map<String, String?>>
        @Suppress("UNCHECKED_CAST")
        val nested = json["nested"] as List<String>
        val lines = mutableListOf(
            "package com.mytaillog.core.domain",
            "",
            "// Generated from packages/shared/fixtures/sync-columns.json by the generateSyncColumns task. Do not edit.",
            "object SyncColumns {",
            "    /** Identifier keys: they say which row, not what it holds. */",
            "    val ID_KEY = Regex(${lit(json["idKey"] as String)})",
            "",
            "    /** Payload keys that hold the row's fields as an object, checked in this order. */",
            "    val NESTED: List<String> = listOf(${nested.joinToString(", ") { lit(it) }})",
            "",
            "    /** Per type: payload key to column, or null for a key that lands on another row. */",
            "    val COLUMN_ALIAS: Map<String, Map<String, String?>> = mapOf(",
        )
        for ((type, keys) in alias) {
            val pairs = keys.entries.joinToString(", ") { (k, v) -> "${lit(k)} to ${v?.let(::lit) ?: "null"}" }
            lines += "        ${lit(type)} to mapOf<String, String?>($pairs),"
        }
        @Suppress("UNCHECKED_CAST")
        val always = (json["alwaysSend"] as Map<String, List<String>>?) ?: emptyMap()
        lines += listOf(
            "    )",
            "",
            "    /** Per type: payload keys Keep both always re-sends, because the server write defaults an absent one. */",
            "    val ALWAYS_SEND: Map<String, List<String>> = mapOf(",
        )
        for ((type, keys) in always) lines += "        ${lit(type)} to listOf(${keys.joinToString(", ") { lit(it) }}),"
        lines += listOf("    )", "}", "")
        out.get().file("com/mytaillog/core/domain/SyncColumns.kt").asFile.apply {
            parentFile.mkdirs()
            writeText(lines.joinToString("\n"))
        }
    }
}

// Tests read the fixtures at run time; declare them so a regenerated fixture reruns the tests.
tasks.withType<AbstractTestTask>().configureEach {
    inputs.dir(rootDir.resolve("../../packages/shared/fixtures")).withPathSensitivity(PathSensitivity.RELATIVE)
}

kotlin {
    android {
        namespace = "com.mytaillog.core.domain"
        compileSdk = 37
        minSdk = 29
        withHostTest {}
    }
    iosArm64()
    iosSimulatorArm64()

    sourceSets {
        commonMain {
            kotlin.srcDir(generateSyncColumns)
            dependencies {
                api(libs.kotlinx.serialization.json)
            }
        }
        commonTest {
            kotlin.srcDir(generateFixturesDir)
            dependencies {
                implementation(kotlin("test"))
                implementation(libs.kotlinx.io.core)
            }
        }
    }
}
