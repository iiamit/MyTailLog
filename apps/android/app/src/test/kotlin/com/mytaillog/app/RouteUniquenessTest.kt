package com.mytaillog.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.lang.reflect.Modifier

/**
 * Navigation Compose keys a destination by its route, so two screens with the same route string in one graph
 * silently become one (the later registration wins). Every route constant must be unique (COR-01).
 */
class RouteUniquenessTest {
    /** The files that declare route constants. A route declared elsewhere belongs in one of these. */
    private val holders = listOf("Routes", "NotifyScreensKt", "DestinationsKt", "ShellKt", "BooksRoutesKt", "AppLinksKt")

    /** Every `const val` route string (a path with a "/", not a URL) declared in [holders], by name. */
    private fun declared(): Map<String, String> = holders.flatMap { name ->
        Class.forName("com.mytaillog.app.$name").declaredFields
            .filter { Modifier.isStatic(it.modifiers) && Modifier.isFinal(it.modifiers) && it.type == String::class.java }
            .map { f -> f.isAccessible = true; "$name.${f.name}" to (f.get(null) as String) }
            .filter { (_, v) -> "/" in v && "://" !in v }
    }.toMap()

    @Test fun everyRouteConstantIsUnique() {
        val all = declared() +
            Destination.entries.flatMap { listOf("${it.name}.graph" to it.graph, "${it.name}.root" to it.root) } +
            PhoneTabs.map { "${it.name}/SYNC" to "${it.graph}/$SYNC" }
        val clashes = all.entries.groupBy({ it.value }, { it.key }).filterValues { it.size > 1 }
        assertEquals("Routes that share a string: $clashes", emptyMap<String, List<String>>(), clashes)
    }

    @Test fun theSweepSeesTheRoutesThatCollidedBefore() {
        val found = declared()
        // Guards the reflection itself: if these vanish from the sweep, the uniqueness test proves nothing.
        assertEquals(INBOX, found["NotifyScreensKt.INBOX"])
        assertEquals(Routes.DOCUMENT_INBOX, found["Routes.DOCUMENT_INBOX"])
        assertTrue(Routes.all.all { it in found.values })
    }

    @Test fun documentInboxIsNotTheNotificationsInbox() {
        assertNotEquals(INBOX, Routes.DOCUMENT_INBOX)
        assertEquals("aircraft/document-inbox", Routes.DOCUMENT_INBOX)
        // Both live in the Aircraft graph, where the collision was.
        assertTrue(Routes.DOCUMENT_INBOX.startsWith("${Destination.Aircraft.graph}/"))
        assertTrue(INBOX.startsWith("${Destination.Aircraft.graph}/"))
    }
}
