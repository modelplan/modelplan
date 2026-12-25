// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanShellInterface
import XCTest

/// The one shadow of the TE windows: the Deck, Glance and the hover card share a pair, the floating widget has a smaller one.
final class TEOuterShadowPanelTests: XCTestCase {
  @MainActor
  func testEveryBodyWearsTheSamePairAndNothingIsDrawnUnderIt() throws {
    _ = NSApplication.shared
    let owner = NSPanel(contentRect: CGRect(x: 300, y: 300, width: 200, height: 120), styleMask: [.borderless, .nonactivatingPanel],
                        backing: .buffered, defer: false)
    owner.isReleasedWhenClosed = false
    defer { owner.close() }
    let shadow = TEOuterShadowPanel()
    typealias Expected = (cast: TEOuterShadowPanel.Cast, opacity: [Float], sigma: [CGFloat], offset: [CGSize], spread: CGFloat)
    let window = [CGSize(width: 0.9, height: -1.2), CGSize(width: 4.5, height: -6)]
    let pairs: [Expected] = [
      (.window(dark: false), [0.42, 0.30], [1.25, 6.5], window, -2.5),
      (.window(dark: true), [0.48, 0.35], [1.25, 6.5], window, -2.5),
      (.floatingWidget, [0.34, 0.22], [0.8, 3.5], [CGSize(width: 0.6, height: -0.8), CGSize(width: 2.4, height: -3.2)], -1.5),
    ]
    for pair in pairs {
      shadow.place(under: owner, radius: 12, cast: pair.cast)
      let margin = pair.cast.margin, body = CGRect(x: margin, y: margin, width: 200, height: 120)
      XCTAssertTrue(shadow.parent === owner)
      XCTAssertFalse(shadow.hasShadow)
      XCTAssertTrue(shadow.ignoresMouseEvents)
      XCTAssertEqual(shadow.frame, owner.frame.insetBy(dx: -margin, dy: -margin))
      XCTAssertEqual(shadow.casts.map(\.shadowOpacity), pair.opacity)
      XCTAssertEqual(shadow.casts.map(\.shadowRadius), pair.sigma)
      XCTAssertEqual(shadow.casts.map(\.shadowOffset), pair.offset)
      XCTAssertEqual(shadow.casts[0].shadowPath?.boundingBoxOfPath, body)
      XCTAssertEqual(shadow.casts[1].shadowPath?.boundingBoxOfPath, body.insetBy(dx: -pair.spread, dy: -pair.spread))
      let outside = try XCTUnwrap(shadow.outsideBody.path)
      XCTAssertFalse(outside.contains(CGPoint(x: body.midX, y: body.midY), using: .evenOdd), "nothing under the body")
      XCTAssertTrue(outside.contains(CGPoint(x: body.midX, y: body.minY - 4), using: .evenOdd))
    }
    shadow.detach()
    XCTAssertNil(shadow.parent)
    XCTAssertFalse(shadow.isVisible)
  }

  /// #3048: while a drawer opens, the shadow shows around the part of the body that shows; a side of that part on the
  /// body's own edge keeps the whole margin. A body of another size is not cut by the earlier reveal.
  @MainActor
  func testTheShadowComesInWithAPartOfItsBody() throws {
    _ = NSApplication.shared
    let owner = NSPanel(contentRect: CGRect(x: 300, y: 300, width: 200, height: 120), styleMask: [.borderless, .nonactivatingPanel],
                        backing: .buffered, defer: false)
    owner.isReleasedWhenClosed = false
    defer { owner.close() }
    let shadow = TEOuterShadowPanel()
    shadow.place(under: owner, radius: 12, cast: .window(dark: true))
    let layer = try XCTUnwrap(shadow.contentView?.layer)
    for (part, start) in [(CGRect(x: 140, y: 0, width: 60, height: 120), CGRect(x: 176, y: 0, width: 96, height: 192)),
                          (CGRect(x: 0, y: 0, width: 60, height: 120), CGRect(x: 0, y: 0, width: 96, height: 192))] {
      shadow.fade(to: 1, seconds: 0.16, reveal: part)
      let mask = try XCTUnwrap(layer.mask as? CAShapeLayer)
      let grow = try XCTUnwrap(mask.animation(forKey: "te.shadow.reveal") as? CABasicAnimation)
      XCTAssertEqual((grow.fromValue as! CGPath).boundingBoxOfPath, start)
      XCTAssertEqual(mask.path?.boundingBoxOfPath, CGRect(x: 0, y: 0, width: 272, height: 192), "the whole shadow at the end")
      XCTAssertEqual(grow.duration, 0.16, accuracy: 1e-9)
    }
    owner.setFrame(CGRect(x: 300, y: 280, width: 200, height: 140), display: false)
    shadow.place(under: owner, radius: 12, cast: .window(dark: true))
    XCTAssertNil(layer.mask)
    shadow.detach()
  }
}
