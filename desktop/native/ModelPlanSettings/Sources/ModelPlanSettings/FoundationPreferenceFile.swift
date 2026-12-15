// SPDX-License-Identifier: MIT
import Foundation
import Darwin

/// The caller supplies its application-support root; no home discovery or account access.
public struct FoundationPreferenceLocation: Sendable {
    public let applicationSupport: URL
    public let product: FoundationSettingsMigration.ProductIdentity
    public var directory: URL { applicationSupport.appendingPathComponent("ModelPlan", isDirectory: true) }
    public var target: URL { directory.appendingPathComponent("settings.json") }
    public init(applicationSupport: URL, product: FoundationSettingsMigration.ProductIdentity) throws {
        guard applicationSupport.isFileURL, applicationSupport.path.hasPrefix("/") else {
            throw FoundationPreferenceError.invalidLocation
        }
        self.applicationSupport = applicationSupport.standardizedFileURL; self.product = product
    }
}
public enum FoundationPreferenceError: Error, Equatable {
    case invalidLocation, recoveryRequired, externalChange, busy, engineOwnedConsent, requiresFoundationStore, durabilityUncertain
}
public struct FoundationCorePreferences: Codable, Equatable, Sendable {
    public var localeIdentifier: String?
    public var favouriteModelIDs: [String]
    public var fieldPickerValue: Data?
    public init(localeIdentifier: String? = nil, favouriteModelIDs: [String] = [], fieldPickerValue: Data? = nil) {
        self.localeIdentifier = localeIdentifier; self.favouriteModelIDs = favouriteModelIDs; self.fieldPickerValue = fieldPickerValue
    }
}
/// SWIFT-03: what launch did with a settings document it could not read. `backup` names the moved original when
/// defaults were restored and saved; nil means the original could not be moved, so this launch runs read-only on defaults.
public struct FoundationPreferenceRecovery: Equatable, Sendable {
    public let backup: URL?
    public let failure: FoundationSettingsMigration.Failure
    public init(backup: URL?, failure: FoundationSettingsMigration.Failure) { self.backup = backup; self.failure = failure }
}
public struct FoundationPreferenceStatus: Sendable {
    public let path: URL
    public let createdByMigration: Bool
    public let readOnlyRecovery: Bool
    public let selection: FoundationSettingsMigration.Selection?
    public let issues: [FoundationSettingsMigration.Issue]
    /// Set only on the launch that found the document unreadable; the next launch reads the restored file.
    public var recovery: FoundationPreferenceRecovery? = nil
}

/// Bounded file transactions used only by the app's one SettingsStore actor.
/// Bootstrap publishes a complete file with linkat (no replacement). Updates
/// serialize on a local lock and compare the previous bytes before replacement.
enum FoundationPreferenceFile {
    typealias Migration = FoundationSettingsMigration
    static let maximumBytes = SettingsStore.maximumBytes + 32768 + 1024
    struct Document {
        var settings: SettingsPreferences
        var core: FoundationCorePreferences
        static func decode(_ bytes: Data) throws -> Document {
            guard bytes.count <= maximumBytes else { throw Migration.Failure.tooLarge }
            let object: [String: Any]
            do {
                guard let value = try JSONSerialization.jsonObject(with: bytes) as? [String: Any] else { throw Migration.Failure.invalidPreferences }
                object = value
            } catch let error as Migration.Failure { throw error }
            catch { throw Migration.Failure.invalidJSON }
            struct Header: Decodable { let schemaVersion: Int }
            let header: Header
            do { header = try JSONDecoder().decode(Header.self, from: bytes) }
            catch { throw Migration.Failure.invalidPreferences }
            guard header.schemaVersion == 1 else { throw Migration.Failure.unsupportedSchema }
            guard var settings = object["settings"] as? [String: Any], let core = object["core"] as? [String: Any] else { throw Migration.Failure.invalidPreferences }
            // App-side legacy consent is never restored as an engine grant.
            settings.removeValue(forKey: "readerConsent")
            SettingsSparseFile.migrate(&settings, isSparse: object[SettingsSparseFile.marker] as? Bool == true)
            do {
                let settingsBytes = try JSONSerialization.data(withJSONObject: settings)
                let coreBytes = try JSONSerialization.data(withJSONObject: core)
                guard settingsBytes.count <= SettingsStore.maximumBytes, coreBytes.count <= 32768 else { throw Migration.Failure.tooLarge }
                let preferences = try JSONDecoder().decode(SettingsPreferences.self, from: settingsBytes)
                try preferences.validate()
                return .init(settings: preferences, core: try JSONDecoder().decode(FoundationCorePreferences.self, from: coreBytes))
            } catch let error as Migration.Failure { throw error }
            catch { throw Migration.Failure.invalidPreferences }
        }
        func encoded() throws -> Data {
            try settings.validate()
            guard settings.readerConsent == ReaderConsent() else { throw FoundationPreferenceError.engineOwnedConsent }
            var values = try SettingsSparseFile.sparse(settings)
            values.removeValue(forKey: "readerConsent")
            let settingsBytes = try JSONSerialization.data(withJSONObject: values)
            let coreBytes = try JSONEncoder().encode(core)
            guard settingsBytes.count <= SettingsStore.maximumBytes, coreBytes.count <= 32768 else { throw Migration.Failure.tooLarge }
            let data = try JSONSerialization.data(withJSONObject: ["schemaVersion": 1, SettingsSparseFile.marker: true, "settings": values,
                "core": JSONSerialization.jsonObject(with: coreBytes)], options: [.sortedKeys])
            guard data.count <= maximumBytes else { throw Migration.Failure.tooLarge }
            return data
        }
    }
    struct DirectoryIdentity: Equatable { let device: dev_t; let inode: ino_t }
    struct Opened {
        let location: FoundationPreferenceLocation
        var document: Document
        var bytes: Data
        let directoryIdentity: DirectoryIdentity?
        var writeBlocked: Bool
        let status: FoundationPreferenceStatus
    }
    struct Hooks {
        var onLegacyRead: ((Migration.Source) -> Void)?
        var beforePublish: (() throws -> Void)?
    }
    private enum Read { case absent, bytes(Data), invalid(Migration.Failure) }
    private static func posix() -> NSError { .init(domain: NSPOSIXErrorDomain, code: Int(errno)) }
    private static func identity(_ fd: Int32) throws -> DirectoryIdentity {
        var value = stat(); guard fstat(fd, &value) == 0 else { throw posix() }
        return .init(device: value.st_dev, inode: value.st_ino)
    }
    private static func directory(_ location: FoundationPreferenceLocation, create: Bool) throws -> Int32? {
        if create { try FileManager.default.createDirectory(at: location.directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700]) }
        let fd = Darwin.open(location.directory.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        if fd < 0 {
            if !create && errno == ENOENT { return nil }
            throw FoundationPreferenceError.invalidLocation
        }
        return fd
    }
    private static func read(_ parent: Int32, _ name: String, limit: Int) -> Read {
        let fd = openat(parent, name, O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
        if fd < 0 { return errno == ENOENT ? .absent : .invalid(.unreadable) }
        defer { Darwin.close(fd) }
        var info = stat()
        guard fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFREG else { return .invalid(.unreadable) }
        guard info.st_size >= 0, info.st_size <= Int64(limit) else { return .invalid(.tooLarge) }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: false)
        do {
            let bytes = try handle.read(upToCount: limit + 1) ?? Data()
            return bytes.count <= limit ? .bytes(bytes) : .invalid(.tooLarge)
        } catch { return .invalid(.unreadable) }
    }
    /// What an existing target holds. A damaged regular file (bad JSON, unknown schema, invalid values, too large) can
    /// be moved aside and replaced; anything else unreadable (a link, a folder, no permission) is never touched.
    private enum Existing { case absent, valid(Opened), damaged(Migration.Failure, movable: Bool) }
    private static func existing(_ read: Read, location: FoundationPreferenceLocation, identity: DirectoryIdentity?) -> Existing {
        switch read {
        case .absent: return .absent
        case .bytes(let bytes):
            do {
                let doc = try Document.decode(bytes)
                return .valid(.init(location: location, document: doc, bytes: bytes, directoryIdentity: identity, writeBlocked: false,
                    status: .init(path: location.target, createdByMigration: false, readOnlyRecovery: false, selection: nil, issues: [])))
            } catch { return .damaged((error as? Migration.Failure) ?? .invalidPreferences, movable: true) }
        case .invalid(let failure): return .damaged(failure, movable: failure == .tooLarge)
        }
    }
    /// SWIFT-03: an existing installation is past first run, whatever happened to its settings document.
    private static func pastFirstRun(_ document: inout Document, _ definition: OnboardingDefinition) {
        document.settings.onboarding = .finished(in: definition)
    }
    /// The original cannot be moved: this launch runs read-only on defaults and leaves it exactly as it is.
    private static func recovery(_ location: FoundationPreferenceLocation, failure: Migration.Failure,
                                 onboarding: OnboardingDefinition) throws -> Opened {
        let decision = try Migration.prepare(product: location.product, target: .invalid(failure), legacy: { preconditionFailure("existing targets never read legacy") })
        guard case .blocked(let candidate) = decision else { preconditionFailure("expected recovery candidate") }
        var document = try Document.decode(candidate.document); pastFirstRun(&document, onboarding)
        var status = FoundationPreferenceStatus(path: location.target, createdByMigration: false, readOnlyRecovery: true,
                                                selection: candidate.selection, issues: candidate.issues)
        status.recovery = .init(backup: nil, failure: failure)
        return .init(location: location, document: document, bytes: candidate.document, directoryIdentity: nil, writeBlocked: true, status: status)
    }
    /// A backup name that sorts by time and never replaces an earlier backup.
    static func backupName(at date: Date) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX"); formatter.timeZone = TimeZone(identifier: "UTC")
        formatter.dateFormat = "yyyyMMdd'T'HHmmss'Z'"
        return "settings.damaged-" + formatter.string(from: date) + "-" + UUID().uuidString.prefix(8).lowercased() + ".json"
    }
    /// SWIFT-03, inside the writer lock: keep the damaged original under a backup name (a hard link, so `settings.json`
    /// is untouched), then atomically replace `settings.json` with a default document that is past first run. At every
    /// point `settings.json` is either the original or the restored defaults, never absent, so an interrupted restore
    /// is simply done again on the next launch (macrevb-1811-2). A failed restore removes its backup name and runs
    /// this launch read-only.
    private static func restore(_ fd: Int32, location: FoundationPreferenceLocation, identity: DirectoryIdentity, failure: Migration.Failure,
                                defaultLanguage: SettingsLanguage?, defaultOpenAtLogin: Bool?, onboarding: OnboardingDefinition,
                                hooks: Hooks, now: Date) throws -> Opened {
        var document = Document(settings: SettingsPreferences(), core: .init())
        if let defaultLanguage { document.settings.language = defaultLanguage; document.settings.followsSystemLanguage = true }
        if let defaultOpenAtLogin { document.settings.openAtLogin = defaultOpenAtLogin }
        pastFirstRun(&document, onboarding)
        let bytes = try document.encoded()
        let backup = backupName(at: now)
        guard linkat(fd, "settings.json", fd, backup, 0) == 0 else { return try recovery(location, failure: failure, onboarding: onboarding) }
        do {
            let temporary = try stage(bytes, in: fd); defer { _ = unlinkat(fd, temporary, 0) }
            // The backup name is durable before the original's name is reused.
            guard fsync(fd) == 0 else { throw posix() }
            try hooks.beforePublish?()
            guard renameat(fd, temporary, fd, "settings.json") == 0 else { throw posix() }
        } catch {
            _ = unlinkat(fd, backup, 0)
            return try recovery(location, failure: failure, onboarding: onboarding)
        }
        guard fsync(fd) == 0 else { throw FoundationPreferenceError.durabilityUncertain }
        var status = FoundationPreferenceStatus(path: location.target, createdByMigration: false, readOnlyRecovery: false,
                                                selection: nil, issues: [.init(source: .newSettings, failure: failure)])
        status.recovery = .init(backup: location.directory.appendingPathComponent(backup), failure: failure)
        return .init(location: location, document: document, bytes: bytes, directoryIdentity: identity, writeBlocked: false, status: status)
    }
    private static func legacy(_ parent: Int32, group: String, name: String, limit: Int) -> Migration.Input {
        let fd = openat(parent, group, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        if fd < 0 { return errno == ENOENT ? .absent : .failed(.unreadable) }
        defer { Darwin.close(fd) }
        switch read(fd, name, limit: limit) {
        case .absent: return .absent
        case .bytes(let bytes): return .data(bytes)
        case .invalid(let failure): return .failed(failure)
        }
    }
    private static func locked<T>(_ fd: Int32, _ body: () throws -> T) throws -> T {
        let lock = openat(fd, ".settings.lock", O_RDWR | O_CREAT | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard lock >= 0 else { throw posix() }; defer { Darwin.close(lock) }
        var info = stat()
        guard fstat(lock, &info) == 0, info.st_mode & S_IFMT == S_IFREG else { throw FoundationPreferenceError.invalidLocation }
        guard flock(lock, LOCK_EX | LOCK_NB) == 0 else { throw FoundationPreferenceError.busy }
        defer { _ = flock(lock, LOCK_UN) }
        return try body()
    }
    private static func stage(_ bytes: Data, in parent: Int32) throws -> String {
        let name = ".settings-" + UUID().uuidString + ".tmp"
        let fd = openat(parent, name, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw posix() }; defer { Darwin.close(fd) }
        do {
            try bytes.withUnsafeBytes { buffer in
                var offset = 0
                while offset < buffer.count {
                    let count = Darwin.write(fd, buffer.baseAddress!.advanced(by: offset), buffer.count - offset)
                    if count < 0 && errno == EINTR { continue }
                    guard count > 0 else { throw posix() }
                    offset += count
                }
            }
            guard fsync(fd) == 0 else { throw posix() }
            return name
        } catch { _ = unlinkat(parent, name, 0); throw error }
    }
    static func open(_ location: FoundationPreferenceLocation, rowIDMap: [String: String] = [:],
                     defaultLanguage: SettingsLanguage? = nil, defaultOpenAtLogin: Bool? = nil,
                     onboarding: OnboardingDefinition = .task65, hooks: Hooks = .init(), now: Date = Date()) throws -> Opened {
        var damage: Migration.Failure?
        if let fd = try directory(location, create: false) {
            defer { Darwin.close(fd) }
            let id = try identity(fd)
            switch existing(read(fd, "settings.json", limit: maximumBytes), location: location, identity: id) {
            case .valid(let value): return value
            case .damaged(let failure, movable: false): return try recovery(location, failure: failure, onboarding: onboarding)
            case .damaged(let failure, movable: true): damage = failure // a restore writes, so it takes the lock below
            case .absent: break
            }
        }
        let fd = try directory(location, create: true)!; defer { Darwin.close(fd) }
        var entered = false
        do { return try locked(fd) {
            entered = true
            let id = try identity(fd)
            switch existing(read(fd, "settings.json", limit: maximumBytes), location: location, identity: id) {
            case .valid(let value): return value
            case .damaged(let failure, movable: false): return try recovery(location, failure: failure, onboarding: onboarding)
            case .damaged(let failure, movable: true):
                return try restore(fd, location: location, identity: id, failure: failure, defaultLanguage: defaultLanguage,
                                   defaultOpenAtLogin: defaultOpenAtLogin, onboarding: onboarding, hooks: hooks, now: now)
            case .absent: break
            }
            let decision = try Migration.prepare(product: location.product, target: .absent, legacy: {
                hooks.onLegacyRead?(.officialSettings)
                let official = legacy(fd, group: "Beta07", name: "settings-v1.json", limit: SettingsStore.maximumBytes)
                hooks.onLegacyRead?(.communitySettings)
                let community = legacy(fd, group: "Native", name: "settings-v1.json", limit: SettingsStore.maximumBytes)
                hooks.onLegacyRead?(.communityCore)
                let core = legacy(fd, group: "Native", name: "community-v1.json", limit: 32768)
                return .init(officialSettings: official, communitySettings: community, core: core)
            }, rowIDMap: rowIDMap)
            guard case .create(let candidate) = decision else { preconditionFailure("absent target must create") }
            var document = try Document.decode(candidate.document)
            var initialBytes = candidate.document
            // Only a brand-new default gets the OS language. A migrated or
            // existing choice is never replaced by a later system preference.
            if candidate.selection.settings == .defaults, defaultLanguage != nil || defaultOpenAtLogin != nil {
                if let defaultLanguage {
                    document.settings.language = defaultLanguage
                    document.settings.followsSystemLanguage = true
                }
                // A brand-new default only; a saved choice either way is never replaced.
                if let defaultOpenAtLogin { document.settings.openAtLogin = defaultOpenAtLogin }
                initialBytes = try document.encoded()
            }
            let temporary = try stage(initialBytes, in: fd); defer { _ = unlinkat(fd, temporary, 0) }
            try hooks.beforePublish?()
            guard linkat(fd, temporary, fd, "settings.json", 0) == 0 else {
                if errno == EEXIST {
                    switch existing(read(fd, "settings.json", limit: maximumBytes), location: location, identity: id) {
                    case .valid(let winner): return winner
                    case .damaged(let failure, _): return try recovery(location, failure: failure, onboarding: onboarding)
                    case .absent: break
                    }
                }
                throw posix()
            }
            guard fsync(fd) == 0 else { throw FoundationPreferenceError.durabilityUncertain }
            return .init(location: location, document: document, bytes: initialBytes, directoryIdentity: id, writeBlocked: false,
                status: .init(path: location.target, createdByMigration: true, readOnlyRecovery: false, selection: candidate.selection, issues: candidate.issues))
        } } catch FoundationPreferenceError.busy {
            throw FoundationPreferenceError.busy // another writer: the launch retries (SWIFT-04)
        } catch {
            // macrevb-1811-1: the lock itself cannot be opened (no permission). A damaged document then runs this
            // launch read-only, past first run and untouched, instead of failing the launch.
            if !entered, let damage { return try recovery(location, failure: damage, onboarding: onboarding) }
            throw error
        }
    }
    static func replace(_ bytes: Data, expected: Opened) throws {
        guard !expected.writeBlocked else { throw FoundationPreferenceError.recoveryRequired }
        guard let fd = try directory(expected.location, create: false) else { throw FoundationPreferenceError.externalChange }
        defer { Darwin.close(fd) }
        guard try identity(fd) == expected.directoryIdentity else { throw FoundationPreferenceError.externalChange }
        try locked(fd) {
            guard case .bytes(let current) = read(fd, "settings.json", limit: maximumBytes), current == expected.bytes else { throw FoundationPreferenceError.externalChange }
            let temporary = try stage(bytes, in: fd); defer { _ = unlinkat(fd, temporary, 0) }
            guard renameat(fd, temporary, fd, "settings.json") == 0 else { throw posix() }
            guard fsync(fd) == 0 else { throw FoundationPreferenceError.durabilityUncertain }
        }
    }
}
