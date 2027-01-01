// SPDX-License-Identifier: MIT
// CR-4503a: the first-run consent list, its tour and the Quota rows.
import XCTest
import ModelPlanWire
@testable import ModelPlanAppIntegration
@testable import ModelPlanCockpitWeb

private struct EdgeConsentTool: Decodable {
    let id: String, name: String, detected: Bool, quotaLocations: [String]?
}

extension G1SettingsJourneys {
    func testHostedDesignCaptureConsentLocation() async throws {
        try await edgeCaptures("te-consent-location") { capture, suffix, locale, dark in
            let tools = try JSONDecoder().decode([EdgeConsentTool].self, from: self.edgeOutput(["consent-tools"]))
            let detected = tools.map {
                CockpitDetectedTool(id: $0.id, name: $0.name, detected: $0.detected, quotaLocations: $0.quotaLocations ?? [])
            }
            var images: [[String: Any]] = []
            for variant in ["first-run-mixed", "first-run-tour", "quota-consent"] {
                let quota = variant == "quota-consent"
                do {
                    // The host's appearance sends seen, which hides consent rows on Quota (D943).
                    images += try await self.edgeDeck(capture, area: quota ? "consent-quota" : "consent-first-run",
                        suffix: suffix, locale: locale, dark: dark, tour: variant == "first-run-tour",
                        detectedTools: detected, sendAppearance: !quota) { page in
                        switch variant {
                        case "first-run-mixed", "first-run-tour":
                            let waiting = WireCatalogue.sentence("consent.waiting", locale: locale)!
                            let unknown = locale == "en-US" ? "Source not identified" : "尚未识别本机额度读取位置"
                            let lines = "[...document.querySelectorAll('.te-first-row > span')]"
                            try await page.waitDOM("\(lines).length === 3 && \(lines)[0].textContent === '\(waiting)' && "
                                + "\(lines)[1].textContent === '\(unknown)' && \(lines)[2].querySelectorAll('small').length === 1 && "
                                + "document.querySelectorAll('.te-first-row small').length === 1")
                            let tour = "document.querySelector('.te-tour[data-step=\"1\"]')"
                            try await page.waitDOM(variant == "first-run-tour" ? "!!\(tour)" : "!\(tour)")
                        case "quota-consent":
                            try await page.waitDOM("document.querySelectorAll('.te-top .te-reading').length === 3 && "
                                + "document.querySelectorAll('.te-consent-link').length === 2 && "
                                + "document.querySelectorAll('.te-consent-link small').length === 1 && "
                                + "!!document.querySelector('.te-top [data-role=quota-value]')")
                        default:
                            XCTFail("Unknown consent capture: \(variant)")
                        }
                        return [try await page.image(variant)]
                    }
                } catch {
                    XCTFail("\(variant)-\(suffix).png: \(error)")
                }
            }
            return images
        }
    }
}
