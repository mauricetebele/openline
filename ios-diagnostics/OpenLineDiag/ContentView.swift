import SwiftUI
import AudioToolbox
import LocalAuthentication

struct ContentView: View {
    @EnvironmentObject var runner: TestRunner
    @State private var active: TestItem? = nil

    var body: some View {
        NavigationStack {
            List {
                Section("Device") {
                    Text(runner.config.serialNumber ?? runner.config.imei ?? "Unknown device").font(.footnote).foregroundStyle(.secondary)
                }
                Section("Tests") {
                    ForEach(runner.tests) { t in
                        Button { run(t) } label: {
                            HStack {
                                statusIcon(t.status)
                                Text(t.label)
                                Spacer()
                                if let d = t.detail { Text(d).font(.caption2).foregroundStyle(.secondary) }
                            }
                        }.buttonStyle(.plain)
                    }
                }
                Section {
                    Button {
                        runner.upload { _ in }
                    } label: {
                        Label(runner.uploadState.isEmpty ? "Send results" : runner.uploadState, systemImage: "paperplane.fill")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(!runner.allDone)
                }
            }
            .navigationTitle("Open Line Diagnostics")
            .fullScreenCover(item: $active) { t in
                switch t.key {
                case "display":    DisplayTestView { pass in finish(t, pass) }
                case "multitouch": MultiTouchTestView { pass in finish(t, pass) }
                default: EmptyView()
                }
            }
            .alert(confirmText, isPresented: Binding(get: { pendingConfirm != nil }, set: { if !$0 { pendingConfirm = nil } })) {
                Button("Yes") { if let t = pendingConfirm { runner.setStatus(t.key, .pass); pendingConfirm = nil } }
                Button("No", role: .destructive) { if let t = pendingConfirm { runner.setStatus(t.key, .fail); pendingConfirm = nil } }
            }
        }
    }

    @ViewBuilder private func statusIcon(_ s: TestStatus) -> some View {
        switch s {
        case .pass: Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
        case .fail: Image(systemName: "xmark.circle.fill").foregroundStyle(.red)
        case .skip: Image(systemName: "minus.circle.fill").foregroundStyle(.secondary)
        case .pending: Image(systemName: "circle").foregroundStyle(.secondary)
        }
    }

    private func finish(_ t: TestItem, _ pass: Bool) {
        runner.setStatus(t.key, pass ? .pass : .fail)
        active = nil
    }

    // Auto tests run inline; interactive ones open a full-screen cover.
    private func run(_ t: TestItem) {
        switch t.key {
        case "display", "multitouch":
            active = t
        case "vibration":
            UIImpactFeedbackGenerator(style: .heavy).impactOccurred()
            AudioServicesPlaySystemSound(kSystemSoundID_Vibrate)
            confirm(t, question: "Did the phone vibrate?")
        case "speaker":
            AudioServicesPlaySystemSound(1304) // short tone
            confirm(t, question: "Did you hear the tone?")
        case "biometrics":
            var err: NSError?
            let ctx = LAContext()
            let ok = ctx.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &err)
            let kind = ctx.biometryType == .faceID ? "Face ID" : ctx.biometryType == .touchID ? "Touch ID" : "none"
            runner.setStatus(t.key, ok ? .pass : .fail, detail: ok ? kind : (err?.localizedDescription ?? "unavailable"))
        default:
            runner.setStatus(t.key, .skip)
        }
    }

    // Lightweight yes/no for sensory tests.
    @State private var pendingConfirm: TestItem? = nil
    @State private var confirmText = ""
    private func confirm(_ t: TestItem, question: String) {
        pendingConfirm = t; confirmText = question
    }
}
