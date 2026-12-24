import AuthenticationServices
import SwiftUI

/// One button per entry in `signInProviders`, for the Home screen and the
/// Library tab.
struct SignInButtons: View {
    let window: () -> ASPresentationAnchor?
    /// Gets the problem to show, or "" when there is none (any more).
    let report: (String) -> Void
    @State private var busy = false

    var body: some View {
        VStack(spacing: 12) {
            ForEach(signInProviders) { provider in
                // Apple requires its own mark on a black or white button.
                let apple = provider.id == "apple"
                Button { signIn(with: provider) } label: {
                    Label(provider.label, systemImage: apple ? "apple.logo" : "person.crop.circle.badge.checkmark")
                        .font(.body.weight(.semibold)).frame(maxWidth: .infinity).padding(.vertical, 14)
                        .foregroundStyle(.white)
                        .background(apple ? .black : Theme.copperInk.color(in: .light), in: RoundedRectangle(cornerRadius: 9))
                        .overlay(RoundedRectangle(cornerRadius: 9).stroke(.white.opacity(0.2)))
                }
                .buttonStyle(.plain)
            }
        }
        .disabled(busy)
    }

    private func signIn(with provider: SignInProvider) {
        busy = true
        report("")
        Task {
            defer { busy = false }
            do { try await AppAccount.shared.signIn(with: provider, from: window()) }
            catch ASWebAuthenticationSessionError.canceledLogin {}
            catch { report("Sign-in failed: \(error.localizedDescription)") }
        }
    }
}
