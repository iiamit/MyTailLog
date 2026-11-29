package com.mytaillog.core.api

import io.ktor.client.HttpClient
import io.ktor.client.engine.HttpClientEngine
import io.ktor.client.plugins.HttpTimeout
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation
import io.ktor.serialization.kotlinx.json.json
import kotlinx.serialization.json.Json

internal val wireJson = Json {
    ignoreUnknownKeys = true
    explicitNulls = false
}

/** One client per process. Pass an engine in tests; the platform engine is used otherwise. */
fun createHttpClient(engine: HttpClientEngine? = null): HttpClient {
    val config: io.ktor.client.HttpClientConfig<*>.() -> Unit = {
        install(ContentNegotiation) { json(wireJson) }
        // Initial sync and uploads can outlast the engine's ten-second socket default.
        install(HttpTimeout) {
            connectTimeoutMillis = 15_000
            socketTimeoutMillis = 60_000
            requestTimeoutMillis = 120_000
        }
        expectSuccess = false
    }
    return if (engine != null) HttpClient(engine, config) else HttpClient(config)
}
