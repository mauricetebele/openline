import Foundation
import UIKit

enum TestStatus: String, Codable { case pending, pass, fail, skip }

struct TestItem: Identifiable {
    let id = UUID()
    let key: String
    let label: String
    var status: TestStatus = .pending
    var detail: String? = nil
    /// true = runs automatically (no tester input); false = interactive view.
    let auto: Bool
}

/// Config the station provisions. Resolved from, in order:
///  1. managed app config (MDM)  2. Documents/config.json (agent pushes via AFC)
///  3. bundled Config.plist (dev).
struct DiagConfig {
    var siteUrl: String
    var agentToken: String
    var serialNumber: String?
    var imei: String?
    var udid: String?
}

final class TestRunner: ObservableObject {
    @Published var tests: [TestItem] = [
        TestItem(key: "display",    label: "Display / dead pixels", auto: false),
        TestItem(key: "multitouch", label: "Multi-touch",           auto: false),
        TestItem(key: "vibration",  label: "Vibration / haptics",   auto: false),
        TestItem(key: "speaker",    label: "Speaker",               auto: false),
        TestItem(key: "biometrics", label: "Face ID / Touch ID",    auto: true),
        // Extend: cameras+flash, microphone, proximity, motion sensors, buttons,
        // Wi-Fi/network, GPS — see README.
    ]
    @Published var uploadState: String = ""

    let config: DiagConfig = TestRunner.loadConfig()

    func setStatus(_ key: String, _ status: TestStatus, detail: String? = nil) {
        if let i = tests.firstIndex(where: { $0.key == key }) {
            tests[i].status = status
            tests[i].detail = detail
        }
    }

    var allDone: Bool { tests.allSatisfy { $0.status != .pending } }

    // MARK: Upload
    func upload(completion: @escaping (Bool) -> Void) {
        guard let url = URL(string: config.siteUrl.trimmingCharacters(in: .init(charactersIn: "/")) + "/api/devices/functional-results") else {
            completion(false); return
        }
        let payload: [String: Any] = [
            "udid": config.udid ?? UIDevice.current.identifierForVendor?.uuidString ?? "",
            "serialNumber": config.serialNumber as Any,
            "imei": config.imei as Any,
            "platform": "ios",
            "appVersion": Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "1.0.0",
            "results": tests.map { ["key": $0.key, "label": $0.label, "status": $0.status.rawValue, "detail": $0.detail as Any] },
        ]
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("Bearer \(config.agentToken)", forHTTPHeaderField: "Authorization")
        req.httpBody = try? JSONSerialization.data(withJSONObject: payload)
        DispatchQueue.main.async { self.uploadState = "Uploading…" }
        URLSession.shared.dataTask(with: req) { _, resp, _ in
            let ok = (resp as? HTTPURLResponse)?.statusCode == 200
            DispatchQueue.main.async { self.uploadState = ok ? "Results sent ✓" : "Upload failed" ; completion(ok) }
        }.resume()
    }

    // MARK: Config resolution
    static func loadConfig() -> DiagConfig {
        // 1) Managed app config (MDM-pushed).
        if let m = UserDefaults.standard.dictionary(forKey: "com.apple.configuration.managed") {
            return DiagConfig(siteUrl: m["siteUrl"] as? String ?? "",
                              agentToken: m["agentToken"] as? String ?? "",
                              serialNumber: m["serialNumber"] as? String,
                              imei: m["imei"] as? String, udid: m["udid"] as? String)
        }
        // 2) Documents/config.json (agent pushes via house-arrest AFC).
        if let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first,
           let data = try? Data(contentsOf: docs.appendingPathComponent("config.json")),
           let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            return DiagConfig(siteUrl: j["siteUrl"] as? String ?? "",
                              agentToken: j["agentToken"] as? String ?? "",
                              serialNumber: j["serialNumber"] as? String,
                              imei: j["imei"] as? String, udid: j["udid"] as? String)
        }
        // 3) Bundled Config.plist (development).
        if let p = Bundle.main.path(forResource: "Config", ofType: "plist"),
           let d = NSDictionary(contentsOfFile: p) {
            return DiagConfig(siteUrl: d["siteUrl"] as? String ?? "",
                              agentToken: d["agentToken"] as? String ?? "",
                              serialNumber: nil, imei: nil, udid: nil)
        }
        return DiagConfig(siteUrl: "", agentToken: "", serialNumber: nil, imei: nil, udid: nil)
    }
}
