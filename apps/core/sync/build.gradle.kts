plugins {
    alias(libs.plugins.kotlin.multiplatform)
    alias(libs.plugins.android.kmp.library)
}

// ConflictFixturesTest reads packages/shared/fixtures/sync-conflicts.json in place (13 §2.3), on the Android host
// and the iOS simulator alike.
val generateFixturesDir = tasks.register("generateFixturesDir") {
    val dir = rootDir.resolve("../../packages/shared/fixtures").normalize().absolutePath
    val out = layout.buildDirectory.dir("generated/fixtures")
    inputs.property("dir", dir)
    outputs.dir(out)
    doLast {
        out.get().file("SyncFixturesDir.kt").asFile.apply {
            parentFile.mkdirs()
            writeText("package com.mytaillog.core.sync\n\nconst val SYNC_FIXTURES_DIR = \"$dir\"\n")
        }
    }
}

tasks.withType<AbstractTestTask>().configureEach {
    inputs.dir(rootDir.resolve("../../packages/shared/fixtures")).withPathSensitivity(PathSensitivity.RELATIVE)
}

kotlin {
    android {
        namespace = "com.mytaillog.core.sync"
        compileSdk = 37
        minSdk = 29
        withHostTest {}
    }
    // The engine tests run on real SQLite; :db gets -lsqlite3 from the SQLDelight plugin, this module states it.
    listOf(iosArm64(), iosSimulatorArm64()).forEach { target -> target.binaries.all { linkerOpts("-lsqlite3") } }

    sourceSets {
        commonMain.dependencies {
            api(project(":api"))
            api(project(":db"))
        }
        commonTest {
            kotlin.srcDir(generateFixturesDir)
            dependencies {
                implementation(kotlin("test"))
                implementation(libs.kotlinx.coroutines.test)
                implementation(libs.kotlinx.io.core)
            }
        }
        // The engine is tested against real in-memory SQLite (mirror.db + outbox.db).
        getByName("androidHostTest").dependencies {
            implementation(libs.sqldelight.sqlite.driver)
        }
        iosTest.dependencies {
            implementation(libs.sqldelight.native.driver)
        }
    }
}

// KMP lint does not inherit dependencies of generated common sources.
tasks.matching { it.name.contains("lint", ignoreCase = true) }.configureEach {
    dependsOn(generateFixturesDir)
}
