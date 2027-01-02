// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanTEShell
import ModelPlanShellInterface
import XCTest

/// The one shadow of the TE windows: the Deck, Glance and the hover card and the floating widget share a pair.
final class TEOuterShadowPanelTests: XCTestCase {
  @MainActor
  func testEveryBodyWearsTheSamePairAndNothingIsDrawnUnderIt() throws {
    _ = NSApplication.shared
    let owner = NSPanel(contentRect: CGRect(x: 300, y: 300, width: 200, height: 120), styleMask: [.borderless, .nonactivatingPanel],
                        backing: .buffered, defer: false)
    owner.isReleasedWhenClosed = false
    defer { owner.close() }
    let shadow = TEOuterShadowPanel()
    defer { shadow.detach() }
    typealias Expected = (cast: TEOuterShadowPanel.Cast, opacity: [Float], sigma: [CGFloat], offset: [CGSize])
    // #4036 specifies offsets and Gaussian sigma in 2x pixels, here in AppKit points.
    let window = [CGSize(width: 0.47, height: -1.01), CGSize(width: 3.67, height: -7.92)]
    let pairs: [Expected] = [
      (.window(dark: false), [0.16, 0.26], [2.5, 13], window),
      (.window(dark: true), [0.38, 0.50], [2.5, 13], window),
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
      XCTAssertEqual(shadow.casts[1].shadowPath?.boundingBoxOfPath, body)
      // A one-point stroke centred on the contour leaves half a point outside.
      XCTAssertEqual(shadow.rim.count, 4)
      for edge in shadow.rim {
        XCTAssertEqual(edge.lineWidth, 1)
        XCTAssertNotNil(edge.strokeColor)
        XCTAssertNil(edge.fillColor)
      }
      let top = try XCTUnwrap(shadow.rim.first)
      XCTAssertEqual(try XCTUnwrap(top.path).boundingBoxOfPath.maxY, body.maxY, accuracy: 0.001)
      let alpha = try XCTUnwrap(top.strokeColor).alpha
      XCTAssertEqual(alpha, pair.cast == .window(dark: true) ? 0.75 : 0.46, accuracy: 0.001)
      XCTAssertEqual(try XCTUnwrap(shadow.rim[2].strokeColor).alpha, 0.72 * alpha, accuracy: 0.001)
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
    defer { shadow.detach() }
    shadow.place(under: owner, radius: 12, cast: .window(dark: true))
    let layer = try XCTUnwrap(shadow.contentView?.layer)
    for (part, start) in [(CGRect(x: 140, y: 0, width: 60, height: 120), CGRect(x: 187, y: 0, width: 107, height: 214)),
                          (CGRect(x: 0, y: 0, width: 60, height: 120), CGRect(x: 0, y: 0, width: 107, height: 214))] {
      shadow.fade(to: 1, seconds: 0.16, reveal: part)
      let mask = try XCTUnwrap(layer.mask as? CAShapeLayer)
      let grow = try XCTUnwrap(mask.animation(forKey: "te.shadow.reveal") as? CABasicAnimation)
      XCTAssertEqual((grow.fromValue as! CGPath).boundingBoxOfPath, start)
      XCTAssertEqual(mask.path?.boundingBoxOfPath, CGRect(x: 0, y: 0, width: 294, height: 214), "the whole shadow at the end")
      XCTAssertEqual(grow.duration, 0.16, accuracy: 1e-9)
    }
    owner.setFrame(CGRect(x: 300, y: 280, width: 200, height: 140), display: false)
    shadow.place(under: owner, radius: 12, cast: .window(dark: true))
    XCTAssertNil(layer.mask)
  }
}
