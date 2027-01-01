// SPDX-License-Identifier: MIT
import Foundation
import CryptoKit

/// Match the compiled engine identity and the sealed helper bytes.
/// The packager separately verifies upstream acquisition before assembling/signing the containing bundle.
public enum CommunityConsentBundleIdentity {
    public static func isConsistent(helperVersion: String, sourceHelperSHA256: String,
                                    bundledHelperSHA256: String, resourceHelperSHA256: String,
                                    actualHelperSHA256: String) -> Bool {
        helperVersion == version && sourceSHA256ByArchitecture.values.contains(sourceHelperSHA256)
            && pinsMatch(bundledHelperSHA256, resourceHelperSHA256, actualHelperSHA256)
    }
    /// Fixed bounded app-owned reads only. Missing, old or inconsistent bundles remain unverified.
    /// BundledCLI independently checks the helper pin again when a command is actually requested.
    public static func matches(bundle: URL) -> Bool {
        do {
            let root = bundle.standardizedFileURL
            guard root.path == root.resolvingSymlinksInPath().path else { return false }
            let infoBytes = try read(root.appendingPathComponent("Contents/Info.plist"), limit: 65536)
            guard let info = try PropertyListSerialization.propertyList(from: infoBytes, format: nil) as? [String: Any],
                  let publicSource = info["ModelPlanPublicSource"] as? String, hex(publicSource, count: 40),
                  sourceCommit == nil || publicSource == sourceCommit,
                  let release = info["ModelPlanHelperVersion"] as? String, release == version,
                  let bundled = info["ModelPlanBundledHelperSHA256"] as? String else { return false }
            guard info["ModelPlanSourceHelperSHA256"] == nil,
                  let sources = info["ModelPlanSourceHelperSHA256ByArchitecture"] as? [String: String],
                  sources == sourceSHA256ByArchitecture else { return false }
            let pinBytes = try read(root.appendingPathComponent("Contents/Resources/modelplan.sha256"), limit: 256)
            guard let text = String(data: pinBytes, encoding: .utf8) else { return false }
            let pin = text.trimmingCharacters(in: .whitespacesAndNewlines)
            let helper = try read(root.appendingPathComponent("Contents/Helpers/modelplan"), limit: 128 * 1024 * 1024)
            let actual = SHA256.hash(data: helper).map { String(format: "%02x", $0) }.joined()
            return pinsMatch(bundled, pin, actual)
        } catch { return false }
    }
    /// Owner D39/D-E: an owner test build (package-neutral.sh --owner-test) carries the unverified consent identity,
    /// often with a helper built from source, so it cannot match the released helper identity above. Its cockpit page
    /// is admitted only when the sealed Info.plist names it an owner test build with the entry open and the bundled
    /// helper still matches both of its pins. Release and smoke packages never write the marker (preflight PF-08), so
    /// `matches(bundle:)` alone keeps governing them.
    public static func matchesOwnerTest(bundle: URL) -> Bool {
        do {
            let root = bundle.standardizedFileURL
            guard root.path == root.resolvingSymlinksInPath().path else { return false }
            let infoBytes = try read(root.appendingPathComponent("Contents/Info.plist"), limit: 65536)
            guard let info = try PropertyListSerialization.propertyList(from: infoBytes, format: nil) as? [String: Any],
                  info[ownerTestKey] as? Bool == true, info["ModelPlanCockpitEntryEnabled"] as? Bool == true,
                  let publicSource = info["ModelPlanPublicSource"] as? String, hex(publicSource, count: 40),
                  let bundled = info["ModelPlanBundledHelperSHA256"] as? String else { return false }
            let pinBytes = try read(root.appendingPathComponent("Contents/Resources/modelplan.sha256"), limit: 256)
            guard let text = String(data: pinBytes, encoding: .utf8) else { return false }
            let helper = try read(root.appendingPathComponent("Contents/Helpers/modelplan"), limit: 128 * 1024 * 1024)
            let actual = SHA256.hash(data: helper).map { String(format: "%02x", $0) }.joined()
            return pinsMatch(bundled, text.trimmingCharacters(in: .whitespacesAndNewlines), actual)
        } catch { return false }
    }
    public static let ownerTestKey = "ModelPlanOwnerTestBuild"
    private static func pinsMatch(_ bundled: String, _ resource: String, _ actual: String) -> Bool {
        hex(bundled, count: 64) && hex(resource, count: 64) && hex(actual, count: 64)
            && bundled == actual && resource == actual
    }
    private static func hex(_ value: String, count: Int) -> Bool {
        value.utf8.count == count && value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }
    private static func read(_ url: URL, limit: Int) throws -> Data {
        guard url.standardizedFileURL.path == url.resolvingSymlinksInPath().path else { throw IdentityError.invalid }
        let properties = try url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
        guard properties.isRegularFile == true, properties.isSymbolicLink != true,
              let size = properties.fileSize, size > 0, size <= limit else { throw IdentityError.invalid }
        let bytes = try Data(contentsOf: url, options: .mappedIfSafe)
        guard bytes.count == size else { throw IdentityError.invalid }
        return bytes
    }
    private enum IdentityError: Error { case invalid }
}
