package de.vensin.neopin.boot

import android.app.ActivityManager
import android.content.Context
import android.util.Log
import expo.modules.location.AppForegroundedSingleton
import expo.modules.location.services.LocationTaskService
import expo.modules.location.taskConsumers.LocationTaskConsumer
import expo.modules.taskmanager.TaskService

private const val TAG = "NeoPinBoot"

// Where expo-task-manager keeps its registered tasks, one entry per app scope key.
private const val TASKS_PREFS = "TaskManagerModule"

// After a restart of the phone expo-task-manager registers the background location task again on
// its own, but expo-location only starts the foreground service for it while the app is in front.
// Without the service Android hands the app a position only a few times an hour and treats the
// process as an empty one it may kill at any time. Right after BOOT_COMPLETED Android still allows
// a foreground service to start, so this does what opening the app would have done.
object LocationRestart {
  // True if there was a background location task to restart.
  fun restart(context: Context): Boolean {
    val app = context.applicationContext
    // Restores the persisted tasks once per process, the same way expo's own boot receiver does.
    val taskService = TaskService(app)
    val consumers = app.getSharedPreferences(TASKS_PREFS, Context.MODE_PRIVATE).all.keys
      .flatMap { taskService.getTaskConsumers(it) }
      .filterIsInstance<LocationTaskConsumer>()
    if (consumers.isEmpty()) {
      Log.i(TAG, "No background location task to restart")
      return false
    }

    // setOptions restarts the updates and the foreground service with the task's stored options.
    // It skips the service while the app counts as in the background, so it counts as in front
    // for the length of this call.
    val wasForegrounded = AppForegroundedSingleton.isForegrounded
    AppForegroundedSingleton.isForegrounded = true
    try {
      consumers.forEach { it.setOptions(emptyMap()) }
    } catch (e: RuntimeException) {
      Log.w(TAG, "Background location could not be restarted", e)
    } finally {
      AppForegroundedSingleton.isForegrounded = wasForegrounded
    }
    Log.i(TAG, "Restarted ${consumers.size} background location task(s)")
    return true
  }

  // Whether the location service runs in the foreground, with its notification.
  @Suppress("DEPRECATION") // Still returns the app's own services, which is all this needs.
  fun serviceRunning(context: Context): Boolean {
    val manager = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager ?: return false
    return manager.getRunningServices(Int.MAX_VALUE).any {
      it.service.className == LocationTaskService::class.java.name && it.foreground
    }
  }
}
