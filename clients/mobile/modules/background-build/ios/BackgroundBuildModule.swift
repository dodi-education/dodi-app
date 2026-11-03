import BackgroundTasks
import ExpoModulesCore
import UIKit

/// Keeps a Game Studio build alive in the background.
///
/// iOS 26+ runs it as a BGContinuedProcessingTask: the user started the work,
/// the system shows its progress and lets it finish. Earlier versions get the
/// classic ~30 s background task; when it expires, JS pauses the build at its
/// checkpoint and resumes it when the app returns.
public class BackgroundBuildModule: Module {
  /// Matches the wildcard in Info.plist BGTaskSchedulerPermittedIdentifiers
  /// ("<bundle id>.build.*", app.config.ts); derived from the bundle identifier
  /// so the two can't drift apart.
  private static let identifierPrefix = "\(Bundle.main.bundleIdentifier ?? "app.dodi").build"

  private var shortTask: UIBackgroundTaskIdentifier = .invalid
  private var continuedTask: AnyObject?
  private var title = ""

  public func definition() -> ModuleDefinition {
    Name("BackgroundBuild")
    Events("onExpire")

    AsyncFunction("start") { (title: String, subtitle: String) -> String in
      self.title = title
      if #available(iOS 26.0, *) {
        if self.startContinuedProcessing(title: title, subtitle: subtitle) {
          return "continued-processing"
        }
      }
      return self.startShortTask()
    }.runOnQueue(.main)

    Function("update") { (progress: Double, subtitle: String) in
      DispatchQueue.main.async {
        if #available(iOS 26.0, *), let task = self.continuedTask as? BGContinuedProcessingTask {
          task.progress.completedUnitCount = Int64(progress * 100)
          task.updateTitle(self.title, subtitle: subtitle)
        }
      }
    }

    Function("finish") { (isSuccess: Bool) in
      DispatchQueue.main.async { self.finishAll(isSuccess: isSuccess) }
    }
  }

  @available(iOS 26.0, *)
  private func startContinuedProcessing(title: String, subtitle: String) -> Bool {
    let identifier = "\(Self.identifierPrefix).\(UUID().uuidString)"
    // Continued-processing tasks may be registered right before submitting.
    let registered = BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: .main) { [weak self] task in
      guard let self, let task = task as? BGContinuedProcessingTask else { return }
      self.continuedTask = task
      task.progress.totalUnitCount = 100
      task.expirationHandler = { [weak self] in
        self?.sendEvent("onExpire")
        self?.continuedTask = nil
      }
    }
    guard registered else { return false }
    let request = BGContinuedProcessingTaskRequest(identifier: identifier, title: title, subtitle: subtitle)
    // Run now or not at all: a build the system defers would start without the parent.
    request.strategy = .fail
    do {
      try BGTaskScheduler.shared.submit(request)
      return true
    } catch {
      return false
    }
  }

  private func startShortTask() -> String {
    endShortTask()
    shortTask = UIApplication.shared.beginBackgroundTask(withName: "dodi-build") { [weak self] in
      self?.sendEvent("onExpire")
      self?.endShortTask()
    }
    return "short-task"
  }

  private func endShortTask() {
    if shortTask != .invalid {
      UIApplication.shared.endBackgroundTask(shortTask)
      shortTask = .invalid
    }
  }

  private func finishAll(isSuccess: Bool) {
    if #available(iOS 26.0, *), let task = continuedTask as? BGContinuedProcessingTask {
      task.progress.completedUnitCount = task.progress.totalUnitCount
      task.setTaskCompleted(success: isSuccess)
    }
    continuedTask = nil
    endShortTask()
  }
}
