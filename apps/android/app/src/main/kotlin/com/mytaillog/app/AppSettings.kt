package com.mytaillog.app

import android.content.Context
import android.content.SharedPreferences
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/** Appearance (14-decisions C8, M6.5): follow the phone, or always light (reads best outdoors), or always dark. */
enum class Appearance { System, Light, Dark }

/** The page cache limit (06 M-SYS-02 › On this phone): 500 MB, 1 GB, 2 GB or no limit. */
enum class CacheCeiling(val bytes: Long?) {
    MB500(500_000_000), GB1(1_000_000_000), GB2(2_000_000_000), None(null);

    companion object { val DEFAULT = MB500 }
}

/**
 * This phone's Settings choices, kept in SharedPreferences (they are per device, never synced) and exposed as flows so
 * the theme and the offline store follow a change at once. They survive sign-out: they belong to the phone.
 * [onCacheCeiling] passes a new page cache limit on to the page image cache (PrefsCacheSettings, 05 §7.3).
 */
class AppSettings(private val prefs: SharedPreferences, private val onCacheCeiling: ((Long?) -> Unit)? = null) {
    constructor(context: Context) : this(context.getSharedPreferences("settings", Context.MODE_PRIVATE))

    private val _appearance = MutableStateFlow(read(APPEARANCE, Appearance.System))
    val appearance: StateFlow<Appearance> = _appearance.asStateFlow()

    private val _cacheCeiling = MutableStateFlow(read(CACHE_CEILING, CacheCeiling.DEFAULT))
    val cacheCeiling: StateFlow<CacheCeiling> = _cacheCeiling.asStateFlow()

    fun setAppearance(value: Appearance) {
        prefs.edit().putString(APPEARANCE, value.name).apply()
        _appearance.value = value
    }

    fun setCacheCeiling(value: CacheCeiling) {
        prefs.edit().putString(CACHE_CEILING, value.name).apply()
        _cacheCeiling.value = value
        onCacheCeiling?.invoke(value.bytes)
    }

    private inline fun <reified E : Enum<E>> read(key: String, default: E): E =
        prefs.getString(key, null)?.let { name -> enumValues<E>().firstOrNull { it.name == name } } ?: default

    private companion object {
        const val APPEARANCE = "appearance"
        const val CACHE_CEILING = "cache_ceiling"
    }
}

/** Whether the theme is dark for this choice, given the phone's own setting. */
fun Appearance.isDark(systemDark: Boolean): Boolean = when (this) {
    Appearance.System -> systemDark
    Appearance.Light -> false
    Appearance.Dark -> true
}
