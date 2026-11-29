package com.mytaillog.app

import android.content.Context

// Throwaway (TST-09): a seeded NewApi error (Context.getDisplay is API 30, minSdk is 29) to show
// that :app:lintDebug fails on a new issue the baseline does not list. Reverted in the next commit.
internal fun lintGateSeed(context: Context): Int = context.display.displayId
