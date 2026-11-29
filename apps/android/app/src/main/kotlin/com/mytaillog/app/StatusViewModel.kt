package com.mytaillog.app

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.mytaillog.core.api.AircraftAccess
import com.mytaillog.core.api.AircraftRole
import com.mytaillog.core.api.StatusSnapshot
import com.mytaillog.core.domain.due.OfflineStatus
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/**
 * What Status shows. [snapshot] is the server's (09 §3.12: the server is the authority) with this phone's waiting
 * changes laid over it (NAT-07): a flight logged or an item marked done offline moves hours left, the item and the
 * Verdict at once. [onThisPhone] says the result differs from the server's, and [localItems] names the items that
 * moved; both clear when the next snapshot counts the changes. It stays on screen while a refresh runs or after one
 * fails. [failed] with no snapshot is the error state.
 */
data class StatusUi(
    val aircraft: List<AircraftAccess> = emptyList(),
    val currentId: String? = null,
    val snapshot: StatusSnapshot? = null,
    val loading: Boolean = true,
    val failed: Boolean = false,
    val onThisPhone: Boolean = false,
    val localItems: Set<String> = emptySet(),
) {
    val current: AircraftAccess? get() = aircraft.firstOrNull { it.aircraft.id == currentId }
    val noAircraft: Boolean get() = !loading && !failed && aircraft.isEmpty()
}

/**
 * Loads the aircraft list and the current aircraft's status snapshot (the server's answer, or the last one this phone
 * kept), then shows it through [local]: the one read path that lays the outbox over it (core offlineStatus, 09 §3.12).
 * Every write goes through the outbox, so [outboxChanged] after any write re-reads Status from the same place.
 */
class StatusViewModel(
    private val loadAircraft: suspend () -> List<AircraftAccess>,
    private val loadStatus: suspend (String) -> StatusSnapshot,
    /** The snapshot with this phone's waiting changes applied; null shows the server's snapshot as it is. */
    private val local: suspend (StatusSnapshot) -> OfflineStatus? = { null },
) : ViewModel() {
    private val state = MutableStateFlow(StatusUi())
    val ui: StateFlow<StatusUi> = state.asStateFlow()
    /** The server's snapshots by aircraft, never the adjusted ones: an adjustment is always made over the server's. */
    private val cache = mutableMapOf<String, StatusSnapshot>()
    private var job: Job? = null
    private var localJob: Job? = null

    /** The server's [snap] as this phone shows it, and whether that differs. A failed adjustment shows the server's. */
    private suspend fun shown(snap: StatusSnapshot): Triple<StatusSnapshot, Boolean, Set<String>> {
        val adjusted = try { local(snap) } catch (e: CancellationException) { throw e } catch (_: Exception) { null }
        return if (adjusted == null || !adjusted.onThisPhone) Triple(snap, false, emptySet())
        else Triple(snap.copy(body = adjusted.body), true, adjusted.items)
    }

    /** The outbox changed (a write, a send, a refusal): show the current snapshot with what is waiting now. */
    fun outboxChanged() {
        val id = state.value.currentId ?: return
        val server = cache[id] ?: return
        localJob?.cancel()
        localJob = viewModelScope.launch {
            val (snap, onPhone, items) = shown(server)
            state.update { if (it.currentId == id) it.copy(snapshot = snap, onThisPhone = onPhone, localItems = items) else it }
        }
    }

    init {
        refresh()
    }

    /** Pull to refresh and Retry: the list and the current aircraft's snapshot again. */
    fun refresh() = load(state.value.currentId)

    fun select(aircraftId: String) {
        if (aircraftId == state.value.currentId) return
        state.update { it.copy(currentId = aircraftId, snapshot = cache[aircraftId], onThisPhone = false, localItems = emptySet(), failed = false) }
        outboxChanged() // the kept snapshot with this phone's changes, while the server is asked again
        load(aircraftId)
    }

    private fun load(preferred: String?) {
        job?.cancel()
        job = viewModelScope.launch {
            state.update { it.copy(loading = true, failed = false) }
            try {
                val list = loadAircraft()
                val id = preferred?.takeIf { p -> list.any { it.aircraft.id == p } } ?: defaultAircraft(list)
                state.update { s ->
                    val keep = s.snapshot?.takeIf { it.body.aircraftId == id && s.currentId == id }
                    if (keep != null) s.copy(aircraft = list, currentId = id)
                    else s.copy(aircraft = list, currentId = id, snapshot = id?.let(cache::get), onThisPhone = false, localItems = emptySet())
                }
                if (id == null) {
                    state.update { it.copy(loading = false) }
                    return@launch
                }
                val server = loadStatus(id)
                cache[id] = server
                localJob?.cancel()
                val (snap, onPhone, items) = shown(server)
                state.update { it.copy(snapshot = snap, onThisPhone = onPhone, localItems = items, loading = false) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                state.update { it.copy(loading = false, failed = true) }
            }
        }
    }
}

/** Until the hangar (M-HANGAR-01) remembers a choice: the user's own aircraft first, the demo last. */
fun defaultAircraft(list: List<AircraftAccess>): String? =
    (list.firstOrNull { it.role == AircraftRole.Owner && !it.aircraft.isDemo } ?: list.firstOrNull { !it.aircraft.isDemo } ?: list.firstOrNull())
        ?.aircraft?.id
