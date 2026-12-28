import SwiftUI

// Entry point. The station auto-launches this after install; it runs the test
// battery and uploads results to the Open Line backend.
@main
struct OpenLineDiagApp: App {
    @StateObject private var runner = TestRunner()
    var body: some Scene {
        WindowGroup {
            ContentView()
                .environmentObject(runner)
                .statusBarHidden(true)
        }
    }
}
