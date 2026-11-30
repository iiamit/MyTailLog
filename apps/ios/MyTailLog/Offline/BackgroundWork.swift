import BackgroundTasks
import UIKit
import UserNotifications

/// Background work (05 §9): the upload session's relaunch events, a BGAppRefreshTask that pushes and pulls, and a
/// BGProcessingTask (network required) for queued work the app left behind: held pages and unsent changes.
final class AppDelegate: NSObject, UIApplicationDelegate {
    static let refreshId = "com.mytaillog.sync.refresh"
    static let processId = "com.mytaillog.sync.process"

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: Self.refreshId, using: .main) { task in
            Self.run(task)
        }
        BGTaskScheduler.shared.register(forTaskWithIdentifier: Self.processId, using: .main) { task in
            Self.run(task)
        }
        // A background relaunch for the upload session needs the signed-in user's store before any scene exists.
        MainActor.assumeIsolated { _ = Self.openStore() }
        UNUserNotificationCenter.current().delegate = self
        // The actions the server's pushes name (05 §10.2, 06 M-SCAN-04). Registering asks nothing of the owner.
        UNUserNotificationCenter.current().setNotificationCategories(PushCategory.all)
        return true
    }

    // APNs (05 §10): the token goes to POST /api/push through Push.

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        Task { @MainActor in await Push.shared.didRegister(deviceToken) }
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        let message = error.localizedDescription
        MainActor.assumeIsolated { Push.shared.didFail(message) }
    }

    /// A silent `sync` push, or an alert with `content-available`: pull the change behind it (05 §6.7) within the
    /// background time the system gives.
    func application(_ application: UIApplication, didReceiveRemoteNotification userInfo: [AnyHashable: Any]) async -> UIBackgroundFetchResult {
        guard PushActions.shouldPull(userInfo), let store = Self.openStore() else { return .noData }
        let before = store.revision
        _ = await store.sync()
        return store.revision != before ? .newData : .noData
    }

    func application(_ application: UIApplication, handleEventsForBackgroundURLSession identifier: String, completionHandler: @escaping () -> Void) {
        MainActor.assumeIsolated {
            Uploader.backgroundCompletion = completionHandler
            _ = Self.openStore()
        }
    }

    @MainActor
    static func openStore() -> OfflineStore? {
        if let s = OfflineStore.current { return s }
        guard let session = SessionStore.shared.session, let userId = session.userId else { return nil }
        let store = OfflineStore.open(userId: userId, apiURL: StatusAPI.fromBundle().apiURL)
        store.token = {
            let fresh = try await SessionStore.shared.currentSession()
            guard fresh.userId == userId else { throw AuthError.rejected }
            return fresh.accessToken
        }
        return store
    }

    private static func run(_ task: BGTask) {
        schedule()
        let work = Task { @MainActor in
            let completed = await openStore()?.sync() ?? false
            task.setTaskCompleted(success: completed && !Task.isCancelled)
        }
        task.expirationHandler = { work.cancel() }
    }

    /// Called when the app goes to the background: the refresh every 30 min at the earliest, and the processing task
    /// only when something is waiting.
    @MainActor
    static func schedule() {
        let refresh = BGAppRefreshTaskRequest(identifier: refreshId)
        refresh.earliestBeginDate = Date(timeIntervalSinceNow: 30 * 60)
        try? BGTaskScheduler.shared.submit(refresh)
        guard let s = OfflineStore.current, !s.items.isEmpty || !s.files.isEmpty else { return }
        let process = BGProcessingTaskRequest(identifier: processId)
        process.requiresNetworkConnectivity = true
        try? BGTaskScheduler.shared.submit(process)
    }
}

extension AppDelegate: UNUserNotificationCenterDelegate {
    /// A reminder that arrives while the app is open still shows; the inbox has it too.
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async
        -> UNNotificationPresentationOptions { [.banner, .list, .sound] }

    /// Tapping a notification, Mark done, Review and Plan the visit open its `deepLink` (the server's `data.deepLink`,
    /// 05 §5.5); Remind me queues the snooze in the background, offline too; Later dismisses (05 §10.2).
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                            withCompletionHandler completionHandler: @escaping @Sendable () -> Void) {
        let request = response.notification.request
        let info = request.content.userInfo
        let link = info["deepLink"] as? String
        let aircraftId = info["aircraftId"] as? String ?? AppLinks.parse(link)?.aircraftId
        let items = PushActions.items(info)
        let requestId = request.identifier
        let thread = request.content.threadIdentifier
        let action = PushActions.response(response.actionIdentifier)
        // UIKit saves app state after completion; finish on its main thread.
        Task { @MainActor in
            switch action {
            case .open:
                LinkInbox.shared.pending = AppLinks.parse(link) ?? AppLinks.parse(AppLinks.root)
            case .snooze(let f):
                _ = await PushActions.snooze(f, aircraftId: aircraftId, items: items, requestId: requestId, thread: thread,
                                             store: Self.openStore())
            case .dismiss:
                break
            }
            completionHandler()
        }
    }
}
