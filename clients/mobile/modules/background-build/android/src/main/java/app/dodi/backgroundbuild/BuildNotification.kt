package app.dodi.backgroundbuild

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import androidx.core.app.NotificationCompat

/** The ongoing "building your game" notification, shared by the service and the module. */
object BuildNotification {
  const val ID = 4711
  private const val CHANNEL_ID = "dodi-builds"

  @Volatile var title: String = ""

  fun ensureChannel(context: Context) {
    val manager = context.getSystemService(NotificationManager::class.java)
    if (manager.getNotificationChannel(CHANNEL_ID) == null) {
      manager.createNotificationChannel(
        NotificationChannel(CHANNEL_ID, "Game builds", NotificationManager.IMPORTANCE_LOW),
      )
    }
  }

  fun build(context: Context, subtitle: String, progress: Int): Notification {
    val launch = context.packageManager.getLaunchIntentForPackage(context.packageName)
    val content = launch?.let { PendingIntent.getActivity(context, 0, it, PendingIntent.FLAG_IMMUTABLE) }
    return NotificationCompat.Builder(context, CHANNEL_ID)
      .setSmallIcon(context.applicationInfo.icon)
      .setContentTitle(title)
      .setContentText(subtitle)
      .setProgress(100, progress, false)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setContentIntent(content)
      .setCategory(NotificationCompat.CATEGORY_PROGRESS)
      .build()
  }

  /** Posts an update straight to the notification manager (works while backgrounded). */
  fun update(context: Context, subtitle: String, progress: Int) {
    context.getSystemService(NotificationManager::class.java).notify(ID, build(context, subtitle, progress))
  }
}
