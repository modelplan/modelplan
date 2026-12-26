// SPDX-License-Identifier: MIT
import XCTest
import ModelPlanShellInterface
@testable import ModelPlanCockpitWeb

final class ShellLayoutTests: XCTestCase {
    @MainActor private final class Shell: HardwareShell {
        let layout: ShellLayout
        var onInput: ((HardwareInput) -> Void)?
        init(layout: ShellLayout) { self.layout = layout }
        func apply(_ frame: HardwareFrame) { XCTFail("Mounting geometry must not apply a hardware frame") }
    }

    @MainActor func testD833MountKeepsWebGeometryAndReadsNativeLayoutThroughTheShellInterface() async throws {
        let usable = CGRect(x: 0, y: 0, width: 1200, height: 800)
        let anchor = CGRect(x: 700, y: 800, width: 28, height: 24)
        let fitted = try XCTUnwrap(CockpitShellLayout.fit(usable: usable, anchor: anchor, size: .percent85))
        XCTAssertEqual(fitted.pageSize, CGSize(width: 580, height: 528))
        XCTAssertEqual(fitted.frame.size, CGSize(width: 493, height: 449))
        XCTAssertEqual(fitted.frame.maxY, 794)
        let shell = Shell(layout: try ShellLayout.decode(Data("""
            {"version":1,"family":"deck","surfaces":[{"id":"deck","width":10,"height":10,"parts":[
             {"id":"lcd","kind":"lcd","rect":{"x":0,"y":0,"w":10,"h":10},"section":"lcd",
              "focusIndex":null,"a11yKey":null,"parent":null,"bezel":null,"inkRect":null}]}]}
            """.utf8)))
        var webFrame: CGRect?, webZoom: CGFloat?
        CockpitWindowLayout.Mount.web { frame, zoom in
            webFrame = frame
            webZoom = zoom
        }.place(fitted)
        XCTAssertEqual(webFrame, fitted.webFrame)
        XCTAssertEqual(webZoom, fitted.scale)

        var nativeFrame: CGRect?, surfaceID: String?
        CockpitWindowLayout.Mount.shell(shell) { fit, layout in
            nativeFrame = fit.frame
            surfaceID = layout.surfaces.first?.id
        }.place(fitted)
        XCTAssertEqual(nativeFrame, fitted.frame)
        XCTAssertEqual(surfaceID, "deck")
    }

    func testD60SizesFitOrShrinkToTheScreen() throws {
        let anchor = CGRect(x: 700, y: 820, width: 28, height: 24)
        for size in CockpitSize.allCases {
            for height: CGFloat in [820, 450] {
                let usable = CGRect(x: 0, y: 0, width: 1440, height: height)
                let fit = try XCTUnwrap(CockpitShellLayout.fit(usable: usable, anchor: anchor, size: size))
                let chosen = size.scale(screenWidth: usable.width)
                XCTAssertEqual(fit.scale, min(chosen, (height - 10) / 528), accuracy: 1e-9)
                XCTAssertEqual(fit.sizeFellBack, chosen * 528 > height - 10)
                XCTAssertTrue(usable.contains(fit.frame))
            }
        }
    }

    func testD60PlacementUsesTheFinalScaledWidth() throws {
        let usable = CGRect(x: 0, y: 0, width: 1440, height: 900)
        let anchor = CGRect(x: 700, y: 900, width: 28, height: 24)
        let fit = try XCTUnwrap(CockpitShellLayout.fit(usable: usable, anchor: anchor, size: .percent85))
        XCTAssertEqual(fit.frame.width, 493)
        XCTAssertEqual(fit.frame.midX, anchor.midX, accuracy: 0.5)
        let edge = try XCTUnwrap(CockpitShellLayout.fit(usable: usable, anchor: anchor.offsetBy(dx: 700, dy: 0), size: .percent85))
        XCTAssertEqual(edge.frame.maxX, usable.maxX)
        XCTAssertEqual(edge.frame.width, fit.frame.width)
    }

    func testD500AutoFillsTheRoomOnEveryScreenWidth() throws {
        for width: CGFloat in [480, 1280, 1470, 2560] {
            let usable = CGRect(x: 0, y: 0, width: width, height: 490)
            let fit = try XCTUnwrap(CockpitShellLayout.fit(usable: usable, anchor: CockpitShellLayout.hiddenIconAnchor(usable: usable)))
            XCTAssertEqual(fit.scale, min(width / 580, 480 / 528), accuracy: 1e-9)
            XCTAssertTrue(usable.contains(fit.frame))
        }
    }

    func testD51DragRegionScalesWithThePage() throws {
        let usable = CGRect(x: 0, y: 0, width: 1440, height: 900)
        let fit = try XCTUnwrap(CockpitShellLayout.fit(usable: usable, anchor: CockpitShellLayout.hiddenIconAnchor(usable: usable), size: .percent85))
        XCTAssertEqual(fit.scaledTitleDragFrame.width, 160 * fit.scale, accuracy: 1e-9)
        XCTAssertEqual(fit.frame.height - fit.scaledTitleDragFrame.maxY, 16 * fit.scale, accuracy: 1e-9)
    }

    func testD88OpensCentredUnderTheIcon() throws {
        let usable = CGRect(x: 0, y: 0, width: 1440, height: 1100)
        let anchor = CGRect(x: 700, y: 1100, width: 28, height: 24)
        let fit = try XCTUnwrap(CockpitShellLayout.fit(usable: usable, anchor: anchor))
        XCTAssertEqual(fit.frame.midX, anchor.midX)
        XCTAssertEqual(fit.frame.maxY, 1094)
    }

    func testD444LandingWithNoRoomKeepsTheLayout() {
        let home = CGRect(x: 0, y: 0, width: 580, height: 528)
        XCTAssertEqual(CockpitDetachLanding.frame(home: home, visible: home), home)
    }

    @MainActor func testSessionRemembersAtMostEightArrangementsAcrossPageReplacement() {
        let session = CockpitShellSession(); session.detached = true
        for index in 0..<9 { session.remember(.init(x: index, y: index), arrangement: String(index)) }
        XCTAssertNil(session.origin(for: "0")); XCTAssertEqual(session.origin(for: "8"), .init(x: 8, y: 8))
        XCTAssertTrue(session.detached)
    }
    func testInvalidPlacementCannotAdmitAFrame() {
        let anchor = CGRect(x:700,y:1000,width:20,height:22)
        for usable in [CGRect.zero,CGRect.null,CGRect.infinite] {
            XCTAssertNil(CockpitShellLayout.fit(usable:usable,anchor:anchor),"Invalid usable area: null=\(usable.isNull), infinite=\(usable.isInfinite), empty=\(usable.isEmpty)")
        }
        XCTAssertNil(CockpitShellLayout.fit(usable:.init(x:0,y:0,width:1400,height:1000),anchor:.init(x:CGFloat.nan,y:1000,width:20,height:22)))
    }
    func testAttachedAnchorClampsBothEdgesOfAnOffOriginDisplay() throws {
        let usable = CGRect(x:-1440,y:100,width:1440,height:1000)
        let left = try XCTUnwrap(CockpitShellLayout.fit(usable:usable,anchor:.init(x:-3000,y:1100,width:20,height:22)))
        let right = try XCTUnwrap(CockpitShellLayout.fit(usable:usable,anchor:.init(x:2000,y:1100,width:20,height:22)))
        XCTAssertEqual(left.frame.minX,-1440)
        XCTAssertEqual(right.frame.maxX,0)
        XCTAssertEqual(left.frame.maxY,1094)
        XCTAssertEqual(right.frame.size,left.frame.size)
    }
    /// D378 (owner, 11-21): a status item that is not visible anchors the attached cockpit just below the notch's RIGHT
    /// edge; without a notch, where a notch edge would be (100 pt right of centre).
    @MainActor func testAnInvisibleStatusItemAnchorsAtTheNotchsRightEdgeOrWhereItWouldBe() throws {
        let frame = CGRect(x: 0, y: 0, width: 1512, height: 982), usable = CGRect(x: 0, y: 0, width: 1512, height: 945)
        let notch = CockpitShellLayout.menuBarEdgeAnchor(screen: CockpitScreen(frame: frame, visibleFrame: usable, notchRightEdge: 851))
        XCTAssertEqual(notch, CGRect(x: 851, y: 945, width: 42, height: 37), "right of the camera housing, the menu bar's height")
        let plain = CockpitShellLayout.menuBarEdgeAnchor(screen: CockpitScreen(frame: frame, visibleFrame: usable))
        XCTAssertEqual(plain.minX, 756 + 100, "no notch: the nominal notch edge right of the menu bar's centre")
        XCTAssertEqual(plain.minY, usable.maxY)
        let fit = try XCTUnwrap(CockpitShellLayout.fit(usable: usable, anchor: notch))
        XCTAssertEqual(fit.frame.midX, notch.midX, accuracy: 0.5)
    }
    @MainActor func testUpdatingOneArrangementDoesNotConsumeExtraMemorySlots() {
        let session = CockpitShellSession()
        for index in 0..<12 { session.remember(.init(x:index,y:index),arrangement:"same") }
        for index in 0..<7 { session.remember(.init(x:index,y:index),arrangement:"other-\(index)") }
        XCTAssertEqual(session.origin(for:"same"),.init(x:11,y:11))
        XCTAssertEqual(session.origin(for:"other-0"),.zero)
    }
    func testPinnedLegacyPageIsRejectedBeforeQueryAuthority() throws {
        let state = CockpitBridgeState(context: try .init(sessionID: UUID(), storeEpoch: "synthetic", generation: 1))
        let load = try state.load(.init(theme: .night, locale: .en, profile: .full, reduceMotion: true), shell: .init(closed: false, attached: true, forcedClosed: false, tier: .tall))
        var ack = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(load.utf8)) as? [String: Any])
        ack["shell"] = nil; ack["appearance"] = nil; ack["redBelow"] = nil; ack["yellowBelow"] = nil; ack["showUsedPercent"] = nil; ack["showAllModels"] = nil; ack["type"] = "ready"; ack["sequence"] = "1"
        XCTAssertThrowsError(try state.accept(String(decoding: JSONSerialization.data(withJSONObject: ack), as: UTF8.self), source: .init(mainFrame: true, origin: "modelplan-cockpit://bundle")))
        XCTAssertFalse(state.supportsAppearance)
        XCTAssertNil(state.queryTicket)
        XCTAssertThrowsError(try state.setAppearance(.init(theme: .night, locale: .zhCN, profile: .full)))
    }
    func testAppearanceUpdatePreservesPageContextAndRejectsAfterPrivacyBarrier() throws {
        let state = CockpitBridgeState(context: try .init(sessionID: UUID(), storeEpoch: "synthetic", generation: 1))
        let load = try state.load(.init(theme: .night, locale: .en, profile: .full), shell: .init(closed: false, attached: true, forcedClosed: false, tier: .tall))
        var ack = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(load.utf8)) as? [String: Any])
        let initialAppearance = try XCTUnwrap(ack["appearance"] as? [String: Any])
        XCTAssertEqual(Set(initialAppearance.keys), ["theme", "locale", "reduceMotion", "reduceTransparency", "showProjectNames"], "v2 load appearance excludes shell/profile state")
        ack["shell"] = nil; ack["appearance"] = nil; ack["redBelow"] = nil; ack["yellowBelow"] = nil; ack["showUsedPercent"] = nil; ack["showAllModels"] = nil; ack["type"] = "ready"; ack["sequence"] = "1"; ack["appearanceVersion"] = 2; ack["capabilities"] = ["appearanceUpdates", "shellState", "shellActions"]
        let raw = String(decoding: try JSONSerialization.data(withJSONObject: ack), as: UTF8.self)
        _ = try state.accept(raw, source: .init(mainFrame: true, origin: "modelplan-cockpit://bundle"))
        XCTAssertTrue(state.supportsAppearance)
        let ticket = state.queryTicket
        let update = try state.setAppearance(.init(theme: .night, locale: .zhCN, profile: .full, reduceMotion: true, shutterClosed: true))
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(update.utf8)) as? [String: Any])
        let appearance = object
        XCTAssertEqual(object["type"] as? String, "appearance")
        XCTAssertEqual(appearance["locale"] as? String, "zh-CN")
        XCTAssertEqual(appearance["reduceMotion"] as? Bool, true)
        XCTAssertEqual(appearance["reduceTransparency"] as? Bool, false)
        let shellRaw = try state.setShell(.init(closed: true, attached: false, forcedClosed: true, tier: .tall))
        let shell = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(shellRaw.utf8)) as? [String: Any])
        XCTAssertEqual(shell["profile"] as? String, "closed")
        XCTAssertEqual(shell["tier"] as? String, "tall", "D444: the wire keeps one tier")
        XCTAssertEqual(shell["attached"] as? Bool, false)
        XCTAssertEqual(shell["forcedClosed"] as? Bool, true)
        XCTAssertEqual(ticket, state.queryTicket)
        _ = try state.clear()
        XCTAssertThrowsError(try state.setAppearance(.init(theme: .night, locale: .en, profile: .full)))
        state.dispose()
        XCTAssertThrowsError(try state.setAppearance(.init(theme: .night, locale: .en, profile: .full)))
    }
}
