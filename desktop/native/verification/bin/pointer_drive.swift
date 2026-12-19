// SPDX-License-Identifier: MIT
// Build only for synthetic verification: swiftc -parse-as-library
// -DMODELPLAN_TEST_ONLY_SPI StatusMenu/Sources/ModelPlanMenuVerification/*.swift
// bin/status_menu_drive.swift bin/pointer_drive.swift -o <owned-build>/pointer_drive
#if MODELPLAN_TEST_ONLY_SPI
import AppKit
import ApplicationServices
import CoreGraphics
import Foundation
import Darwin

// move and click are the original global-mode actions. The rest exist only in the explicit pid mode:
// press / drag / release hold the left button across steps, scroll is a pixel wheel event, keyDown / keyUp post one key.
enum PointerAction: String, Decodable { case move, click, press, drag, release, scroll, keyDown, keyUp }
struct PointerStep: Decodable {
    let x: Double, y: Double, seconds: Double, dwell: Double
    let action: PointerAction?
    let keyCode: Int?, scrollX: Int?, scrollY: Int?
    init(x: Double, y: Double, seconds: Double, dwell: Double, action: PointerAction? = nil,
         keyCode: Int? = nil, scrollX: Int? = nil, scrollY: Int? = nil) {
        self.x = x; self.y = y; self.seconds = seconds; self.dwell = dwell; self.action = action
        self.keyCode = keyCode; self.scrollX = scrollX; self.scrollY = scrollY
    }
}
/// Where events are posted. `global` (the default, unchanged) posts to the HID tap. `pid` posts only to the registered
/// subject with CGEvent.postToPid and never falls back to the global tap.
enum InputMode: String { case global, pid }
struct PointerPlan: Decodable {
    let profile: String, runID: String, epoch: String, lease: String, stop: String, output: String
    let subjectPID: Int32, subjectBundle: String
    let allowedRectangles: [[Double]]
    let steps: [PointerStep]
    // Optional, absent in every existing plan. `inputMode` is "global" or "pid" (parseMode); the pid fields are the
    // subject registration (process start as launch.py registers it, plus the subject's window number).
    var inputMode: String? = nil
    var subjectStartSeconds: Int64? = nil, subjectStartMicroseconds: Int64? = nil
    var subjectWindowNumber: Int? = nil
}
enum DriveError: Error { case invalidPlan, outsideScope, staleLease, subjectEnded, cannotCreateEvent, subjectChanged }

/// The subject as registered: the same fields launch.py records (pid, start time) plus its window number.
struct SubjectIdentity: Equatable {
    let pid: Int32, startSeconds: Int64, startMicroseconds: Int64, windowNumber: Int
}
/// Reports the live identity of `pid`'s window `windowNumber`, or nil when the process or the window is not that pid's.
typealias SubjectObserver = (Int32, Int) -> SubjectIdentity?

enum SubjectAdmission {
    static func parseMode(_ raw: String?) throws -> InputMode {
        guard let raw else { return .global }
        guard let mode = InputMode(rawValue: raw) else { throw DriveError.invalidPlan }
        return mode
    }
    /// Refuses unless the live identity equals the registered one in every field. Called before every event.
    static func admit(_ expected: SubjectIdentity, observe: SubjectObserver) throws {
        guard let seen = observe(expected.pid, expected.windowNumber), seen == expected else { throw DriveError.subjectChanged }
    }
    static func registered(_ p: PointerPlan) throws -> SubjectIdentity {
        guard let s = p.subjectStartSeconds, let u = p.subjectStartMicroseconds, let w = p.subjectWindowNumber,
              s >= 0, u >= 0, u < 1_000_000, w > 0 else { throw DriveError.invalidPlan }
        return SubjectIdentity(pid: p.subjectPID, startSeconds: s, startMicroseconds: u, windowNumber: w)
    }
    static func liveObserver(_ pid: Int32, _ window: Int) -> SubjectIdentity? {
        var info = proc_bsdinfo()
        let size = Int32(MemoryLayout<proc_bsdinfo>.size)
        guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size else { return nil }
        guard let list = CGWindowListCopyWindowInfo([.optionIncludingWindow], CGWindowID(window)) as? [[String: Any]],
              let first = list.first, let owner = (first[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value,
              owner == pid else { return nil }
        return SubjectIdentity(pid: pid, startSeconds: Int64(info.pbi_start_tvsec),
                               startMicroseconds: Int64(info.pbi_start_tvusec), windowNumber: window)
    }
}

/// The only poster of pid mode. Every event is admitted first; a refusal posts nothing and is remembered, so the caller
/// stops. It has no other destination: there is no global-tap path in this type.
final class PidPoster: @unchecked Sendable {
    let expected: SubjectIdentity
    private let observe: SubjectObserver
    private let send: (CGEvent, Int32) -> Void
    private let lock = NSLock()
    private var refusedFlag = false
    private(set) var posted = 0
    init(expected: SubjectIdentity, observe: @escaping SubjectObserver, send: @escaping (CGEvent, Int32) -> Void) {
        self.expected = expected; self.observe = observe; self.send = send
    }
    func post(_ event: CGEvent) {
        lock.lock(); defer { lock.unlock() }
        do { try SubjectAdmission.admit(expected, observe: observe) } catch { refusedFlag = true; return }
        send(event, expected.pid); posted += 1
    }
    var refused: Bool { lock.lock(); defer { lock.unlock() }; return refusedFlag }
    func throwIfRefused() throws { if refused { throw DriveError.subjectChanged } }
}

/// Serialises each button transaction with termination. `press` posts down and records the
/// pending release inside one critical section; `release` posts up and clears it inside one
/// critical section. On SIGTERM/SIGINT, `terminate` takes the same lock, posts only a recorded
/// release, and the process exits while still holding the lock, so the main thread can never
/// post a down after the emergency up. Both signals share one serial queue.
final class ButtonGuard: @unchecked Sendable {
    static let shared = ButtonGuard()
    private let lock = NSLock()
    private var pendingUp: CGEvent?
    /// Where a termination release goes. Global (the original behaviour) until pid mode installs its own poster.
    private let routeLock = NSLock()
    private var route: ((CGEvent) -> Void)?
    func setTerminationRoute(_ post: @escaping (CGEvent) -> Void) { routeLock.lock(); route = post; routeLock.unlock() }
    private func terminationPost() -> (CGEvent) -> Void {
        routeLock.lock(); defer { routeLock.unlock() }
        let global: (CGEvent) -> Void = { $0.post(tap: .cghidEventTap) }
        return route ?? global
    }
    var isHeld: Bool { lock.lock(); defer { lock.unlock() }; return pendingUp != nil }
    func press(down: CGEvent, up: CGEvent, post: (CGEvent) -> Void) {
        lock.lock(); post(down); pendingUp = up; lock.unlock()
    }
    func release(post: (CGEvent) -> Void) {
        lock.lock(); if let up = pendingUp { post(up); pendingUp = nil }; lock.unlock()
    }
    /// Termination path only: acquires the lock and intentionally never releases it.
    /// Returns whether a held button was released.
    @discardableResult func terminate(post: (CGEvent) -> Void) -> Bool {
        lock.lock()
        guard let up = pendingUp else { return false }
        post(up); pendingUp = nil; return true
    }
    private var sources: [DispatchSourceSignal] = []
    private let signalQueue = DispatchQueue(label: "pointer_drive.termination")
    func installTerminationRelease() {
        for sig in [SIGTERM, SIGINT] {
            signal(sig, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: sig, queue: signalQueue)
            source.setEventHandler { [unowned self] in
                self.terminate(post: self.terminationPost())
                exit(128 + sig)
            }
            source.resume()
            sources.append(source)
        }
    }
}

@MainActor @main enum PointerDrive {
    static func permission() -> [String: Any] {
        ["event":"pointer-host-permission","postEvents":AXIsProcessTrusted(),
         "helperPID":ProcessInfo.processInfo.processIdentifier,
         "timestamp":ISO8601DateFormatter().string(from:Date()),"requestsPermission":false]
    }
    /// Every record row names the input mode, so evidence of the two modes never mixes.
    static func row(_ mode: InputMode, _ fields: [String: Any]) -> [String: Any] {
        var r = fields; r["inputMode"] = mode.rawValue; return r
    }
    static func append(_ row: [String: Any], to file: FileHandle) throws {
        let bytes = try JSONSerialization.data(withJSONObject:row,options:[.sortedKeys])
        try file.write(contentsOf:bytes + Data([10]))
    }
    static func live(_ p: PointerPlan) throws {
        guard !FileManager.default.fileExists(atPath:p.stop),
              let l = try JSONSerialization.jsonObject(with:Data(contentsOf:URL(fileURLWithPath:p.lease))) as? [String:Any],
              l["runID"] as? String == p.runID, l["epoch"] as? String == p.epoch,
              l["exclusive"] as? Bool == true, l["ownerPreempted"] as? Bool == false,
              let until = l["expiresAt"] as? Double,
              let start = l["notBefore"] as? Double, 0 < until-start && until-start <= 1200,
              Date().timeIntervalSince1970 >= start, Date().timeIntervalSince1970 < until,
              let beat = l["guardianHeartbeatAt"] as? Double, (0...2).contains(Date().timeIntervalSince1970-beat) else { throw DriveError.staleLease }
        guard let subject = NSRunningApplication(processIdentifier:p.subjectPID), !subject.isTerminated,
              subject.bundleURL?.standardizedFileURL == URL(fileURLWithPath:p.subjectBundle).standardizedFileURL else { throw DriveError.subjectEnded }
    }
    static func pointAllowed(_ point: CGPoint, _ p: PointerPlan) -> Bool {
        p.allowedRectangles.contains { r in r.count == 4 && r.allSatisfy(\.isFinite) && r[2]>0 && r[3]>0 &&
            CGRect(x:r[0],y:r[1],width:r[2],height:r[3]).contains(point) }
    }
    /// Mode-specific plan rules. Global keeps exactly the original vocabulary (move, click) and carries no pid fields.
    static func validateMode(_ p: PointerPlan) throws {
        switch try SubjectAdmission.parseMode(p.inputMode) {
        case .global:
            guard p.subjectStartSeconds == nil, p.subjectStartMicroseconds == nil, p.subjectWindowNumber == nil,
                  p.steps.allSatisfy({ ($0.action ?? .move) == .move || $0.action == .click }),
                  p.steps.allSatisfy({ $0.keyCode == nil && $0.scrollX == nil && $0.scrollY == nil }) else { throw DriveError.invalidPlan }
        case .pid:
            _ = try SubjectAdmission.registered(p)
            var held = false
            var keys = Set<Int>()
            for step in p.steps {
                switch step.action ?? .move {
                case .move: guard !held else { throw DriveError.invalidPlan }
                case .click: throw DriveError.invalidPlan // pid mode presses and releases explicitly
                case .press: guard !held else { throw DriveError.invalidPlan }; held = true
                case .drag: guard held else { throw DriveError.invalidPlan }
                case .release: guard held else { throw DriveError.invalidPlan }; held = false
                case .scroll:
                    let dx = step.scrollX ?? 0, dy = step.scrollY ?? 0
                    guard (dx != 0 || dy != 0), (-2000...2000).contains(dx), (-2000...2000).contains(dy) else { throw DriveError.invalidPlan }
                case .keyDown:
                    guard let k = step.keyCode, (0...127).contains(k), keys.insert(k).inserted else { throw DriveError.invalidPlan }
                case .keyUp:
                    guard let k = step.keyCode, keys.remove(k) != nil else { throw DriveError.invalidPlan }
                }
            }
            guard !held, keys.isEmpty else { throw DriveError.invalidPlan } // a plan ends with nothing held
        }
    }
    static func validate(_ p: PointerPlan) throws {
        try validateMode(p)
        guard p.profile == "synthetic", !p.runID.isEmpty, !p.epoch.isEmpty, p.subjectPID>0,
              !p.steps.isEmpty, p.steps.count<=4096, !p.allowedRectangles.isEmpty,
              p.steps.allSatisfy({ [$0.x,$0.y,$0.seconds,$0.dwell].allSatisfy(\.isFinite) && $0.seconds>=0 && $0.dwell>=0 }),
              p.steps.reduce(0,{$0+$1.seconds+$1.dwell})<=1200,
              p.steps.allSatisfy({ pointAllowed(CGPoint(x:$0.x,y:$0.y),p) }) else { throw DriveError.invalidPlan }
    }
    // Construct the complete pair before pressing, then post down and up back to back with
    // no I/O between them; receipts are written only after the button is released. The
    // guard covers the remaining window: a SIGTERM/SIGINT from verification cleanup that
    // arrives while a button is held posts the matching up before the process exits.
    static func click(at point: CGPoint, post: (CGEvent) -> Void,
                      record: (CGEventType) throws -> Void, guardState: ButtonGuard = .shared) throws {
        guard let down = CGEvent(mouseEventSource:nil,mouseType:.leftMouseDown,mouseCursorPosition:point,mouseButton:.left),
              let up = CGEvent(mouseEventSource:nil,mouseType:.leftMouseUp,mouseCursorPosition:point,mouseButton:.left) else { throw DriveError.cannotCreateEvent }
        down.setIntegerValueField(.mouseEventClickState,value:1)
        up.setIntegerValueField(.mouseEventClickState,value:1)
        guardState.press(down: down, up: up, post: post)
        guardState.release(post: post)
        try record(.leftMouseDown)
        try record(.leftMouseUp)
    }
    static func execute(_ p: PointerPlan, file: FileHandle) throws {
        try validate(p)
        try live(p)
        let access = permission(); try append(row(.global,access),to:file)
        guard access["postEvents"] as? Bool == true else {
            try append(row(.global,["event":"pointer-result","outcome":"not-run","reason":"postEvents-not-granted"]),to:file);return
        }
        var previous = CGPoint(x:p.steps[0].x,y:p.steps[0].y)
        for (index,step) in p.steps.enumerated() {
            let end = CGPoint(x:step.x,y:step.y)
            guard pointAllowed(previous,p),pointAllowed(end,p) else { throw DriveError.outsideScope }
            let count = max(1,Int(ceil(step.seconds*60)))
            for frame in 1...count {
                try live(p)
                guard AXIsProcessTrusted() else { throw DriveError.outsideScope }
                let f = Double(frame)/Double(count)
                let point = CGPoint(x:previous.x+(end.x-previous.x)*f,y:previous.y+(end.y-previous.y)*f)
                guard pointAllowed(point,p) else { throw DriveError.outsideScope }
                guard let event = CGEvent(mouseEventSource:nil,mouseType:.mouseMoved,mouseCursorPosition:point,mouseButton:.left) else { throw DriveError.cannotCreateEvent }
                event.post(tap:.cghidEventTap)
                try append(row(.global,["event":"mouse-moved-posted","runID":p.runID,"epoch":p.epoch,"subjectPID":p.subjectPID,
                    "step":index,"x":point.x,"y":point.y,"uptimeSeconds":ProcessInfo.processInfo.systemUptime,
                    "timestamp":ISO8601DateFormatter().string(from:Date()),"tap":"kCGHIDEventTap"]),to:file)
                if step.seconds>0 { Thread.sleep(forTimeInterval:step.seconds/Double(count)) }
            }
            if step.action == .click {
                try live(p)
                guard AXIsProcessTrusted(),pointAllowed(end,p) else { throw DriveError.outsideScope }
                try click(at:end,post: { $0.post(tap:.cghidEventTap) },record: { type in
                    try append(row(.global,["event":type == .leftMouseDown ? "mouse-button-down-posted" : "mouse-button-up-posted",
                        "runID":p.runID,"epoch":p.epoch,"subjectPID":p.subjectPID,"step":index,
                        "x":end.x,"y":end.y,"button":"left","clickCount":1,
                        "uptimeSeconds":ProcessInfo.processInfo.systemUptime,
                        "timestamp":ISO8601DateFormatter().string(from:Date()),"tap":"kCGHIDEventTap"]),to:file)
                })
            }
            let until = ProcessInfo.processInfo.systemUptime+step.dwell
            while ProcessInfo.processInfo.systemUptime<until { try live(p);Thread.sleep(forTimeInterval:0.025) }
            previous = end
        }
        try append(row(.global,["event":"pointer-result","outcome":"posted","arrivalProof":"requires-correlated-native-receipts"]),to:file)
    }
    /// Pid mode: every event goes to the registered subject only (CGEvent.postToPid), after the subject's pid, start time and
    /// window number are re-observed and equal to the registration. A refusal ends the run; there is no global-tap fallback.
    /// CGWarpMouseCursorPosition is never used, so the real pointer does not move.
    static func mouseEvent(_ type: CGEventType, at point: CGPoint, identity: SubjectIdentity) throws -> CGEvent {
        guard let event = CGEvent(mouseEventSource:nil,mouseType:type,mouseCursorPosition:point,mouseButton:.left) else { throw DriveError.cannotCreateEvent }
        let window = Int64(identity.windowNumber)
        event.setIntegerValueField(.mouseEventWindowUnderMousePointer,value:window)
        event.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent,value:window)
        event.setIntegerValueField(.eventTargetUnixProcessID,value:Int64(identity.pid))
        let pressed = type == .leftMouseDown || type == .leftMouseDragged
        if type == .leftMouseDown || type == .leftMouseUp || type == .leftMouseDragged {
            event.setIntegerValueField(.mouseEventClickState,value:1)
        }
        event.setDoubleValueField(.mouseEventPressure,value:pressed ? 1.0 : 0.0)
        return event
    }
    static func executePid(_ p: PointerPlan, file: FileHandle, poster: PidPoster, guardState: ButtonGuard = .shared) throws {
        let identity = poster.expected
        try validate(p)
        try live(p)
        try SubjectAdmission.admit(identity,observe:SubjectAdmission.liveObserver)
        let access = permission(); try append(row(.pid,access),to:file)
        guard access["postEvents"] as? Bool == true else {
            try append(row(.pid,["event":"pointer-result","outcome":"not-run","reason":"postEvents-not-granted"]),to:file);return
        }
        guardState.setTerminationRoute { poster.post($0) }
        func note(_ event: String,_ index: Int,_ point: CGPoint,_ extra: [String:Any] = [:]) throws {
            var fields: [String:Any] = ["event":event,"runID":p.runID,"epoch":p.epoch,"subjectPID":p.subjectPID,
                "windowNumber":identity.windowNumber,"step":index,"x":point.x,"y":point.y,
                "uptimeSeconds":ProcessInfo.processInfo.systemUptime,
                "timestamp":ISO8601DateFormatter().string(from:Date()),"tap":"postToPid"]
            fields.merge(extra){ $1 }
            try append(row(.pid,fields),to:file)
        }
        var previous = CGPoint(x:p.steps[0].x,y:p.steps[0].y)
        for (index,step) in p.steps.enumerated() {
            let end = CGPoint(x:step.x,y:step.y)
            guard pointAllowed(previous,p),pointAllowed(end,p) else { throw DriveError.outsideScope }
            let count = max(1,Int(ceil(step.seconds*60)))
            for frame in 1...count {
                try live(p); try poster.throwIfRefused()
                guard AXIsProcessTrusted() else { throw DriveError.outsideScope }
                let f = Double(frame)/Double(count)
                let point = CGPoint(x:previous.x+(end.x-previous.x)*f,y:previous.y+(end.y-previous.y)*f)
                guard pointAllowed(point,p) else { throw DriveError.outsideScope }
                let dragging = guardState.isHeld
                poster.post(try mouseEvent(dragging ? .leftMouseDragged : .mouseMoved,at:point,identity:identity))
                try poster.throwIfRefused()
                try note(dragging ? "mouse-dragged-posted" : "mouse-moved-posted",index,point)
                if step.seconds>0 { Thread.sleep(forTimeInterval:step.seconds/Double(count)) }
            }
            try live(p)
            guard AXIsProcessTrusted(),pointAllowed(end,p) else { throw DriveError.outsideScope }
            switch step.action ?? .move {
            case .press:
                let down = try mouseEvent(.leftMouseDown,at:end,identity:identity), up = try mouseEvent(.leftMouseUp,at:end,identity:identity)
                guardState.press(down:down,up:up,post:{ poster.post($0) })
                try poster.throwIfRefused()
                try note("mouse-button-down-posted",index,end,["button":"left","clickCount":1,"pressure":1.0])
            case .release:
                guardState.release(post:{ poster.post($0) })
                try poster.throwIfRefused()
                try note("mouse-button-up-posted",index,end,["button":"left","clickCount":1,"pressure":0.0])
            case .scroll:
                let dx = step.scrollX ?? 0, dy = step.scrollY ?? 0
                guard let wheel = CGEvent(scrollWheelEvent2Source:nil,units:.pixel,wheelCount:2,wheel1:Int32(dy),wheel2:Int32(dx),wheel3:0) else { throw DriveError.cannotCreateEvent }
                wheel.location = end
                wheel.setIntegerValueField(.mouseEventWindowUnderMousePointer,value:Int64(identity.windowNumber))
                wheel.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent,value:Int64(identity.windowNumber))
                poster.post(wheel); try poster.throwIfRefused()
                try note("scroll-posted",index,end,["scrollX":dx,"scrollY":dy])
            case .keyDown, .keyUp:
                let down = step.action == .keyDown
                guard let key = CGEvent(keyboardEventSource:nil,virtualKey:CGKeyCode(step.keyCode ?? 0),keyDown:down) else { throw DriveError.cannotCreateEvent }
                key.setIntegerValueField(.eventTargetUnixProcessID,value:Int64(identity.pid))
                poster.post(key); try poster.throwIfRefused()
                try note(down ? "key-down-posted" : "key-up-posted",index,end,["keyCode":step.keyCode ?? 0])
            case .move, .drag, .click: break // movement frames above are the whole step
            }
            let until = ProcessInfo.processInfo.systemUptime+step.dwell
            while ProcessInfo.processInfo.systemUptime<until { try live(p);try poster.throwIfRefused();Thread.sleep(forTimeInterval:0.025) }
            previous = end
        }
        try append(row(.pid,["event":"pointer-result","outcome":"posted","arrivalProof":"requires-correlated-native-receipts"]),to:file)
    }
    static func entry() throws {
        let args = CommandLine.arguments
        if args.count == 2 && args[1] == "--self-test" {
            try StatusMenuDrive.selfTest() // Decode/validate only; no AX query, I/O or input.
            func fixture(_ profile: String = "synthetic", _ seconds: Double = 1) -> PointerPlan {
                PointerPlan(profile:profile,runID:"fixture",epoch:"epoch",lease:"unused",stop:"unused",output:"unused",subjectPID:1,subjectBundle:"/unused.app",allowedRectangles:[[0,0,100,100]],steps:[.init(x:10,y:10,seconds:seconds,dwell:0.2)])
            }
            try validate(fixture())
            precondition(pointAllowed(CGPoint(x:10,y:10),fixture()))
            precondition(!pointAllowed(CGPoint(x:101,y:10),fixture()))
            for bad in [fixture("owner"),fixture("synthetic",-1),fixture("synthetic",Double.infinity),fixture("synthetic",1201)] {
                do { try validate(bad); preconditionFailure("invalid plan admitted") } catch DriveError.invalidPlan { }
            }
            let oldStep = try JSONDecoder().decode(PointerStep.self,from:Data(#"{"x":10,"y":10,"seconds":0,"dwell":0}"#.utf8))
            precondition(oldStep.action == nil) // Existing U5 plans remain move-only.
            let clickStep = try JSONDecoder().decode(PointerStep.self,from:Data(#"{"action":"click","x":42,"y":24,"seconds":0,"dwell":0.2}"#.utf8))
            precondition(clickStep.action == .click)
            do {
                _ = try JSONDecoder().decode(PointerStep.self,from:Data(#"{"action":"double-click","x":10,"y":10,"seconds":0,"dwell":0}"#.utf8))
                preconditionFailure("unknown click action admitted")
            } catch is DecodingError { }
            let target = CGPoint(x:42,y:24)
            var events: [CGEvent] = [], records: [CGEventType] = []
            try click(at:target,post: { events.append($0) },record: { records.append($0) })
            precondition(events.map(\.type) == [.leftMouseDown,.leftMouseUp])
            precondition(records == [.leftMouseDown,.leftMouseUp])
            precondition(events.allSatisfy { $0.location == target && $0.getIntegerValueField(.mouseEventButtonNumber) == 0 && $0.getIntegerValueField(.mouseEventClickState) == 1 })
            enum ReceiptFailure: Error { case expected }
            for failAt in [CGEventType.leftMouseDown,.leftMouseUp] {
                events = []
                do {
                    try click(at:target,post: { events.append($0) },record: { if $0 == failAt { throw ReceiptFailure.expected } })
                    preconditionFailure("receipt failure swallowed")
                } catch ReceiptFailure.expected { }
                precondition(events.map(\.type) == [.leftMouseDown,.leftMouseUp])
            }
            // No receipt I/O runs between down and up: when the first receipt write starts,
            // both events have already been posted.
            final class Posted { var types: [CGEventType] = [] }
            let posted = Posted()
            try click(at:target,post: { posted.types.append($0.type) },record: { type in
                if type == .leftMouseDown { precondition(posted.types == [.leftMouseDown,.leftMouseUp]) }
            })
            // A termination while the button is held posts exactly one up, after the down.
            final class Seen { var types: [CGEventType] = [] }
            guard let pDown = CGEvent(mouseEventSource:nil,mouseType:.leftMouseDown,mouseCursorPosition:target,mouseButton:.left),
                  let pUp = CGEvent(mouseEventSource:nil,mouseType:.leftMouseUp,mouseCursorPosition:target,mouseButton:.left) else { throw DriveError.cannotCreateEvent }
            let held = ButtonGuard(), heldSeen = Seen()
            held.press(down: pDown, up: pUp, post: { heldSeen.types.append($0.type) })
            precondition(held.terminate(post: { heldSeen.types.append($0.type) }))
            precondition(heldSeen.types == [.leftMouseDown,.leftMouseUp])
            // After a normal release, termination posts nothing.
            let done = ButtonGuard(), doneSeen = Seen()
            done.press(down: pDown, up: pUp, post: { doneSeen.types.append($0.type) })
            done.release(post: { doneSeen.types.append($0.type) })
            precondition(!done.terminate(post: { doneSeen.types.append($0.type) }))
            precondition(doneSeen.types == [.leftMouseDown,.leftMouseUp])
            // Termination before any press posts nothing (no up without a down).
            let idle = ButtonGuard(), idleSeen = Seen()
            precondition(!idle.terminate(post: { idleSeen.types.append($0.type) }) && idleSeen.types.isEmpty)
            // ---- Explicit pid mode (the default stays global) ----
            // Mode parsing: absent is global; only "global" and "pid" exist.
            let parsedDefault = try SubjectAdmission.parseMode(nil), parsedGlobal = try SubjectAdmission.parseMode("global"), parsedPid = try SubjectAdmission.parseMode("pid")
            precondition(parsedDefault == .global && parsedGlobal == .global && parsedPid == .pid)
            for bad in ["PID","Global","","pid ","hid","both"] {
                do { _ = try SubjectAdmission.parseMode(bad); preconditionFailure("unknown mode admitted") } catch DriveError.invalidPlan { } catch { preconditionFailure("wrong error: \(error)") }
            }
            func pidPlan(_ steps: [PointerStep], window: Int? = 77, seconds: Int64? = 1000, micro: Int64? = 5, mode: String? = "pid") -> PointerPlan {
                PointerPlan(profile:"synthetic",runID:"fixture",epoch:"epoch",lease:"unused",stop:"unused",output:"unused",subjectPID:4242,subjectBundle:"/unused.app",
                            allowedRectangles:[[0,0,100,100]],steps:steps,inputMode:mode,subjectStartSeconds:seconds,subjectStartMicroseconds:micro,subjectWindowNumber:window)
            }
            func step(_ action: PointerAction?,key: Int? = nil,sx: Int? = nil,sy: Int? = nil) -> PointerStep {
                PointerStep(x:10,y:10,seconds:0,dwell:0,action:action,keyCode:key,scrollX:sx,scrollY:sy)
            }
            let good = [step(nil),step(.press),step(.drag),step(.release),step(.scroll,sy:-20),step(.keyDown,key:36),step(.keyUp,key:36)]
            try validate(pidPlan(good))
            func refused(_ plan: PointerPlan) { do { try validate(plan); preconditionFailure("invalid plan admitted") } catch DriveError.invalidPlan { } catch { preconditionFailure("wrong error: \(error)") } }
            refused(pidPlan(good,window:nil)); refused(pidPlan(good,window:0)); refused(pidPlan(good,seconds:nil)); refused(pidPlan(good,micro:1_000_000))
            refused(pidPlan([step(.click)])); refused(pidPlan([step(.press)])); refused(pidPlan([step(.drag)])); refused(pidPlan([step(.release)]))
            refused(pidPlan([step(.press),step(.press),step(.release)])); refused(pidPlan([step(.press),step(nil),step(.release)]))
            refused(pidPlan([step(.keyDown,key:200),step(.keyUp,key:200)])); refused(pidPlan([step(.keyUp,key:1)])); refused(pidPlan([step(.keyDown,key:1)]))
            refused(pidPlan([step(.scroll)])); refused(pidPlan([step(.scroll,sx:5000)]))
            // Global stays what it was: no pid fields, no new actions.
            refused(pidPlan([step(nil)],mode:nil)); refused(pidPlan([step(.press)],window:nil,seconds:nil,micro:nil,mode:"global"))
            try validate(pidPlan([step(nil),step(.click)],window:nil,seconds:nil,micro:nil,mode:nil))
            // Admission: every registered field must match; a missing observation refuses.
            let registered = SubjectIdentity(pid:4242,startSeconds:1000,startMicroseconds:5,windowNumber:77)
            try SubjectAdmission.admit(registered,observe:{ _,_ in registered })
            for changed in [SubjectIdentity(pid:4243,startSeconds:1000,startMicroseconds:5,windowNumber:77),
                            SubjectIdentity(pid:4242,startSeconds:1001,startMicroseconds:5,windowNumber:77),
                            SubjectIdentity(pid:4242,startSeconds:1000,startMicroseconds:6,windowNumber:77),
                            SubjectIdentity(pid:4242,startSeconds:1000,startMicroseconds:5,windowNumber:78)] {
                do { try SubjectAdmission.admit(registered,observe:{ _,_ in changed }); preconditionFailure("changed subject admitted") } catch DriveError.subjectChanged { } catch { preconditionFailure("wrong error: \(error)") }
            }
            do { try SubjectAdmission.admit(registered,observe:{ _,_ in nil }); preconditionFailure("absent subject admitted") } catch DriveError.subjectChanged { } catch { preconditionFailure("wrong error: \(error)") }
            // Event fields: window number, click count and pressure; the event has no global destination.
            let pidDown = try mouseEvent(.leftMouseDown,at:target,identity:registered), pidUp = try mouseEvent(.leftMouseUp,at:target,identity:registered)
            let pidMove = try mouseEvent(.mouseMoved,at:target,identity:registered)
            precondition(pidDown.getIntegerValueField(.mouseEventWindowUnderMousePointer) == 77)
            precondition(pidDown.getIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent) == 77)
            precondition(pidDown.getIntegerValueField(.eventTargetUnixProcessID) == 4242)
            precondition(pidDown.getIntegerValueField(.mouseEventClickState) == 1 && pidDown.getDoubleValueField(.mouseEventPressure) == 1.0)
            precondition(pidUp.getIntegerValueField(.mouseEventClickState) == 1 && pidUp.getDoubleValueField(.mouseEventPressure) == 0.0)
            precondition(pidMove.getDoubleValueField(.mouseEventPressure) == 0.0 && pidMove.location == target)
            // The poster sends only to the registered pid, admits before every event, and never falls back.
            final class Sent { var pids: [Int32] = [], types: [CGEventType] = [] }
            final class Live { var identity: SubjectIdentity? ; init(_ i: SubjectIdentity?) { identity = i } }
            let sent = Sent(), liveBox = Live(registered)
            let poster = PidPoster(expected:registered,observe:{ _,_ in liveBox.identity },send:{ sent.pids.append($1); sent.types.append($0.type) })
            poster.post(pidMove); poster.post(pidDown)
            precondition(sent.pids == [4242,4242] && !poster.refused)
            liveBox.identity = SubjectIdentity(pid:4242,startSeconds:1000,startMicroseconds:5,windowNumber:99) // window changed before the third event
            poster.post(pidUp)
            precondition(sent.pids.count == 2 && poster.refused) // refused, nothing posted anywhere else
            do { try poster.throwIfRefused(); preconditionFailure("refusal not reported") } catch DriveError.subjectChanged { } catch { preconditionFailure("wrong error: \(error)") }
            // Release on termination goes to the same pid, only while the subject is still the registered one.
            for subjectGone in [false,true] {
                let seen = Sent(), liveIdentity = Live(registered)
                let p2 = PidPoster(expected:registered,observe:{ _,_ in liveIdentity.identity },send:{ seen.pids.append($1); seen.types.append($0.type) })
                let g = ButtonGuard()
                g.setTerminationRoute { p2.post($0) }
                g.press(down:pidDown,up:pidUp,post:{ p2.post($0) })
                precondition(g.isHeld)
                if subjectGone { liveIdentity.identity = nil }
                precondition(g.terminate(post:{ p2.post($0) }))
                if subjectGone { precondition(seen.types == [.leftMouseDown] && p2.refused) }
                else { precondition(seen.types == [.leftMouseDown,.leftMouseUp] && seen.pids == [4242,4242]) }
            }
            // Rows name the mode.
            precondition(row(.pid,["event":"x"])["inputMode"] as? String == "pid" && row(.global,["event":"x"])["inputMode"] as? String == "global")
            print("PASS pointer bounds/profile/duration, move compatibility, click pair/coordinates, failure release, no I/O between down and up, termination release, pid mode parsing/admission/refusal/release; no permission query or event posted");return
        }
        if args.count == 2 && args[1] == "--check" {
            let data = try JSONSerialization.data(withJSONObject:permission(),options:[.sortedKeys]);print(String(decoding:data,as:UTF8.self));return
        }
        if args.count == 3 && args[1] == "--status-menu-plan" {
            try StatusMenuDrive.entry(path:args[2]);return
        }
        guard args.count == 3 && args[1] == "--plan" else { throw DriveError.invalidPlan }
        let plan = try JSONDecoder().decode(PointerPlan.self,from:Data(contentsOf:URL(fileURLWithPath:args[2])))
        let path = URL(fileURLWithPath:plan.output)
        guard !FileManager.default.fileExists(atPath:path.path) else { throw DriveError.invalidPlan }
        guard FileManager.default.createFile(atPath:path.path,contents:nil,attributes:[.posixPermissions:0o600]) else { throw DriveError.invalidPlan }
        let out = try FileHandle(forWritingTo:path);defer { try? out.close() }
        let modeName = (try? SubjectAdmission.parseMode(plan.inputMode))?.rawValue ?? "invalid"
        do {
            switch try SubjectAdmission.parseMode(plan.inputMode) {
            case .global: try execute(plan,file:out)
            case .pid:
                let poster = PidPoster(expected:try SubjectAdmission.registered(plan),observe:SubjectAdmission.liveObserver,send:{ $0.postToPid($1) })
                try executePid(plan,file:out,poster:poster)
            }
        }
        catch { try append(["event":"pointer-result","outcome":"not-run","reason":"scope-lease-or-subject-ended","inputMode":modeName],to:out);throw error }
    }
    static func main() {
        ButtonGuard.shared.installTerminationRelease()
        do { try entry() }
        catch { print("{\"event\":\"pointer-error\",\"outcome\":\"not-run\",\"reason\":\"invalid-or-ended-verification-contract\"}");exit(1) }
    }
}
#else
#error("pointer_drive is test-only; compile with MODELPLAN_TEST_ONLY_SPI")
#endif
