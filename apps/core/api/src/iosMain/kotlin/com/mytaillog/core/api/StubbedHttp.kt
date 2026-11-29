package com.mytaillog.core.api

import io.ktor.client.HttpClient
import io.ktor.client.engine.darwin.Darwin

/**
 * The Darwin engine with [classes] (NSURLProtocol subclasses) in front of the network. Only the iOS app's
 * hermetic UI-test launch uses it (REL-01, 05 §28 "URLProtocol stub"): the app's own stub then answers the core's
 * sync requests too, so a simulator flow never reaches a server. Release builds never pass protocol classes.
 */
fun createStubbedHttpClient(classes: List<*>): HttpClient =
    createHttpClient(Darwin.create { configureSession { protocolClasses = classes } })
