// SPDX-License-Identifier: MIT
import CoreGraphics
import ModelPlanDock
import ModelPlanSettings

/// Geometry returned by an injected appearance, already scaled in view-local points.
struct DockHoverStation {
    let inward: CGVector
    let pitch: CGFloat
}

public struct StaticDockGeometry {
    public var hoverRects: [CGRect]
    public var sliverLength: CGFloat
    public var sliverThickness: CGFloat
    public var sliverAlongAnchor: CGFloat?
    public var sliverImage: CGImage?
    public var sliverScale: Int
    public var consoleButton: CGRect?
    public var dragRegions: DockBackgroundDragRegions?
    /// Identity and along-strip positions supplied by the active appearance.
    public var noticeStationBySubscription: [String: String] = [:]
    public var noticeStationPositions: [String: CGFloat] = [:]
    public var noticeUnit: CGFloat = 1
    /// Normalized along-axis member pitch ranges registered by the active appearance.
    public var quotaPitchRanges: [String: ClosedRange<Double>] = [:]
    /// The same pitches before clamping to the strip: the sliver glow is laid out over the whole pitch (G3-51).
    public var quotaPitchSpans: [String: ClosedRange<Double>] = [:]
    var hoverStations: [String: DockHoverStation] = [:]
    public init(hoverRects: [CGRect], sliverLength: CGFloat = 52, sliverThickness: CGFloat = 4, consoleButton: CGRect? = nil, dragRegions: DockBackgroundDragRegions? = nil, sliverAlongAnchor: CGFloat? = nil, sliverImage: CGImage? = nil, sliverScale: Int = 1) {
        self.hoverRects = hoverRects; self.sliverLength = sliverLength; self.sliverThickness = sliverThickness
        self.consoleButton = consoleButton; self.dragRegions = dragRegions
        self.sliverAlongAnchor = sliverAlongAnchor; self.sliverImage = sliverImage; self.sliverScale = sliverScale
    }

    @MainActor public mutating func scaleRegistration(by factor: CGFloat) {
        func rect(_ r: CGRect) -> CGRect {
            .init(x: r.minX * factor, y: r.minY * factor, width: r.width * factor, height: r.height * factor)
        }
        hoverRects = hoverRects.map(rect); sliverLength *= factor; sliverThickness *= factor
        sliverAlongAnchor = sliverAlongAnchor.map { $0 * factor }; consoleButton = consoleButton.map(rect)
        if let regions = dragRegions {
            var transform = CGAffineTransform(scaleX: factor, y: factor)
            if let body = regions.body.copy(using: &transform) {
                dragRegions = .init(body: body, grips: regions.grips.compactMap { $0.copy(using: &transform) },
                                    excludedControls: regions.excludedControls.map(rect))
            }
        }
    }
    public mutating func registerSliver(hullBounds: CGRect, expandedSize: CGSize, edge: SettingsDockEdge,
                                       parameters: DockSliverParameters = .current, scale: CGFloat = 1) throws {
        guard !hullBounds.isNull, !hullBounds.isEmpty else { throw DockEdgeError.invalidGeometry }
        let metrics = try parameters.resolve(fullSpan: edge.isHorizontal ? hullBounds.width : hullBounds.height, scale: scale)
        sliverLength = metrics.length; sliverThickness = metrics.thickness
        sliverAlongAnchor = edge.isHorizontal ? hullBounds.midX : expandedSize.height - hullBounds.midY
    }
}
