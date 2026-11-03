package app.dodi.backgroundbuild

import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.ServiceCompat

/**
 * The foreground service behind a running build. Started when the parent taps
 * Build (the app is in front, as Android requires) and stopped when the build
 * ends; progress updates go straight to the notification. Android 15 caps
 * dataSync services at 6 h a day: a timeout pauses the build at its checkpoint
 * instead of losing it.
 */
class BuildForegroundService : Service() {
  companion object {
    const val EXTRA_SUBTITLE = "subtitle"

    /** Set by the module: tells JS to pause the build. */
    @Volatile var onTimeout: (() -> Unit)? = null
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    BuildNotification.ensureChannel(this)
    ServiceCompat.startForeground(
      this,
      BuildNotification.ID,
      BuildNotification.build(this, intent?.getStringExtra(EXTRA_SUBTITLE) ?: "", 0),
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
        ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
      } else {
        0
      },
    )
    // A killed process doesn't come back by itself: the next launch offers to resume.
    return START_NOT_STICKY
  }

  override fun onTimeout(startId: Int, fgsType: Int) {
    onTimeout?.invoke()
    stopSelf()
  }
}
