// SPDX-License-Identifier: MIT
import AppKit
import XCTest
@testable import ModelPlanInstruments

@MainActor final class D516SubscriptionMarkTokenTests:XCTestCase {
    // crit and critText only differ in the dark appearance (#ef4444 vs #ff5f5f), so resolve under darkAqua.
    func testCriticalRowTitleUsesCritTextAndLitSegmentsUseCritMark() throws {
        let dark=try XCTUnwrap(NSAppearance(named:.darkAqua))
        dark.performAsCurrentDrawingAppearance {
            let now=Date(timeIntervalSince1970:1_700_000_000)
            let cell=QuotaCell(InstrumentQuota(id:"q",period:.fiveHours,remaining:5,resetsAt:nil,durationMinutes:300),now:now)
            XCTAssertEqual(cell.level,.critical)
            let help=HelpCatalog(.english).explanation(.subscription)
            let row=SubscriptionNowRow(id:"r",title:"Synthetic",value:"5% left",help:help,level:.critical,quota:SubscriptionQuotaGauge(cell))
            let recipe=NeutralSubscriptionRecipe.make(rows:[row],identity:"s",language:.english,in:CGRect(x:0,y:0,width:240,height:300))
            guard let first=recipe.rows.first else {return XCTFail("no row")}
            let commands=first.commands
            let titleInk=commands.compactMap{c->EngineInk? in if case .text(let t)=c,t.id=="r.title" {return t.ink};return nil}.first
            XCTAssertEqual(titleInk,EngineInk(UIToken.critText))
            let lit=commands.compactMap{c->EngineInk? in if case .fill(_,_,let ink,_)=c {return ink};return nil}
            XCTAssertFalse(lit.isEmpty,"critical row must light at least one segment")
            for ink in lit {XCTAssertEqual(ink,EngineInk(UIToken.crit))}
            XCTAssertNotEqual(EngineInk(UIToken.crit),EngineInk(UIToken.critText))
        }
    }
}
