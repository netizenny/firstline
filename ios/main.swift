import CoreLocation
import UIKit
import WebKit

// Saves every GPS fix to a file as it arrives, also while the phone is locked. The web page is frozen then, so it collects them later.
final class Recorder: NSObject, CLLocationManagerDelegate {
    private let gps = CLLocationManager()
    private let file = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("fixes.jsonl")
    private var waiting: [String] = [] // one JSON object per fix, not yet stored by the page
    private var ride: Int64?, seg = 0, since = Date()
    private var session: Any? // CLBackgroundActivitySession, iOS 17 and later

    override init() {
        super.init()
        if let text = try? String(contentsOf: file, encoding: .utf8) {
            // a dead battery can cut the last line short
            waiting = text.split(separator: "\n").map(String.init).filter { (try? JSONSerialization.jsonObject(with: Data($0.utf8))) != nil }
        }
        rewrite()
        gps.delegate = self
        gps.desiredAccuracy = kCLLocationAccuracyBest
        gps.activityType = .fitness
        gps.pausesLocationUpdatesAutomatically = false
        gps.allowsBackgroundLocationUpdates = true
        gps.showsBackgroundLocationIndicator = true
    }

    func reply(to message: [String: Any]) -> String {
        switch message["what"] as? String {
        case "start":
            guard let r = (message["ride"] as? NSNumber)?.int64Value, let s = (message["seg"] as? NSNumber)?.intValue else { break }
            if ride == r && seg == s { break } // the page reloaded during a ride
            ride = r; seg = s; since = Date()
            if gps.authorizationStatus == .notDetermined { gps.requestWhenInUseAuthorization() }
            begin()
        case "stop":
            ride = nil
            gps.stopUpdatingLocation()
            if #available(iOS 17, *) { (session as? CLBackgroundActivitySession)?.invalidate() }
            session = nil
        case "fixes":
            let blocked = [.denied, .restricted].contains(gps.authorizationStatus)
            return "{\"blocked\":\(blocked),\"fixes\":[\(waiting.prefix(5000).joined(separator: ","))]}"
        case "saved":
            waiting.removeFirst(min(waiting.count, (message["count"] as? NSNumber)?.intValue ?? 0))
            rewrite()
        default: break
        }
        return "{\"ride\":\(ride.map(String.init) ?? "null"),\"seg\":\(seg)}"
    }

    private func begin() {
        guard ride != nil, [.authorizedWhenInUse, .authorizedAlways].contains(gps.authorizationStatus) else { return }
        if #available(iOS 17, *), session == nil { session = CLBackgroundActivitySession() }
        gps.startUpdatingLocation()
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) { begin() }
    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {} // no signal yet: the phone keeps trying

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let ride = ride else { return }
        var lines = ""
        for l in locations where l.timestamp >= since && l.horizontalAccuracy >= 0 { // the first fix can be an old one
            let fix: [String: Any] = [
                "ride": ride, "seg": seg, "t": Int64(l.timestamp.timeIntervalSince1970 * 1000),
                "lat": l.coordinate.latitude, "lon": l.coordinate.longitude, "acc": l.horizontalAccuracy,
                "alt": l.verticalAccuracy > 0 ? l.altitude as Any : NSNull(), "spd": l.speed >= 0 ? l.speed as Any : NSNull(),
            ]
            guard let data = try? JSONSerialization.data(withJSONObject: fix) else { continue }
            let line = String(decoding: data, as: UTF8.self)
            waiting.append(line)
            lines += line + "\n"
        }
        guard !lines.isEmpty, let out = try? FileHandle(forWritingTo: file) else { return }
        defer { try? out.close() }
        _ = try? out.seekToEnd()
        try? out.write(contentsOf: Data(lines.utf8))
    }

    private func rewrite() {
        // readable after the first unlock, so saving works while locked
        try? Data(waiting.map { $0 + "\n" }.joined().utf8).write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
}

// Serves the same files as the website, from inside the app.
final class Files: NSObject, WKURLSchemeHandler {
    static let types = ["html": "text/html", "js": "text/javascript", "css": "text/css", "png": "image/png", "woff2": "font/woff2", "webmanifest": "application/manifest+json"]
    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        let url = task.request.url!
        let file = Bundle.main.bundleURL.appendingPathComponent("web" + (url.path == "/" || url.path.isEmpty ? "/index.html" : url.path))
        let data = try? Data(contentsOf: file)
        let head = ["Content-Type": Files.types[file.pathExtension] ?? "text/plain"]
        task.didReceive(HTTPURLResponse(url: url, statusCode: data == nil ? 404 : 200, httpVersion: nil, headerFields: head)!)
        task.didReceive(data ?? Data())
        task.didFinish()
    }
    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}

final class Screen: UIViewController, WKScriptMessageHandlerWithReply, WKNavigationDelegate, WKUIDelegate {
    private(set) var web: WKWebView!
    private var closed = false

    override func loadView() {
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(Files(), forURLScheme: "firstline")
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "phone")
        web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        web.uiDelegate = self
        web.scrollView.contentInsetAdjustmentBehavior = .never // the page handles the notch
        web.isOpaque = false
        web.backgroundColor = UIColor(red: 0.949, green: 0.969, blue: 0.980, alpha: 1)
        view = web
        load()
    }

    private func load() { closed = false; web.load(URLRequest(url: URL(string: "firstline://app/")!)) }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        replyHandler(recorder.reply(to: message.body as? [String: Any] ?? [:]), nil)
    }

    // iPhones close hidden pages to free memory. The recording goes on, and the page picks it up again.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        closed = true
        if UIApplication.shared.applicationState == .active { load() }
    }
    func reopen() { if closed { load() } }

    private func box(_ text: String, _ buttons: [(String, UIAlertAction.Style, () -> Void)]) {
        let box = UIAlertController(title: nil, message: text, preferredStyle: .alert)
        for (title, style, done) in buttons { box.addAction(UIAlertAction(title: title, style: style) { _ in done() }) }
        present(box, animated: true)
    }
    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        box(message, [("OK", .default, completionHandler)])
    }
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        box(message, [("Cancel", .cancel, { completionHandler(false) }), ("Delete", .destructive, { completionHandler(true) })]) // the page only asks before deleting
    }
}

@objc(SceneDelegate) final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private let screen = Screen()

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        window = UIWindow(windowScene: scene)
        window?.overrideUserInterfaceStyle = .light
        window?.rootViewController = screen
        window?.makeKeyAndVisible()
        #if SELFTEST
        listenForTests(screen)
        #endif
    }
    func sceneDidBecomeActive(_ scene: UIScene) { screen.reopen() }
}

@objc(AppDelegate) final class AppDelegate: UIResponder, UIApplicationDelegate {}

let recorder = Recorder() // outlives the screen
_ = UIApplicationMain(CommandLine.argc, CommandLine.unsafeArgv, nil, "AppDelegate")
