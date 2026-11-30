// SPDX-License-Identifier: MIT
import AppKit
import XCTest
@testable import ModelPlanShell

@MainActor private final class PresenceWindow: PulsePresenceWindow {
    var isVisible = false, isMiniaturized = false, closes = 0
    func close() { closes += 1; isVisible = false; isMiniaturized = false }
}
@MainActor private final class LoginService: PulseLoginService {
    var value: PulseLoginState = .off, reads = 0, registers = 0, unregisters = 0, fail = false
    var afterRegister: PulseLoginState = .needsApproval
    var state: PulseLoginState { reads += 1; return value }
    func register() throws { registers += 1; if fail { throw Failure.rejected }; value = afterRegister }
    func unregister() throws { unregisters += 1; if fail { throw Failure.rejected }; value = .off }
    enum Failure: Error { case rejected }
}
/// SMAppService.mainApp before its first register(): `.notFound`. `registeredStatus` is what the system reports afterwards.
@MainActor private final class NotFoundLoginService: PulseLoginService {
    var value: PulseLoginState = .unavailable, registers = 0, throwOnRegister = false, registeredStatus: PulseLoginState = .on
    var state: PulseLoginState { value }
    var isNotFound: Bool { value == .unavailable }
    func register() throws { registers += 1; if throwOnRegister { throw NSError(domain: "SMAppServiceErrorDomain", code: 1, userInfo: [NSLocalizedDescriptionKey: "Operation not permitted"]) }; value = registeredStatus }
    func unregister() throws { value = .unavailable }
}
@MainActor final class PulseAppServicesTests: XCTestCase {
    func testPresenceTracksAllVisibleAndMinimizedWindowsAndExcludesClosingOne() {
        var policy: NSApplication.ActivationPolicy = .accessory, changes = 0, activations = 0
        let presence = PulseDockPresence(currentPolicy: { policy }, setPolicy: { policy = $0; changes += 1 }, activate: { activations += 1 })
        let settings = PresenceWindow(), cockpit = PresenceWindow()
        settings.isVisible = true; cockpit.isMiniaturized = true
        presence.track(settings); presence.track(settings); presence.track(cockpit)
        XCTAssertEqual(changes, 0, "tracking must not change activation policy")
        presence.apply(activateIfRegular: true); presence.apply()
        XCTAssertEqual(policy, .regular); XCTAssertEqual(changes, 1); XCTAssertEqual(activations, 1)
        presence.apply(closing: settings)
        XCTAssertEqual(policy, .regular, "the other minimized window still needs Dock/Command-Tab presence")
        settings.isVisible = false; presence.apply(closing: cockpit)
        XCTAssertEqual(policy, .accessory); XCTAssertEqual(changes, 2); XCTAssertEqual(activations, 1)
    }
    func testPresenceKeepsOnlyWeakWindowsAndCloseDoesNotQuitApplication() {
        var policy: NSApplication.ActivationPolicy = .accessory, activations = 0
        let presence = PulseDockPresence(currentPolicy: { policy }, setPolicy: { policy = $0 }, activate: { activations += 1 })
        var temporary: PresenceWindow? = PresenceWindow(); temporary?.isVisible = true
        weak var weakWindow = temporary
        presence.track(temporary!); presence.apply(); temporary = nil
        XCTAssertNil(weakWindow); presence.apply(); XCTAssertEqual(policy, .accessory)
        let visible = PresenceWindow(), minimized = PresenceWindow(), hidden = PresenceWindow()
        visible.isVisible = true; minimized.isMiniaturized = true
        presence.track(visible); presence.track(minimized); presence.track(hidden)
        presence.setShowsIcon(false); XCTAssertEqual(policy, .accessory)
        presence.setShowsIcon(true); XCTAssertEqual(policy, .regular)
        presence.closeWindows()
        XCTAssertEqual(visible.closes, 1); XCTAssertEqual(minimized.closes, 1); XCTAssertEqual(hidden.closes, 0)
        XCTAssertEqual(policy, .accessory); XCTAssertEqual(activations, 0)
    }
    func testRestoredPresenceDoesNotActivateUnlessExplicitUserPresentationRequestsIt() {
        var policy: NSApplication.ActivationPolicy = .accessory, activations = 0
        let presence = PulseDockPresence(currentPolicy: { policy }, setPolicy: { policy = $0 }, activate: { activations += 1 })
        let window = PresenceWindow(); window.isVisible = true; presence.track(window)
        presence.apply()
        XCTAssertEqual(policy, .regular); XCTAssertEqual(activations, 0)
        presence.setShowsIcon(false); presence.setShowsIcon(true)
        XCTAssertEqual(activations, 0)
        presence.setShowsIcon(false); presence.setShowsIcon(true, activateIfRegular: true)
        XCTAssertEqual(policy, .regular); XCTAssertEqual(activations, 1)
    }
    func testLoginConstructionRestorationAndObservationNeverRegister() {
        let service = LoginService(), item = PulseLoginItem(isAppBundle: true, service: service)
        XCTAssertEqual(service.reads, 0); XCTAssertEqual(service.registers, 0)
        XCTAssertEqual(item.state, .off)
        XCTAssertEqual(item.request(enabled: true, origin: .restoration), .unchanged(.off))
        XCTAssertEqual(item.request(enabled: true, origin: .systemObservation), .unchanged(.off))
        XCTAssertEqual(service.registers, 0); XCTAssertEqual(service.unregisters, 0)
    }
    func testLoginRequiresApprovalRemainsObservedAndDisableUsesModernServiceOnly() {
        let service = LoginService(), item = PulseLoginItem(isAppBundle: true, service: service)
        XCTAssertEqual(item.request(enabled: true, origin: .explicitUserChoice), .performed(.needsApproval))
        XCTAssertEqual(item.request(enabled: true, origin: .firstRunCompletion), .unchanged(.needsApproval))
        XCTAssertEqual(service.registers, 1, "approval-required must not be repaired/re-registered")
        XCTAssertEqual(item.request(enabled: false, origin: .explicitUserChoice), .performed(.off))
        XCTAssertEqual(service.unregisters, 1)
    }
    func testLoginBareExecutableAndUnavailableNeverTouchRegistration() {
        let service = LoginService(), bare = PulseLoginItem(isAppBundle: false, service: service)
        XCTAssertEqual(bare.state, .unavailable)
        XCTAssertEqual(bare.request(enabled: true, origin: .explicitUserChoice), .unsupported)
        XCTAssertEqual(service.reads, 0); XCTAssertEqual(service.registers, 0)
        service.value = .unavailable
        let app = PulseLoginItem(isAppBundle: true, service: service)
        XCTAssertEqual(app.request(enabled: false, origin: .explicitUserChoice), .unsupported)
        XCTAssertEqual(service.unregisters, 0)
    }
    /// b8-owner-19 / LaunchAtLogin pattern: .notFound in a real Applications folder means "not registered yet".
    func testNotFoundInApplicationsIsSwitchableAndRegisters() {
        for location in [BundleLocation.applications, .userApplications] {
            let service = NotFoundLoginService(), item = PulseLoginItem(isAppBundle: true, service: service, location: location)
            XCTAssertEqual(item.state, .off, "\(location): toggle must be enabled"); XCTAssertFalse(item.isNotFound)
            XCTAssertEqual(item.request(enabled: true, origin: .explicitUserChoice), .performed(.on))
            XCTAssertEqual(service.registers, 1); XCTAssertNil(item.failureReason)
        }
    }
    /// macrev2-1361-1: an Applications subfolder merely named AppTranslocation is an ordinary install.
    func testApplicationsSubfolderNamedAppTranslocationIsInstalledAndRegisters() {
        let path = "/Applications/AppTranslocation/ModelPlan.app"
        let service = NotFoundLoginService(), item = PulseLoginItem(isAppBundle: true, service: service, location: .classify(path: path))
        XCTAssertEqual(item.location, .applications); XCTAssertFalse(item.isTranslocated); XCTAssertFalse(item.isNotFound)
        XCTAssertEqual(item.state, .off)
        XCTAssertEqual(item.request(enabled: true, origin: .explicitUserChoice), .performed(.on))
        XCTAssertEqual(service.registers, 1)
        let moved = PulseLoginItem(isAppBundle: true, service: NotFoundLoginService(),
            location: .classify(path: "/private/var/folders/ab/cd/T/AppTranslocation/1234-ABCD/d/ModelPlan.app"))
        XCTAssertTrue(moved.isTranslocated); XCTAssertEqual(moved.state, .unavailable)
    }
    func testRegisterThrowingOrStatusNotEnabledReportsSystemReason() {
        let service = NotFoundLoginService(), item = PulseLoginItem(isAppBundle: true, service: service, location: .applications)
        service.throwOnRegister = true
        XCTAssertEqual(item.request(enabled: true, origin: .explicitUserChoice), .failed(.off))
        XCTAssertEqual(item.failureReason, "Operation not permitted")
        service.throwOnRegister = false; service.registeredStatus = .unavailable
        XCTAssertEqual(item.request(enabled: true, origin: .explicitUserChoice), .failed(.off))
        XCTAssertEqual(service.registers, 2); XCTAssertNotNil(item.failureReason, "status still not enabled")
        service.registeredStatus = .on
        XCTAssertEqual(item.request(enabled: true, origin: .explicitUserChoice), .performed(.on)); XCTAssertNil(item.failureReason)
    }
    func testNotFoundOutsideApplicationsStaysUnavailableAndNeverRegisters() {
        for location in [BundleLocation.translocated, .elsewhere, .unknown] {
            let service = NotFoundLoginService(), item = PulseLoginItem(isAppBundle: true, service: service, location: location)
            XCTAssertEqual(item.state, .unavailable, "\(location)")
            XCTAssertEqual(item.request(enabled: true, origin: .explicitUserChoice), .unsupported)
            XCTAssertEqual(service.registers, 0)
            XCTAssertEqual(item.isNotFound, location == .elsewhere); XCTAssertEqual(item.isTranslocated, location == .translocated)
        }
    }
    /// macrevc-1361-1: the system reporting .notRegistered must not make an outside copy registerable.
    func testNotRegisteredOutsideApplicationsNeverRegisters() {
        for location in [BundleLocation.elsewhere, .translocated] {
            let service = LoginService(), item = PulseLoginItem(isAppBundle: true, service: service, location: location)
            XCTAssertEqual(service.value, .off)
            XCTAssertEqual(item.state, .unavailable, "\(location)")
            XCTAssertEqual(item.isNotFound, location == .elsewhere); XCTAssertEqual(item.isTranslocated, location == .translocated)
            XCTAssertEqual(item.request(enabled: true, origin: .explicitUserChoice), .unsupported)
            XCTAssertEqual(item.request(enabled: true, origin: .firstRunCompletion), .unsupported)
            XCTAssertEqual(service.registers, 0)
            service.value = .on
            XCTAssertEqual(item.state, .on)
            // Switched off, an outside copy reads as unavailable again (not switchable back on).
            XCTAssertEqual(item.request(enabled: false, origin: .explicitUserChoice), .performed(.unavailable))
            XCTAssertEqual(service.unregisters, 1); XCTAssertEqual(service.registers, 0)
        }
    }
    func testLoginFailureReportsObservedStateAndOnStateIsNotRegisteredAgain() {
        let service = LoginService(), item = PulseLoginItem(isAppBundle: true, service: service)
        service.fail = true
        XCTAssertEqual(item.request(enabled: true, origin: .explicitUserChoice), .failed(.off))
        service.fail = false; service.value = .on
        XCTAssertEqual(item.request(enabled: true, origin: .explicitUserChoice), .unchanged(.on))
        XCTAssertEqual(service.registers, 1)
        XCTAssertEqual(item.request(enabled: false, origin: .firstRunCompletion), .performed(.off))
    }
}
