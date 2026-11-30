package com.mytaillog.core.api

import io.ktor.client.HttpClient
import io.ktor.client.engine.darwin.Darwin

/**
 * Tests only: a client whose URLSession asks [protocolClasses] (URLProtocol subclasses from Swift) first, so a stub
 * answers the sync routes and nothing reaches the network.
 */
fun createStubbedHttpClient(protocolClasses: List<Any>): HttpClient =
    createHttpClient(Darwin.create { configureSession { this.protocolClasses = protocolClasses } })
