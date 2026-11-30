package com.mytaillog.core.api

import io.ktor.client.HttpClient
import io.ktor.client.engine.darwin.Darwin

/**
 * The Darwin engine with [classes] (NSURLProtocol subclasses) in front of the network. Only tests use it: iOS unit
 * tests that stub the sync routes, and the app's hermetic UI-test launch (REL-01, 05 §28 "URLProtocol stub"), so a
 * simulator flow never reaches a server. Release builds never pass protocol classes.
 */
fun createStubbedHttpClient(classes: List<*>): HttpClient =
    createHttpClient(Darwin.create { configureSession { protocolClasses = classes } })
