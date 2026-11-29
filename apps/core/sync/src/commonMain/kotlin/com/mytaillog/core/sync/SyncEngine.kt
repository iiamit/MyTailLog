package com.mytaillog.core.sync

import com.mytaillog.core.api.SyncApi
import com.mytaillog.core.api.SyncHttpException
import com.mytaillog.core.db.MirrorStore
import com.mytaillog.core.db.outbox.Mutation as Queued
import com.mytaillog.core.db.outbox.OutboxDatabase
import com.mytaillog.core.domain.AppVersion
import com.mytaillog.core.domain.Mutation
import com.mytaillog.core.domain.Mutations
import com.mytaillog.core.domain.PushResult
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlin.coroutines.cancellation.CancellationException
import kotlin.time.Clock
import kotlin.time.ExperimentalTime

/** The row a mutation changes: it blocks later changes to the same row while in conflict, and takes the returned row. */
data class RowRef(val table: String, val id: String)

enum class Resolution(val wire: String) { KeepMine("keep_mine"), KeepBoth("keep_both"), TakeTheirs("take_theirs"), Discard("discard") }

/** The sync line (09 §5.7): "Offline · 3 changes on this phone", "1 change needs a decision". */
data class SyncSummary(val waiting: Long, val conflicts: Long, val refused: Long)

data class PushReport(
    val ok: Int = 0,
    val conflicts: Int = 0,
    val refused: Int = 0,
    val offline: Boolean = false,
    /**
     * Aircraft whose access ended in this sync, by tail number ("an aircraft" when the mirror had no aircraft row): shown
     * once as "You no longer have access to N4321J."
     */
    val lostAccess: List<String> = emptyList(),
    /** Aircraft that became accessible and were pulled from cursor 0 in this sync. */
    val gainedAccess: Int = 0,
    /**
     * The server's minAppVersion when this build is older (05 §6.8): nothing was pushed and the page that said so was
     * not applied. The app shows "Update MyTailLog to keep syncing" with "Keep working offline"; writes stay queued.
     */
    val updateRequired: String? = null,
)

@OptIn(ExperimentalTime::class)
private fun epochMillis() = Clock.System.now().toEpochMilliseconds()

/**
 * The offline sync engine (05 §6.3–6.6, 09 §5): pull into mirror.db, the outbox in outbox.db,
 * push with per-row ordering, dependencies and backoff, conflicts kept until the owner decides.
 * Server acceptance is the only thing that removes a mutation (05 §6.1 rule 3).
 */
class SyncEngine(
    private val api: SyncApi,
    private val mirror: MirrorStore,
    outbox: OutboxDatabase,
    private val now: () -> Long = ::epochMillis,
    /**
     * The status a lost aircraft's unsent file jobs get, beside [ACCESS_ENDED_ATTEMPTS] attempts. Null keeps their
     * status: Android's uploader goes by attempts and lists only held/uploading jobs. iOS passes "failed", because its
     * uploader starts every "held" job and only "failed" ones show the error with Remove.
     */
    private val givenUpFileStatus: String? = null,
    /** This build's version ("2.0.0"), held against the pull's minAppVersion (05 §6.8). Null never gates. */
    var appVersion: String? = null,
) {
    private val q = outbox.outboxQueries

    /**
     * The minAppVersion this build is below, or null when it may sync. Read from the mirror so the gate survives a
     * restart; an app update (a newer [appVersion]) lifts it without asking the server.
     */
    fun updateRequired(): String? = mirror.minAppVersion()?.takeIf { AppVersion.isBelow(appVersion, it) }

    init {
        // A push the process died during was never acknowledged: it is still unsent.
        q.recoverSending()
    }

    // ---------------------------------------------------------------------------------------
    // Write path
    // ---------------------------------------------------------------------------------------

    /**
     * Queue one change (05 §6.4). Refuses unknown and online-only types and a missing base, as the server would.
     * [createdAt] (epoch ms) places a change made earlier, such as one carried over from the previous app (05 §29.3), in
     * its true order; by default the change is made now.
     */
    fun enqueue(m: Mutation, label: String, target: RowRef? = null, baseRow: JsonObject? = null, dependsOn: String? = null, createdAt: Long? = null) {
        require(Mutations.isKnown(m.type)) { "Unknown change type: ${m.type}" }
        require(!Mutations.isOnlineOnly(m.type)) { "${m.type} is online only and is never queued" }
        require(!Mutations.needsBase(m.type, m.payload) || m.base != null) { "${m.type} needs the base it was made from" }
        q.enqueue(m.id, m.aircraftId, m.type, m.payload.toString(), target?.table, target?.id, m.base, baseRow?.toString(), label, createdAt ?: now(), dependsOn)
    }

    /**
     * Drain the outbox: oldest first, one aircraft per request, at most 100, one change per row per
     * request (so a conflict on the first holds the rest), dependencies first. Stops at the first
     * network failure, leaving everything unsent with a backoff.
     */
    suspend fun push(): PushReport {
        // An older build never sends: the server may have changed what a write means (05 §6.8).
        updateRequired()?.let { return PushReport(updateRequired = it) }
        var report = PushReport()
        while (true) {
            val batch = nextBatch()
            if (batch.isEmpty()) return report
            q.markSending(batch.map { it.id })
            val results = try {
                api.push(batch.map { it.toWire() })
            } catch (e: CancellationException) {
                q.recoverSending()
                throw e
            } catch (e: Exception) {
                val retryable = e !is SyncHttpException || e.status >= 500 || e.status == 408 || e.status == 429
                if (!retryable) { q.recoverSending(); throw e } // 401: the platform refreshes the session; 4xx: a bug to surface
                for (m in batch) q.retryLater(now() + backoffMs(m.attempts + 1), m.id)
                return report.copy(offline = true)
            }
            val byId = batch.associateBy { it.id }
            for (r in results) {
                val m = byId[r.id] ?: continue
                report = when (r.status) {
                    PushResult.Status.Ok -> { accepted(m, r); report.copy(ok = report.ok + 1) }
                    PushResult.Status.Conflict -> {
                        q.setStatus(CONFLICT, null, r.row?.toString(), m.id)
                        log("conflict", "Changed in two places: ${m.label}", m.id)
                        report.copy(conflicts = report.conflicts + 1)
                    }
                    PushResult.Status.Error -> { refuse(m.id, r.error ?: "Refused by the server."); report.copy(refused = report.refused + 1) }
                }
            }
            // A result the server didn't send back stays unsent.
            for (m in batch) if (results.none { it.id == m.id }) q.retryLater(now() + backoffMs(m.attempts + 1), m.id)
        }
    }

    private fun accepted(m: Queued, r: PushResult) {
        val row = r.row
        q.transaction {
            val nextBase = (row?.get("updated_at") as? JsonPrimitive)?.content
            if (m.base != null && m.target_table != null && m.target_id != null && nextBase != null) {
                for (next in q.all().executeAsList()) {
                    if (next.id != m.id && next.target_table == m.target_table && next.target_id == m.target_id
                        && next.base == m.base && next.status in listOf(PENDING, BLOCKED)) {
                        q.rebase(nextBase, row.toString(), next.payload, next.resolution, next.id)
                    }
                }
            }
            q.remove(m.id)
        }
        if (m.target_table != null && row != null && row["id"] is JsonPrimitive) mirror.upsertRow(m.target_table!!, row)
        log("sent", if (r.replayed) "Already on the server: ${m.label}" else "Sent: ${m.label}", m.id)
    }

    /** Refusal is final for this change and for every change that depended on it (05 §6.4). */
    private fun refuse(id: String, error: String) {
        q.setStatus(REFUSED, error, null, id)
        log("refused", error, id)
        for (d in q.all().executeAsList()) if (d.depends_on == id && d.status != REFUSED) refuse(d.id, "A change it depended on was refused.")
    }

    private fun nextBatch(): List<Queued> {
        val all = q.all().executeAsList()
        val byId = all.associateBy { it.id }
        val conflicted = all.filter { it.status == CONFLICT }.mapNotNull { it.key() }.toSet()
        val held = mutableSetOf<String>() // rows that already have an earlier change waiting or in this request
        val out = mutableListOf<Queued>()
        for (m in all) {
            val key = m.key()
            if (m.status != PENDING && m.status != BLOCKED) { if (m.status != REFUSED) key?.let(held::add); continue }
            if (key != null && key in conflicted) {
                if (m.status == PENDING) q.setStatus(BLOCKED, null, null, m.id)
                continue
            }
            if (m.status == BLOCKED) q.setStatus(PENDING, null, null, m.id)
            val dep = m.depends_on?.let { byId[it] }
            if (dep?.status == REFUSED) { refuse(m.id, "A change it depended on was refused."); continue }
            val waitingFile = m.depends_on?.let { q.fileById(it).executeAsOneOrNull() }?.let { it.status != "uploaded" && it.status != "registered" } == true
            val due = (m.next_try_at ?: 0) <= now()
            if (dep != null || waitingFile || !due || (key != null && key in held)) { key?.let(held::add); continue }
            key?.let(held::add)
            out += m
        }
        val aircraft = out.firstOrNull()?.aircraft_id ?: return emptyList()
        return out.filter { it.aircraft_id == aircraft }.take(Mutations.MAX_PER_PUSH)
    }

    // ---------------------------------------------------------------------------------------
    // Read path
    // ---------------------------------------------------------------------------------------

    /**
     * Pull from the stored cursor until `hasMore` is false (05 §6.3). On 410 resync_required the mirror
     * is dropped and rebuilt from cursor 0; the outbox is untouched (09 §5.4). Returns changes applied.
     */
    suspend fun pull(pageSize: Int = 500): Int {
        var applied = 0
        var rebuilt = false
        while (true) {
            val page = try {
                api.pull(mirror.cursor(), pageSize)
            } catch (e: SyncHttpException) {
                if (e.status != 410 || rebuilt) throw e
                // Check the replacement before discarding the only offline copy.
                val first = api.pull(0, pageSize)
                if (AppVersion.isBelow(appVersion, first.minAppVersion)) {
                    mirror.setMinAppVersion(first.minAppVersion)
                    return applied
                }
                mirror.reset()
                rebuilt = true
                log("rebuild", "Rebuilding this phone's copy from the server.", null)
                first
            }
            // The gate comes with every page; a page this build is too old for is not applied (its cursor stays).
            mirror.setMinAppVersion(page.minAppVersion)
            if (updateRequired() != null) return applied
            mirror.apply(page)
            applied += page.changes.size
            if (!page.hasMore) return applied
        }
    }

    /**
     * "Rebuild from the server" (06 M-SYS-02, 05 §6.8): drop every mirrored row and pull again from cursor 0. The
     * outbox is another file and is never touched, so changes on this phone are kept and reapply as rows return.
     *
     * The copy on this phone is only dropped once the server's first page is in hand and this build may apply it: a
     * gated build (or one the first page gates) keeps every row, so "Keep working offline" stays true, and a pull
     * that fails before the first page leaves the copy as it was. A pull that drops out later leaves the cursor where
     * it stopped, and the next sync carries on from there. Returns changes applied; 0 with [updateRequired] set when
     * the gate refused it.
     */
    suspend fun rebuild(pageSize: Int = 500): Int {
        if (updateRequired() != null) return 0
        val first = api.pull(0, pageSize)
        if (AppVersion.isBelow(appVersion, first.minAppVersion)) {
            mirror.setMinAppVersion(first.minAppVersion)
            return 0
        }
        mirror.reset()
        log("rebuild", "Rebuilding this phone's copy from the server.", null)
        mirror.setMinAppVersion(first.minAppVersion)
        mirror.apply(first)
        if (!first.hasMore) return first.changes.size
        return first.changes.size + pull(pageSize)
    }

    /**
     * What every trigger in 05 §6.7 runs: check access, push, then pull. Access changes reach the mirror here (09
     * "Access changes"): an aircraft no longer listed leaves the mirror and its unsent changes are refused before the
     * push; one newly listed is pulled from cursor 0 after it, since the account's cursor is already past its history.
     */
    suspend fun sync(pageSize: Int = 500): PushReport {
        // Gated: one pull to learn whether the server lowered the minimum (or the app was updated), nothing else.
        if (updateRequired() != null) {
            pull(pageSize)
            updateRequired()?.let { return PushReport(updateRequired = it) }
        }
        val access = checkAccess()
        val lost = access?.let(::dropLostAircraft).orEmpty()
        val report = push().copy(lostAccess = lost)
        if (report.offline) return report
        pull(pageSize)
        updateRequired()?.let { return report.copy(updateRequired = it) }
        val gained = access?.let { pullNewAircraft(it, pageSize) } ?: 0
        sendConflictReports()
        return report.copy(gainedAccess = gained)
    }

    // ---------------------------------------------------------------------------------------
    // Access changes (09 "Access changes", 07 F18 remove, F24 transfer, F25 delete)
    // ---------------------------------------------------------------------------------------

    /** The aircraft the caller can see now, or null when that can't be known this time (offline, old transport). */
    private suspend fun checkAccess(): Set<String>? = try {
        api.access()?.roles?.map { it.aircraftId }?.toSet()
    } catch (e: CancellationException) {
        throw e
    } catch (e: SyncHttpException) {
        if (e.status == 401) throw e // the platform refreshes the session
        null
    } catch (_: Exception) {
        null
    }

    /**
     * Aircraft the mirror holds (or knew) that are no longer accessible: their rows go and their unsent work is
     * refused with the reason, never silently dropped (07 F18: "You no longer have access to N734DM. These changes
     * can't be uploaded."). Returns their tail numbers.
     */
    private fun dropLostAircraft(now: Set<String>): List<String> {
        val known = mirror.knownAircraft()
        val gone = ((known ?: emptySet()) + mirror.mirroredAircraft()) - now
        val lost = mutableListOf<String>()
        for (id in gone.sorted()) {
            val tail = mirror.tailNumber(id)
            val reason = "You no longer have access to ${tail ?: "this aircraft"}. These changes can't be uploaded."
            for (m in q.byAircraft(id).executeAsList()) if (m.status != REFUSED) refuse(m.id, reason)
            for (f in q.filesByAircraft(id).executeAsList()) if (f.status != "registered") {
                q.setFileStatus(givenUpFileStatus ?: f.status, f.progress, reason, ACCESS_ENDED_ATTEMPTS, f.id)
            }
            mirror.purgeAircraft(id)
            log("access", "You no longer have access to ${tail ?: "an aircraft"}.", id)
            // The notice reads "You no longer have access to <this>": never a raw id (no aircraft row after a partial pull).
            lost += tail ?: "an aircraft"
        }
        when {
            known != null -> mirror.setKnownAircraft(known - gone)
            // A copy that synced before access was tracked may lack the history of anything shared later: pull each
            // accessible aircraft from 0 once. A fresh copy (cursor 0) gets everything from the account's own pull.
            mirror.cursor() > 0 -> mirror.setKnownAircraft(emptySet())
        }
        return lost
    }

    /** Pulls each newly accessible aircraft from cursor 0, then counts it as known. Stops quietly at a failure; the next sync resumes. */
    private suspend fun pullNewAircraft(now: Set<String>, pageSize: Int): Int {
        var known = mirror.knownAircraft() ?: run {
            // The account's pull just ran from cursor 0 (first sync or a rebuild): it brought every accessible aircraft.
            mirror.setKnownAircraft(now)
            return 0
        }
        var pulled = 0
        for (id in (now - known).sorted()) {
            try {
                var cursor = 0L
                do {
                    val page = api.pullAircraft(id, cursor, pageSize)
                    mirror.applyAircraftPage(page)
                    cursor = page.nextCursor
                } while (page.hasMore)
            } catch (e: CancellationException) {
                throw e
            } catch (e: SyncHttpException) {
                if (e.status == 401) throw e
                return pulled
            } catch (_: Exception) {
                return pulled
            }
            known = known + id
            mirror.setKnownAircraft(known)
            log("access", "${mirror.tailNumber(id) ?: "An aircraft"} is now on this phone.", id)
            pulled++
        }
        return pulled
    }

    // ---------------------------------------------------------------------------------------
    // Conflicts (05 §6.6)
    // ---------------------------------------------------------------------------------------

    fun conflicts(): List<Queued> = q.all().executeAsList().filter { it.status == CONFLICT }

    fun diff(mutationId: String): List<FieldDiff> {
        val m = q.byId(mutationId).executeAsOneOrNull() ?: return emptyList()
        return Conflicts.diff(m.base_row?.let(::obj), obj(m.payload), m.server_row?.let(::obj), m.type)
    }

    /** The owner's decision. Never automatic: nothing calls this except the owner's tap. */
    suspend fun resolve(mutationId: String, choice: Resolution) {
        val m = q.byId(mutationId).executeAsOneOrNull() ?: return
        require(m.status == CONFLICT) { "Only a conflict can be resolved." }
        val server = m.server_row?.let(::obj)
        val serverBase = (server?.get("updated_at") as? JsonPrimitive)?.content
        when (choice) {
            Resolution.KeepMine -> q.rebase(serverBase ?: m.base, m.server_row, m.payload, null, m.id)
            Resolution.KeepBoth -> {
                require(Conflicts.canKeepBoth(diff(m.id))) { "You and they changed the same field; choose one." }
                // base_row stays what the owner saw: the push sends those values as baseFields and the server refuses
                // the merge if any re-sent field moved since. The base moves to the server row the merge was made on.
                q.rebase(serverBase ?: m.base, m.base_row, Conflicts.onlyMine(obj(m.payload), m.base_row?.let(::obj), m.type).toString(), choice.wire, m.id)
            }
            Resolution.TakeTheirs, Resolution.Discard -> {
                if (choice == Resolution.TakeTheirs && server != null && m.target_table != null) mirror.upsertRow(m.target_table!!, server)
                // The server's conflict record is closed by a report; offline, it waits in the outbox for the next sync.
                q.transaction {
                    q.remove(m.id)
                    q.queueReport(m.id, choice.wire, now())
                }
                sendConflictReports()
            }
        }
        log("decided", "${choice.name}: ${m.label}", m.id)
    }

    /** Close the server's conflict records for changes the owner dropped. Stops at the first network failure. */
    private suspend fun sendConflictReports() {
        for (r in q.reports().executeAsList()) {
            try {
                api.resolveConflict(r.mutation_id, r.resolution)
                q.removeReport(r.mutation_id)
            } catch (e: CancellationException) {
                throw e
            } catch (e: SyncHttpException) {
                // 404: no open record (already closed elsewhere); 400: never acceptable. Neither improves on retry.
                if (e.status == 404 || e.status == 400) q.removeReport(r.mutation_id) else { q.reportFailed(r.mutation_id); return }
            } catch (_: Exception) {
                q.reportFailed(r.mutation_id)
                return
            }
        }
    }

    /** Dropped-change reports still waiting to reach the server. */
    fun pendingConflictReports(): Long = q.reports().executeAsList().size.toLong()

    fun summary(): SyncSummary {
        val n = q.countByStatus().executeAsList().associate { it.status to it.n }
        return SyncSummary(
            waiting = (n[PENDING] ?: 0) + (n[SENDING] ?: 0) + (n[BLOCKED] ?: 0),
            conflicts = n[CONFLICT] ?: 0,
            refused = n[REFUSED] ?: 0,
        )
    }

    private fun log(kind: String, text: String, ref: String?) {
        q.log(now(), kind, text, ref)
        q.trimActivity()
    }

    private fun Queued.key() = target_table?.let { t -> target_id?.let { "$t:$it" } }

    private fun Queued.toWire(): Mutation {
        val p = obj(payload)
        // Keep both: the base value of every field the merge re-sends, so the server can refuse it if one moved.
        val baseFields = if (resolution == Resolution.KeepBoth.wire) Conflicts.baseFields(p, base_row?.let(::obj), type) else null
        return Mutation(id, type, aircraft_id, p, base, resolution, baseFields)
    }

    private fun obj(s: String) = Json.parseToJsonElement(s).jsonObject

    companion object {
        const val PENDING = "pending"
        const val SENDING = "sending"
        const val CONFLICT = "conflict"
        const val REFUSED = "refused"
        const val BLOCKED = "blocked"

        /** Added to a file job's attempts when its aircraft's access ended, so every platform's retry limit treats it as given up. */
        const val ACCESS_ENDED_ATTEMPTS = 1_000L

        /** 5 s, 10 s, 20 s … capped at 15 minutes (05 §6.4). */
        fun backoffMs(attempt: Long): Long = minOf(5_000L shl (attempt - 1).coerceIn(0, 20).toInt(), 15 * 60_000L)
    }
}
