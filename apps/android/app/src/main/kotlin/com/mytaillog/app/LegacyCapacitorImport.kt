package com.mytaillog.app

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import com.mytaillog.core.sync.LegacyCapacitor
import com.mytaillog.core.sync.LegacyFound
import com.mytaillog.core.sync.LegacyImport
import com.mytaillog.core.sync.LegacyImporter
import com.mytaillog.core.sync.LegacyManifest
import com.mytaillog.core.sync.LegacyOwner
import com.mytaillog.core.sync.LegacySession
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.put
import java.io.File
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * The previous app's files on this phone (05 §29.3): the Capacitor build kept unsent changes and held page scans in
 * `databases/mytaillogSQLite.db` and held documents in `files/uploads/`. Read here with Android's SQLite, read-only, so
 * nothing is changed until the owner decides; the core decides what each row becomes.
 */
class LegacyCapacitorFiles(val dbFile: File, val uploadsDir: File, val manifestFile: File) {
    /** The old rows, kept for the import (the summary is [found]). */
    class Snapshot(val actionRows: List<Map<String, String?>>, val found: LegacyFound)

    fun present(): Boolean = dbFile.exists() || documentMetas().isNotEmpty() || documentBodies().isNotEmpty()

    /**
     * What the old app left, or null when its database can't be read (then nothing is touched). A held document whose
     * metadata can't be read is still counted (by its `.b64` body), so it reaches the notice instead of going unseen.
     */
    fun read(): Snapshot? {
        val metas = documentMetas().mapNotNull { runCatching { it.readText() }.getOrNull() }
        val bodies = documentBodies().map { it.name.removeSuffix(LegacyCapacitor.UPLOAD_BODY) }
        if (!dbFile.exists()) return Snapshot(emptyList(), LegacyFound.of(emptyList(), emptyList(), metas, bodies))
        return try {
            open().use { db ->
                val tables = db.rows(LegacyCapacitor.TABLES_SQL).mapNotNull { it["name"] }.toSet()
                val actions = if ("action_queue" in tables) {
                    val columns = db.rows(LegacyCapacitor.ACTION_COLUMNS_SQL).mapNotNull { it["name"] }
                    db.rows(LegacyCapacitor.actionsSql(columns))
                } else emptyList()
                val captures = if ("capture_queue" in tables) db.rows(LegacyCapacitor.CAPTURES_SQL) else emptyList()
                Snapshot(actions, LegacyFound.of(actions, captures, metas, bodies))
            }
        } catch (e: Exception) {
            null
        }
    }

    /** One held page's JPEG and thumbnail, decoded; null when it can't be read. */
    fun image(id: String): Pair<ByteArray, ByteArray?>? = try {
        open().use { db ->
            db.rawQuery(LegacyCapacitor.CAPTURE_IMAGE_SQL, arrayOf(id)).use { c ->
                if (!c.moveToFirst()) null else decode(c.getString(0))?.let { it to c.getString(1)?.let(::decode) }
            }
        }
    } catch (e: Exception) {
        null
    }

    /** One held document's bytes; null when its file is gone or can't be decoded. */
    fun document(id: String): ByteArray? =
        File(uploadsDir, id + LegacyCapacitor.UPLOAD_BODY).takeIf { it.exists() }?.let { decode(it.readText()) }

    /** The database (and the files SQLite keeps beside it) and the held documents. */
    fun delete() {
        dbFile.delete()
        LegacyCapacitor.DB_SIDECARS.forEach { File(dbFile.path + it).delete() }
        uploadsDir.deleteRecursively()
    }

    fun manifest(): LegacyManifest? = manifestFile.takeIf { it.exists() }?.let { LegacyManifest.fromJson(it.readText()) }

    fun saveManifest(m: LegacyManifest) = OfflineStore.writeAtomically(manifestFile, m.toJson().toByteArray())

    private fun documentMetas(): List<File> =
        uploadsDir.listFiles { f -> f.name.endsWith(LegacyCapacitor.UPLOAD_META) }.orEmpty().sortedBy { it.name }

    private fun documentBodies(): List<File> =
        uploadsDir.listFiles { f -> f.name.endsWith(LegacyCapacitor.UPLOAD_BODY) }.orEmpty().sortedBy { it.name }

    private fun open() = SQLiteDatabase.openDatabase(dbFile.path, null, SQLiteDatabase.OPEN_READONLY or SQLiteDatabase.NO_LOCALIZED_COLLATORS)

    private fun SQLiteDatabase.rows(sql: String): List<Map<String, String?>> = rawQuery(sql, null).use { c ->
        val out = mutableListOf<Map<String, String?>>()
        while (c.moveToNext()) out += c.columnNames.mapIndexed { i, name -> name to (if (c.isNull(i)) null else c.getString(i)) }.toMap()
        out
    }

    private fun decode(base64: String): ByteArray? = runCatching { Base64.getMimeDecoder().decode(base64.substringAfter(',')) }.getOrNull()

    companion object {
        fun of(context: Context) = LegacyCapacitorFiles(
            context.getDatabasePath(LegacyCapacitor.DB_FILE),
            File(context.filesDir, LegacyCapacitor.UPLOADS_DIR),
            File(context.filesDir, MANIFEST),
        )

        /** App-wide, not per user: the old files belong to whoever imported them. */
        const val MANIFEST = "legacy-import.json"
    }
}

/**
 * The previous app's stored Supabase session (05 §29.3 step 2), read only: `@aparajita/capacitor-secure-storage` kept it
 * in SharedPreferences [LegacySession.ANDROID_PREFS], encrypted under an AndroidKeyStore key of the same alias (the
 * format is in core's LegacySession). [read] gives the session texts it could decrypt; nothing is written or removed.
 */
class LegacyCapacitorSession(
    private val entries: () -> Map<String, String>,
    private val decrypt: (alias: String, value: String) -> String?,
) {
    fun read(): List<String> = runCatching { entries() }.getOrDefault(emptyMap())
        .filterKeys(LegacySession::isSessionKey)
        .mapNotNull { (alias, value) -> runCatching { decrypt(alias, value) }.getOrNull() }

    companion object {
        fun of(context: Context) = LegacyCapacitorSession(
            entries = {
                context.getSharedPreferences(LegacySession.ANDROID_PREFS, Context.MODE_PRIVATE).all
                    .mapNotNull { (k, v) -> (v as? String)?.let { k to it } }.toMap()
            },
            decrypt = { alias, value -> keyStoreKey(alias)?.let { decryptWith(it, value) } },
        )

        private fun keyStoreKey(alias: String): SecretKey? {
            val ks = java.security.KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            return (ks.getEntry(alias, null) as? java.security.KeyStore.SecretKeyEntry)?.secretKey
        }

        private const val BASE64_FLAGS = android.util.Base64.NO_PADDING or android.util.Base64.NO_WRAP

        /** One stored value, `base64(ciphertext) U+0010 base64(iv)`, AES/GCM with a 128-bit tag; null when it doesn't open. */
        fun decryptWith(key: SecretKey, value: String): String? {
            val parts = value.split(LegacySession.ANDROID_IV_SEPARATOR)
            if (parts.size != 2) return null
            return runCatching {
                // Decrypt legacy bytes with their stored IV; this path never encrypts or generates a nonce.
                val cipher = Cipher.getInstance("AES/GCM/NoPadding") // nosemgrep: kotlin.lang.security.gcm-detection.gcm-detection
                cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, android.util.Base64.decode(parts[1], BASE64_FLAGS))) // nosemgrep: kotlin.lang.security.gcm-detection.gcm-detection
                String(cipher.doFinal(android.util.Base64.decode(parts[0], BASE64_FLAGS)), Charsets.UTF_8)
            }.getOrNull()
        }
    }
}

/**
 * The first-launch flow for one signed-in user's store (05 §29.3): the notice that keeps the files, the import the owner
 * asks for ("Upload them"), "Delete them", "Keep them for now", and removing the old files once everything imported is
 * accepted or discarded. The import runs only when the old app's stored session is this user's ([owner] Same, step 2):
 * another account's work, or work whose account can't be read, is never uploaded under this one.
 */
class LegacyImportFlow(
    private val store: OfflineStore,
    private val files: LegacyCapacitorFiles,
    private val now: () -> Long = System::currentTimeMillis,
    /** The old app's stored session texts ([LegacyCapacitorSession.read]); none read means [LegacyOwner.Unknown]. */
    private val sessions: () -> List<String> = { emptyList() },
) {
    private val importer = LegacyImporter(store.engine, store.outbox, store.mirror, now)

    /** Whose work the old files hold, read once per store from the old app's session (first in [check]). */
    val owner: LegacyOwner by lazy { LegacySession.ownership(sessions(), store.userId) }

    private fun readOwner(): LegacyOwner = owner

    /** On opening the store: settle a finished import, or show the notice; nothing is deleted that wasn't sent. */
    fun check() {
        val manifest = files.manifest()
        if (manifest != null) {
            store.setLegacyNotice(null)
            if (manifest.userId == store.userId) settle()
            return
        }
        if (!files.present()) return store.setLegacyNotice(null)
        val found = files.read()?.found ?: return // unreadable: keep the files, say nothing we can't count
        if (found.isEmpty) {
            files.delete() // no queued rows and no held document files at all: nothing to keep
            store.setLegacyNotice(null)
        } else {
            // Read whose work this is now, off the main thread (MyTailLogApp.offline runs check on Dispatchers.IO): the
            // keystore load and decrypt must not run in a frame when the Waiting screen first asks.
            readOwner()
            store.setLegacyNotice(found.notice())
        }
    }

    /** The import may run once this phone has pulled: an old mark-done takes its base from the pulled item. */
    fun canImport(state: SyncState): Boolean = owner == LegacyOwner.Same && state.pulled && state.legacyNotice != null

    /** "Keep them for now": the notice goes until the next launch; the files stay untouched. */
    fun keepForNow() = store.setLegacyNotice(null)

    /**
     * Moves the old changes, pages and documents into this user's outbox and file jobs; the old files stay until every
     * one is accepted or discarded. Returns the welcome line, or null when there was nothing to import.
     */
    fun import(): String? {
        if (owner != LegacyOwner.Same) return null // never another account's work, nor work whose account is unknown
        if (store.mirror.cursor() <= 0) return null // before the first pull every old mark-done would be refused for its base
        if (files.manifest() != null) return null
        val snapshot = files.read() ?: return null
        val found = snapshot.found
        if (found.isEmpty) return null
        // Never create a cleanup manifest that omits an unreadable original.
        if (found.unreadableDocuments > 0 || found.captures.any { files.image(it.id)?.first?.isNotEmpty() != true }
            || found.documents.any { files.document(it.id)?.isNotEmpty() != true }) {
            store.setLegacyNotice("Some files from the previous version couldn't be read. Nothing was imported or deleted. Contact support@mytaillog.com for help.")
            return null
        }
        val mutationIds = mutableListOf<String>()
        val fileJobIds = mutableListOf<String>()
        // Pages a stopped import already moved: their file jobs join the manifest, and their (same) batch is closed below.
        val held = store.pageJobs().associateBy { it.pageId }

        for (batch in LegacyImport.batches(found.captures)) {
            val target = ScanTarget(batch.aircraftId, store.mirror.tailNumber(batch.aircraftId) ?: "", batch.logbookId, bookFor(batch.logbookId), batch.handwritten)
            var inBatch = 0
            for (page in batch.pages) {
                mutationIds += page.id
                val already = held[page.id]
                if (already != null) { fileJobIds += already.id; inBatch++; continue } // imported before the app stopped
                val (jpeg, thumb) = files.image(page.id) ?: continue
                fileJobIds += store.addPage(target, batch.batchId, jpeg, thumb, null, pageId = page.id, capturedAt = page.capturedAt).first
                inBatch++
            }
            if (inBatch > 0) {
                mutationIds += batch.batchId
                store.finishSession(batch.batchId) // queues batch.create once; a retry finds it queued
            }
        }
        for (doc in found.documents) {
            fileJobIds += doc.id
            if (store.outbox.outboxQueries.fileById(doc.id).executeAsOneOrNull() != null) continue
            val bytes = files.document(doc.id) ?: continue
            val meta = buildJsonObject { put("type", doc.type); put("title", doc.title); put("fileName", doc.fileName); put("mimeType", doc.mimeType) }
            store.addFile(OfflineStore.DOCUMENT, doc.aircraftId, File(store.dir, "outbox/docs/${doc.id}"), bytes, meta, jobId = doc.id)
        }
        mutationIds += importer.importActions(found.actions).ids
        files.saveManifest(LegacyManifest(store.userId, mutationIds.distinct(), fileJobIds.distinct(), now()))
        importer.log("Imported from the previous version: ${LegacyImport.amounts(found.changes, found.pages, found.documents.size)}.")
        found.unreadableLine()?.let(importer::log)
        store.setLegacyNotice(null)
        store.refresh()
        return found.welcome()
    }

    /** "Delete them" (asked first): the old files go and nothing is imported. */
    fun discard() {
        val found = files.read()?.found
        files.delete()
        files.manifestFile.delete()
        found?.let { importer.log("Deleted from the previous version: ${LegacyImport.amounts(it.changes, it.pages, it.documentCount)}.") }
        store.setLegacyNotice(null)
        store.refresh()
    }

    /** After a sync: when everything imported has been accepted or discarded, the old files go (05 §29.3 step 6). */
    fun settle() {
        val manifest = files.manifest()?.takeIf { it.userId == store.userId } ?: return
        if (!importer.settled(manifest)) return
        files.delete()
        files.manifestFile.delete()
        importer.log("The previous version's files were removed from this phone.")
    }

    /** "Airframe logbook", as M-SCAN-01 names it; "Logbook" when this phone hasn't pulled the book. */
    private fun bookFor(logbookId: String): String {
        val row = store.mirror.raw("logbook", logbookId) ?: return "Logbook"
        fun s(k: String) = (row[k] as? kotlinx.serialization.json.JsonPrimitive)?.contentOrNull
        return bookName(s("type") ?: "Logbook", s("title"))
    }
}
