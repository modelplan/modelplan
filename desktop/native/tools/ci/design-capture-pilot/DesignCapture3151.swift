// SPDX-License-Identifier: MIT
// Runs a pull request's own opt-in capture of the new Settings window (#3151). The design-captures workflow only sets
// MODELPLAN_DESIGN_CAPTURE_OUT, so the capture test runs in its own test process with the variable it reads. Staged by
// the Design-captures registry into the integration target. It names no type of the pull request, so it compiles against
// any head; on a head without the capture test no image is written and the scenario fails.
import Foundation
import XCTest

final class DesignCapture3151: XCTestCase {
    /// Give AppKit the packaged accent in the child process, before it creates its first control.
    private func runTool(_ arguments: [String]) throws -> String {
        let tool = Process()
        let output = Pipe()
        tool.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        tool.arguments = arguments
        tool.standardOutput = output
        try tool.run()
        let data = output.fileHandleForReading.readDataToEndOfFile()
        tool.waitUntilExit()
        guard tool.terminationStatus == 0 else {
            XCTFail("\(arguments.joined(separator: " ")) exited with \(tool.terminationStatus)")
            throw CocoaError(.executableLoad)
        }
        return String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func captureHost(in folder: URL, environment: inout [String: String]) throws -> URL {
        let files = FileManager.default
        let contents = folder.appendingPathComponent("Settings.app/Contents")
        let resources = contents.appendingPathComponent("Resources")
        let executable = contents.appendingPathComponent("MacOS/xctest")
        try files.createDirectory(at: resources, withIntermediateDirectories: true)
        try files.createDirectory(at: executable.deletingLastPathComponent(), withIntermediateDirectories: true)
        let native = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../..")
        _ = try runTool(["xcrun", "actool", native.appendingPathComponent("SettingsColors.xcassets").path,
                         "--compile", resources.path, "--platform", "macosx", "--minimum-deployment-target", "15.0",
                         "--target-device", "mac"])
        let info = ["CFBundleExecutable": "xctest", "CFBundleIdentifier": "org.modelplan.settings-capture",
                    "CFBundlePackageType": "APPL", "NSAccentColorName": "AccentColor"]
        let plist = try PropertyListSerialization.data(fromPropertyList: info, format: .xml, options: 0)
        try plist.write(to: contents.appendingPathComponent("Info.plist"))
        // The app looks up SwiftPM resources in Contents/Resources, including the wire catalogue.
        let build = Bundle(for: Self.self).bundleURL.deletingLastPathComponent()
        for bundle in try files.contentsOfDirectory(at: build, includingPropertiesForKeys: nil) where bundle.pathExtension == "bundle" {
            try files.copyItem(at: bundle, to: resources.appendingPathComponent(bundle.lastPathComponent))
        }
        let xctest = URL(fileURLWithPath: try runTool(["xcrun", "--find", "xctest"]))
        // xcrun may name a relative symbolic link; a copy of the link itself would point at nothing here.
        try files.copyItem(at: xctest.resolvingSymlinksInPath(), to: executable)
        let library = xctest.deletingLastPathComponent().appendingPathComponent("../../Library").standardizedFileURL
        environment["DYLD_FRAMEWORK_PATH"] = [library.appendingPathComponent("Frameworks").path,
            library.appendingPathComponent("PrivateFrameworks").path, environment["DYLD_FRAMEWORK_PATH"]].compactMap { $0 }.joined(separator: ":")
        _ = try runTool(["codesign", "--force", "--sign", "-", executable.path])
        return executable
    }

    func testHostedDesignCapture3151SettingsWindow() throws {
        var environment = ProcessInfo.processInfo.environment
        environment["TESETTINGS_WINDOW_OUTPUT"] = try XCTUnwrap(environment["MODELPLAN_DESIGN_CAPTURE_OUT"])
        // The run that started this test already built it, so the same test bundle runs it. The child shares this
        // process's output, so its first compile or test error reaches the workflow's annotation.
        let process = Process()
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        process.executableURL = try captureHost(in: folder, environment: &environment)
        process.arguments = ["-XCTest",
                             "ModelPlanAppIntegrationTests.SettingsWindowCaptureTests/testCaptureSettingsWindowWhenRequested",
                             Bundle(for: Self.self).bundlePath]
        process.environment = environment
        try process.run()
        process.waitUntilExit()
        XCTAssertEqual(process.terminationStatus, 0, "the Settings window capture test failed; its error is above")
    }
}
