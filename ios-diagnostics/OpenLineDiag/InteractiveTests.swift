import SwiftUI

/// Full-screen solid-color sweep for dead pixels / display uniformity. Tap to
/// cycle colors; the tester marks pass/fail.
struct DisplayTestView: View {
    let done: (Bool) -> Void
    private let colors: [Color] = [.red, .green, .blue, .white, .black]
    @State private var i = 0
    var body: some View {
        ZStack {
            colors[i].ignoresSafeArea()
            VStack {
                Spacer()
                HStack(spacing: 24) {
                    Button("Fail") { done(false) }.buttonStyle(.borderedProminent).tint(.red)
                    Button("Pass") { done(true) }.buttonStyle(.borderedProminent).tint(.green)
                }.padding(.bottom, 40)
            }
            .foregroundStyle(colors[i] == .white ? .black : .white)
        }
        .contentShape(Rectangle())
        .onTapGesture { i = (i + 1) % colors.count }
    }
}

/// Multi-touch grid — tap every cell to light it; tester confirms all register.
struct MultiTouchTestView: View {
    let done: (Bool) -> Void
    private let cols = 4, rows = 7
    @State private var lit: Set<Int> = []
    var body: some View {
        GeometryReader { geo in
            let w = geo.size.width / CGFloat(cols)
            let h = (geo.size.height - 80) / CGFloat(rows)
            VStack(spacing: 0) {
                ForEach(0..<rows, id: \.self) { r in
                    HStack(spacing: 0) {
                        ForEach(0..<cols, id: \.self) { c in
                            let idx = r * cols + c
                            Rectangle()
                                .fill(lit.contains(idx) ? Color.green : Color(.systemGray5))
                                .border(Color(.systemGray3))
                                .frame(width: w, height: h)
                                .onTapGesture { lit.insert(idx) }
                        }
                    }
                }
                HStack(spacing: 24) {
                    Button("Fail") { done(false) }.buttonStyle(.borderedProminent).tint(.red)
                    Button("Pass") { done(lit.count == cols * rows) }
                        .buttonStyle(.borderedProminent).tint(.green)
                }.frame(height: 80)
            }
        }.ignoresSafeArea(edges: .top)
    }
}
