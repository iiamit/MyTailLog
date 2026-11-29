package com.mytaillog.app

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.work.ListenableWorker
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.testing.TestListenableWorkerBuilder
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * REL-02: SyncWorker under the device's real WorkManager (05 §9). Signed out, there is nothing to sync, so the job
 * must finish cleanly rather than retry forever; the hourly job stays unique however often it is scheduled; and a
 * one-off expedited sync (a foreground dataSync job on this API level) runs to the end.
 */
@RunWith(AndroidJUnit4::class)
class WorkManagerSmokeTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val work get() = WorkManager.getInstance(context)

    @After
    fun tearDown() = SyncWorker.cancel(context)

    @Test
    fun syncWorkerFinishesWhenSignedOut() = runBlocking {
        val worker = TestListenableWorkerBuilder<SyncWorker>(context).build()
        assertEquals(ListenableWorker.Result.success(), worker.doWork())
    }

    @Test
    fun theHourlySyncIsScheduledOnce() {
        repeat(3) { SyncWorker.periodic(context) }
        val jobs = work.getWorkInfosForUniqueWork("sync-periodic").get()
        assertEquals(1, jobs.size)
        assertEquals(WorkInfo.State.ENQUEUED, jobs.single().state)
    }

    @Test
    fun aOneOffSyncRunsToTheEnd() {
        SyncWorker.now(context)
        val deadline = System.currentTimeMillis() + 60_000
        var states: List<WorkInfo.State> = emptyList()
        while (System.currentTimeMillis() < deadline) {
            states = work.getWorkInfosForUniqueWork("sync-now").get().map { it.state }
            if (states.isNotEmpty() && states.all { it.isFinished }) break
            Thread.sleep(500)
        }
        assertTrue("sync-now states: $states", states.isNotEmpty() && states.all { it == WorkInfo.State.SUCCEEDED })
    }
}
