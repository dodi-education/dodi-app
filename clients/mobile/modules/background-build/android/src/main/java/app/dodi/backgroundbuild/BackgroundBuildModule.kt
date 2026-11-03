package app.dodi.backgroundbuild

import android.content.Intent
import androidx.core.content.ContextCompat
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Keeps a Game Studio build alive while the parent uses other apps: a dataSync
 * foreground service holds the process (and the JS runtime running the build)
 * and shows the build's progress as an ongoing notification.
 */
class BackgroundBuildModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("BackgroundBuild")
    Events("onExpire")

    OnCreate {
      BuildForegroundService.onTimeout = { sendEvent("onExpire") }
    }

    OnDestroy {
      BuildForegroundService.onTimeout = null
    }

    AsyncFunction("start") { title: String, subtitle: String ->
      val context = appContext.reactContext ?: return@AsyncFunction "none"
      BuildNotification.title = title
      val intent = Intent(context, BuildForegroundService::class.java)
        .putExtra(BuildForegroundService.EXTRA_SUBTITLE, subtitle)
      ContextCompat.startForegroundService(context, intent)
      "foreground-service"
    }

    Function("update") { progress: Double, subtitle: String ->
      val context = appContext.reactContext ?: return@Function
      BuildNotification.update(context, subtitle, (progress * 100).toInt())
    }

    Function("finish") { _: Boolean ->
      val context = appContext.reactContext ?: return@Function
      context.stopService(Intent(context, BuildForegroundService::class.java))
    }
  }
}
