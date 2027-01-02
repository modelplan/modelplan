// SPDX-License-Identifier: MIT
import Foundation
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanSettings
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanWire
@testable import ModelPlanAppIntegration

/// Test-only synthetic rows client, shared with D166ResetCreditTests (internal to the test target).
actor S4RowsClient: EngineClient {
    nonisolated func isCurrent(_ context:EngineDeliveryContext) -> Bool { true }
    let store:EngineStore, rows:WireRowsSnapshot
    private var context=EngineDeliveryContext(sessionID:"s4-fixture",floor:.init(storeEpoch:"s4-fixture",generation:1),revision:1)
    var revision:UInt64=1
    init(store:EngineStore,rows:WireRowsSnapshot) { self.store=store;self.rows=rows }
    func start() async throws -> EngineDeliveryContext {
        await store.consume(.connection(.ready(context)))
        await store.consume(.context(context))
        await store.consume(.rowsChanged(.init(envelope:try .init(sessionId:context.sessionID,storeEpoch:context.floor.storeEpoch,consentGeneration:context.floor.generation,data:rows),delivery:context),invalidRowCount:rows.projection.invalidRowCount))
        return context
    }
    func restart(advanceConsent: Bool) async throws {
        let retiring = context
        revision += 1
        await store.consume(.clearPrivateViews(.init(revision: revision, reason: .connectionLost,
            previous: retiring, nextFloor: retiring.floor)))
        try await S4QuotaJourney.require(store.snapshot.rows == nil, "connection loss must clear the rows")
        let handshake = EngineDeliveryContext(sessionID: "s4-restarted", floor: retiring.floor, revision: revision)
        let floor = EngineConsentFloor(storeEpoch: retiring.floor.storeEpoch,
            generation: retiring.floor.generation + (advanceConsent ? 1 : 0))
        revision += 1
        await store.consume(.clearPrivateViews(.init(revision: revision, reason: .generationAdvanced,
            previous: handshake, nextFloor: floor)))
        context = EngineDeliveryContext(sessionID: handshake.sessionID, floor: floor, revision: revision)
    }
    func replaceRows(_ rows:WireRowsSnapshot) async throws {
        revision += 1
        let next=EngineDeliveryContext(sessionID:context.sessionID,floor:context.floor,revision:revision)
        await store.consume(.connection(.ready(next)))
        await store.consume(.context(next))
        await store.consume(.rowsChanged(.init(envelope:try .init(sessionId:next.sessionID,storeEpoch:next.floor.storeEpoch,consentGeneration:next.floor.generation,data:rows),delivery:next),invalidRowCount:rows.projection.invalidRowCount))
    }
    func stop() async {}
    func retry() async throws -> EngineDeliveryContext { try await start() }
    func subscribeRows(timeout:Duration?) async throws -> EngineRequestCompletion { .init(requestID:.string("s4-rows")) }
    func refresh(_ request:WireRefreshRequestParams,timeout:Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func consent(timeout:Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func grant(_ request:WireConsentGrantParams,userAction:EngineUserAction?,timeout:Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func history(_ request:WireHistoryQueryParams,timeout:Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func cockpit(timeout:Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func publication(timeout:Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func pluginInstall(_ request:WirePluginInstallParams,timeout:Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func diagnostics(timeout:Duration?) async throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}

/// Runs through the real normal entry; only the external engine is synthetic.
/// It opens no windows, starts no engine child, and posts no input.
@MainActor enum S4QuotaJourney {
    static var onFailure:((String)->Void)?
    struct Failure:Error,CustomStringConvertible {
        let description:String
        @MainActor init(description:String) { self.description=description;onFailure?(description) }
    }
    static func require(_ condition:Bool,_ message:String) throws { if !condition { throw Failure(description:message) } }
    static func removeScratch(_ url:URL) {
        removeScratch(url,remove:{ try FileManager.default.removeItem(at:$0) })
    }
    static func removeScratch(_ url:URL,remove:(URL)throws->Void) {
        guard FileManager.default.fileExists(atPath:url.path) else { return }
        do { try remove(url) }
        catch { print("S4 scratch cleanup failed: \(error)") }
    }
    static func strictScopeAndEvents(capture:URL) async throws {
        var root=try JSONSerialization.jsonObject(with:Data(contentsOf:capture)) as! [String:Any]
        var projection=root["projection"] as! [String:Any],row=(projection["rows"] as! [[String:Any]])[0]
        var account=(row["accounts"] as! [[String:Any]])[0],window=(account["windows"] as! [[String:Any]])[0]
        row["state"]="fresh";row["consent"]="allowed";row["surfaces"]=["dock","menu"];row["expiresAt"]="2099-01-01T00:00:00Z"
        account["subscriptionRef"]="0123456789abcdef";account["valueState"]="current";account["freshUntil"]="2099-01-01T00:00:00Z"
        window["id"]="scope-check";window["role"]="session";window["limitKey"]="five_hour";window["poolKey"]="main"
        window["current"]=true;window["remainingPercent"]=41;window["validUntil"]="2099-01-01T00:00:00Z"
        window.removeValue(forKey:"modelScope");projection.removeValue(forKey:"resetEvents")
        func decode() throws -> WireDecoded<WireRowsSnapshot> {
            account["windows"]=[window];row["accounts"]=[account];projection["rows"]=[row];root["projection"]=projection
            return try WireDecoder.decodeWithDiagnostics(WireRowsSnapshot.self,from:JSONSerialization.data(withJSONObject:root))
        }
        func rejected(_ description:String) throws {
            var accepted=false
            do { _ = try decode();accepted=true } catch { }
            try require(!accepted,description)
        }
        let initial=try decode().value,directory=FileManager.default.temporaryDirectory.appendingPathComponent("s4-strict-wire-"+UUID().uuidString)
        defer { removeScratch(directory) }
        let store=try SettingsStore(url:directory.appendingPathComponent("settings.json"))
        let entry=EngineRowsEntry.make(configuration:.init(executableURL:URL(fileURLWithPath:"/synthetic/never-launched"),applicationVersion:"s4",allowedEnvironment:[:],offline:true,readOnly:true),settingsStore:store,createsNativePanels:false,makeClient:{_,engine in S4RowsClient(store:engine,rows:initial)},activateSettings:{})
        await entry.prepare();await entry.composition.start()
        defer { entry.composition.dock.close() }
        guard let client=entry.composition.client as? S4RowsClient else { throw Failure(description:"synthetic rows client missing") }
        func input() throws -> DockInstrumentInput {
            guard let input=entry.composition.presentedContent.snapshot.inputs.first else { throw Failure(description:"normal entry lost the valid member") }
            return input
        }
        try require(try input().windows.first?.isGeneral == true,"an omitted scope must remain general")
        try require(entry.composition.rowEvents == .absentFromSchema,"omitted events must remain absent")
        window["modelScope"]=["models":["opus"]]
        try await client.replaceRows(decode().value)
        try require(try input().windows.first?.isGeneral == false,"a valid scoped window must not become general")
        window["modelScope"]=NSNull()
        let isolated=try decode()
        try require(isolated.invalidRowCount == 1 && isolated.value.projection.rows.first?.invalid == true,"null scope must isolate the semantic row")
        try await client.replaceRows(isolated.value)
        try require(entry.composition.presentedContent.snapshot.inputs.isEmpty,"an isolated scope must not produce general capacity")
        for bad:Any in ["malformed",["models":[42]]] {
            window["modelScope"]=bad
            try rejected("structurally malformed scope must reject the frame")
        }
        window.removeValue(forKey:"modelScope")
        let fixture=capture.deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("proposals/fixtures/app-journey-plan-scoped.json")
        let document=try JSONSerialization.jsonObject(with:Data(contentsOf:fixture)) as! [String:Any]
        let data=(document["result"] as! [String:Any])["data"] as! [String:Any]
        var event=((data["projection"] as! [String:Any])["resetEvents"] as! [[String:Any]])[0]
        let clock=Date(),formatter=ISO8601DateFormatter()
        event["rowId"]=row["id"];event.removeValue(forKey:"planIds")
        event["publishedAt"]=formatter.string(from:clock.addingTimeInterval(-60));event["expiresAt"]=formatter.string(from:clock.addingTimeInterval(3600))
        event["schedule"]=["precision":"window","from":formatter.string(from:clock),"through":formatter.string(from:clock.addingTimeInterval(3600))]
        projection["resetEvents"]=[event]
        try await client.replaceRows(decode().value)
        guard case .available(let admitted)=entry.composition.rowEvents else { throw Failure(description:"valid event treated as absent") }
        try require(admitted.count == 1 && entry.composition.resetSignals.contains(where:{$0.reset?.id == admitted[0].id}),"valid event must reach the normal projection")
        for bad:Any in [NSNull(),"malformed",[["version":1]],[["version":"malformed"]]] {
            projection["resetEvents"]=bad
            try rejected("null or malformed events must reject the frame")
            guard case .available(let retained)=entry.composition.rowEvents else { throw Failure(description:"rejected events were treated as absent") }
            try require(retained.count == 1,"rejected event frames must not replace admitted events")
        }
        projection["resetEvents"]=[];try await client.replaceRows(decode().value)
        try require(entry.composition.rowEvents == .available([]),"valid empty events must not be absent")
        projection.removeValue(forKey:"resetEvents");try await client.replaceRows(decode().value)
        try require(entry.composition.rowEvents == .absentFromSchema,"omitted events must remain absent on refresh")
        await entry.composition.stop()
    }
    static func unstablePersistence(capture:URL) async throws {
        var root=try JSONSerialization.jsonObject(with:Data(contentsOf:capture)) as! [String:Any]
        var projection=root["projection"] as! [String:Any], row=(projection["rows"] as! [[String:Any]])[0]
        let original=(row["accounts"] as! [[String:Any]])[0]
        var accounts=(0..<2).map { index -> [String:Any] in
            var account=original
            account["subscriptionRef"]=NSNull();account["route"]="saved_login_api"
            account["accountLocator"]=String(repeating:String(index+1),count:16)
            account["credits"]=["balance":index == 0 ? 11:22,"unit":"credits"]
            return account
        }
        row["accounts"]=accounts;row["surfaces"]=["dock","menu","settings"]
        row["state"]="fresh";row["expiresAt"]="2099-01-01T00:00:00Z"
        projection["rows"]=[row];root["projection"]=projection
        func snapshot() throws -> WireRowsSnapshot { try WireDecoder.decode(WireRowsSnapshot.self,from:JSONSerialization.data(withJSONObject:root)) }
        let initial=try snapshot(), directory=FileManager.default.temporaryDirectory.appendingPathComponent("s4-unstable-"+UUID().uuidString)
        defer { removeScratch(directory) }
        let url=directory.appendingPathComponent("settings.json"),store=try SettingsStore(url:url)
        let configuration=EngineClientConfiguration(executableURL:URL(fileURLWithPath:"/synthetic/never-launched"),applicationVersion:"s4",allowedEnvironment:[:],offline:true,readOnly:true)
        func makeEntry(_ store:SettingsStore,_ rows:WireRowsSnapshot) -> EngineDockMenuApplication {
            EngineRowsEntry.make(configuration:configuration,settingsStore:store,createsNativePanels:false,makeClient:{_,engine in S4RowsClient(store:engine,rows:rows)},activateSettings:{})
        }
        let entry=makeEntry(store,initial);await entry.prepare();await entry.composition.start()
        defer { entry.composition.dock.close() }
        let editor=entry.settingsHost.application.editor, members=editor.context.subscriptions
        try require(members.count == 2 && members.allSatisfy(\.isUnstable),"normal Settings must flag both order-derived members")
        try require(members.allSatisfy { $0.persistenceDisabledReason?.english == "Unverified account — changes can't be saved yet" && $0.persistenceDisabledReason?.chinese == "账号还没验证，设置暂时保存不了" },"Settings must expose the localized reason")
        let ids=members.map(\.id), before=await store.snapshot()
        var draft=AliasDraft(subscriptionID:ids[0],committed:"");draft.input("wrong account",composing:false)
        for edit in [SettingsB21Edit.visible(ids[0],false),.alias(draft),.moveSubscription(ids[0],to:1,expectedOrder:ids)] {
            do { _ = try await editor.commit(edit); throw Failure(description:"an unstable member edit was persisted") }
            catch is SettingsEditorError { }
        }
        do { _ = try await editor.commit(SettingsB20Edit.percentagePin(ids[0],.week)); throw Failure(description:"an unstable scope was persisted") }
        catch is SettingsEditorError { }
        let rejected=await store.snapshot()
        try require(rejected.revision == before.revision,"rejected edits must not write")
        accounts.swapAt(0,1);row["accounts"]=accounts;projection["rows"]=[row];root["projection"]=projection
        let refreshed=try snapshot();try await (entry.composition.client as! S4RowsClient).replaceRows(refreshed)
        let persisted=await store.snapshot().preferences
        try require(ids.allSatisfy { persisted.subscriptionSettings[$0] == nil && !persisted.subscriptions.hiddenIDs.contains($0) && !persisted.subscriptions.order.contains($0) },"unstable keys must not be saved")
        try require(entry.composition.presentedContent.snapshot.inputs.count == 2,"refresh must keep both members visible")
        await entry.composition.stop()
        let restart=makeEntry(try SettingsStore(url:url),refreshed);await restart.prepare();await restart.composition.start()
        defer { restart.composition.dock.close() }
        let after=await restart.foundationStore.snapshot().preferences
        try require(ids.allSatisfy { after.subscriptionSettings[$0] == nil && !after.subscriptions.hiddenIDs.contains($0) && !after.subscriptions.order.contains($0) },"restart must not transfer any unstable choice")
        try require(restart.composition.presentedContent.snapshot.inputs.count == 2,"restart must retain both members")
        await restart.composition.stop()
    }
    static func sourceStates(capture:URL) async throws {
        var root=try JSONSerialization.jsonObject(with:Data(contentsOf:capture)) as! [String:Any]
        var projection=root["projection"] as! [String:Any],row=(projection["rows"] as! [[String:Any]])[0]
        var account=(row["accounts"] as! [[String:Any]])[0]
        row["state"]="fresh";row["consent"]="allowed";row["surfaces"]=["dock","menu","settings"];row["expiresAt"]="2099-01-01T00:00:00Z"
        account["subscriptionRef"]="0123456789abcdef";account["valueState"]="current";account["freshUntil"]="2099-01-01T00:00:00Z"
        row["accounts"]=[account];projection["rows"]=[row];root["projection"]=projection
        func snapshot() throws -> WireRowsSnapshot { try WireDecoder.decode(WireRowsSnapshot.self,from:JSONSerialization.data(withJSONObject:root)) }
        let directory=FileManager.default.temporaryDirectory.appendingPathComponent("s4-sources-"+UUID().uuidString)
        defer { removeScratch(directory) }
        let store:SettingsStore
        do { store=try SettingsStore(url:directory.appendingPathComponent("settings.json")) } catch { throw Failure(description:"settings initialization: \(error)") }
        do { try await store.update { $0.language = .english } } catch { throw Failure(description:"settings fixture: \(error)") }
        let initial:WireRowsSnapshot
        do { initial=try snapshot() } catch { throw Failure(description:"source fixture decode: \(error)") }
        let entry=EngineRowsEntry.make(configuration:.init(executableURL:URL(fileURLWithPath:"/synthetic/never-launched"),applicationVersion:"s4",allowedEnvironment:[:],offline:true,readOnly:true),settingsStore:store,createsNativePanels:false,makeClient:{_,store in S4RowsClient(store:store,rows:initial)},activateSettings:{})
        await entry.prepare();await entry.composition.start()
        defer { entry.composition.dock.close() }
        func source() -> SubscriptionSourceState? { entry.currentSettingsContext.subscriptions.first(where:{$0.id == "0123456789abcdef"})?.source }
        if source() != .fresh {
            let observed=source();await entry.composition.stop()
            throw Failure(description:"the normal Settings catalogue must report a fresh admitted member (observed: \(String(describing:observed)))")
        }
        guard let client=entry.composition.client as? S4RowsClient else { throw Failure(description:"synthetic rows client missing") }
        for (state,consent,value,expected) in [("stale","allowed","retained",SubscriptionSourceState.stale)] {
            row["state"]=state;row["consent"]=consent;account["valueState"]=value;row["accounts"]=[account]
            projection["rows"]=[row];root["projection"]=projection
            do { try await client.replaceRows(snapshot()) } catch { throw Failure(description:"refresh \(state): \(error)") }
            try require(source() == expected,"the normal Settings catalogue must reflect \(state)/\(consent)/\(value)")
        }
        await entry.composition.stop()
    }
    static func announcedMenuIndicator(capture: URL,
        inspect: ((EngineDockMenuApplication) async throws -> Void)? = nil) async throws -> Bool {
        let fixture=capture.deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("proposals/fixtures/app-journey-plan-scoped.json")
        let document=try JSONSerialization.jsonObject(with:Data(contentsOf:fixture)) as! [String:Any]
        let result=document["result"] as! [String:Any]
        var data=result["data"] as! [String:Any], projection=data["projection"] as! [String:Any]
        var events=projection["resetEvents"] as! [[String:Any]]
        let now=Date(),formatter=ISO8601DateFormatter()
        events[0]["publishedAt"]=formatter.string(from:now.addingTimeInterval(-60))
        events[0]["expiresAt"]=formatter.string(from:now.addingTimeInterval(3600))
        events[0]["schedule"]=["precision":"window","from":formatter.string(from:now),"through":formatter.string(from:now.addingTimeInterval(3600))]
        projection["resetEvents"]=events;restoreDockSurface(&projection);data["projection"]=projection
        let rows=try WireDecoder.decode(WireRowsSnapshot.self,from:JSONSerialization.data(withJSONObject:data))
        let directory=FileManager.default.temporaryDirectory.appendingPathComponent("s4-menu-notice-"+UUID().uuidString)
        defer { removeScratch(directory) }
        let store=try SettingsStore(url:directory.appendingPathComponent("settings.json"))
        let entry=EngineRowsEntry.make(configuration:.init(executableURL:URL(fileURLWithPath:"/synthetic/never-launched"),applicationVersion:"s4",allowedEnvironment:[:],offline:true,readOnly:true),settingsStore:store,createsNativePanels:false,makeClient:{_,store in S4RowsClient(store:store,rows:rows)},activateSettings:{})
        await entry.prepare();await entry.composition.start()
        defer { entry.composition.dock.close() }
        guard case .available(let admitted)=entry.composition.rowEvents,
              admitted.count == 1, admitted[0].status == "announced",
              entry.composition.resetSignals.contains(where:{$0.reset?.id == admitted[0].id}),
              entry.composition.dock.menuNotice != nil else {
            await entry.composition.stop()
            throw Failure(description:"announced event must reach the normal host before the menu indicator is tested")
        }
        let displayed = entry.noticeIndicator.notice == entry.composition.dock.menuNotice
        entry.composition.dock.setPresentationAllowed(true)
        try require(!entry.cockpitEntryEnabled, "the interim beta must keep cockpit disabled")
        try await inspect?(entry)
        // Master spec §5.1 (D474): revealing the widget is not a look, so the menu-bar dot stays; the first look clears it.
        let before=entry.noticeIndicator.notice
        entry.composition.dock.acknowledgeDockReveal()
        try require(entry.noticeIndicator.notice == before, "revealing the widget must not clear the menu-bar indicator")
        let keys=entry.composition.resetSignals.compactMap { $0.reset?.newsKey }
        entry.composition.dock.newsClock?.look(keys,at:entry.composition.currentDate())
        entry.composition.dock.newsLooksChanged()
        try require(entry.noticeIndicator.notice == nil, "the first look must clear the menu-bar indicator without cockpit")
        await entry.composition.stop()
        return displayed
    }
    /// F3 through the normal entry: forecasts on the rows stream reach the attached notifier and are delivered once.
    static func forecastNotice(capture:URL) async throws {
        var data=try JSONSerialization.jsonObject(with:Data(contentsOf:capture)) as! [String:Any]
        var projection=data["projection"] as! [String:Any]
        var list=projection["rows"] as! [[String:Any]]
        var accounts=list[0]["accounts"] as! [[String:Any]]
        var windows=accounts[0]["windows"] as! [[String:Any]]
        let clock=Date(),formatter=ISO8601DateFormatter()
        let stamp={ (seconds:TimeInterval) in formatter.string(from:clock.addingTimeInterval(seconds)) }
        windows[0]["current"]=true;windows[0]["resetsAt"]=stamp(18000);windows[0]["validUntil"]=stamp(3600)
        accounts[0]["windows"]=windows;accounts[0]["valueState"]="current";list[0]["accounts"]=accounts;projection["rows"]=list
        projection["forecasts"]=[["source":list[0]["id"]!,"subscriptionRef":accounts[0]["subscriptionRef"]!,"windowId":windows[0]["id"]!,
                                  "runsOutAt":stamp(1200),"pace":"tight","basis":"recent-rate","observedAt":stamp(-60)]]
        data["projection"]=projection
        let rows=try WireDecoder.decode(WireRowsSnapshot.self,from:JSONSerialization.data(withJSONObject:data))
        let directory=FileManager.default.temporaryDirectory.appendingPathComponent("s4-forecast-"+UUID().uuidString)
        defer { removeScratch(directory) }
        let store=try SettingsStore(url:directory.appendingPathComponent("settings.json"))
        try await store.update { $0.language = .english; $0.notifications.optedIn = true }
        let entry=EngineRowsEntry.make(configuration:.init(executableURL:URL(fileURLWithPath:"/synthetic/never-launched"),applicationVersion:"s4",allowedEnvironment:[:],offline:true,readOnly:true),settingsStore:store,createsNativePanels:false,cockpitEntryEnabled:true,makeClient:{_,store in S4RowsClient(store:store,rows:rows)},activateSettings:{})
        entry.composition.currentDate = { clock }
        var deliveries:[String]=[]
        entry.composition.setForecastNotificationDelivery { deliveries.append($0) }
        await entry.prepare();await entry.composition.start()
        defer { entry.composition.dock.close() }
        // ALR-52 (WP-11, supersedes SET-9-18): a forecast is shown on the ALERT lamp, never sent as a notification.
        try await Task.sleep(for:.milliseconds(200))
        try require(deliveries.isEmpty,"normal entry must not send a forecast notification (ALR-52)")
        guard let synthetic=entry.composition.client as? S4RowsClient else { throw Failure(description:"synthetic rows client missing") }
        try await synthetic.replaceRows(rows);try await Task.sleep(for:.milliseconds(50))
        try require(deliveries.isEmpty,"a repeated forecast must not produce a notification either")
    }
    /// G3-38 removed the Dock surface from a row with no value, and the shared fixture's Codex row has none. These
    /// journeys test how a reset event reaches the Dock and the menu, so they give that row its Dock surface back.
    static func restoreDockSurface(_ projection:inout [String:Any]) {
        var rows=projection["rows"] as! [[String:Any]]
        rows[0]["surfaces"]=["dock","menu","settings"]
        projection["rows"]=rows
    }
    static func resetEvents(capture:URL) async throws {
        let fixture=capture.deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("proposals/fixtures/app-journey-plan-scoped.json")
        let document=try JSONSerialization.jsonObject(with:Data(contentsOf:fixture)) as! [String:Any]
        let result=document["result"] as! [String:Any]
        var data=result["data"] as! [String:Any]
        var projection=data["projection"] as! [String:Any]
        var events=projection["resetEvents"] as! [[String:Any]]
        var clock=Date(),formatter=ISO8601DateFormatter()
        events[0]["publishedAt"]=formatter.string(from:clock.addingTimeInterval(-60))
        events[0]["expiresAt"]=formatter.string(from:clock.addingTimeInterval(3600))
        events[0]["schedule"]=["precision":"window","from":formatter.string(from:clock),"through":formatter.string(from:clock.addingTimeInterval(3600))]
        // D166: only a confirmation notifies (the forecast-silence case is SET-9.18's officialResetDelivery).
        events[0]["status"]="confirmed";events[0]["confirms"]=events[0]["id"];events[0].removeValue(forKey:"schedule")
        projection["resetEvents"]=events;restoreDockSurface(&projection);data["projection"]=projection
        let rows=try WireDecoder.decode(WireRowsSnapshot.self,from:JSONSerialization.data(withJSONObject:data))
        let directory=FileManager.default.temporaryDirectory.appendingPathComponent("s4-events-"+UUID().uuidString)
        defer { removeScratch(directory) }
        let store=try SettingsStore(url:directory.appendingPathComponent("settings.json"))
        try await store.update { $0.language = .english; $0.notifications.optedIn = true; $0.notifications.kinds = [.official] }
        let ledger = directory.appendingPathComponent("isolated-reset-notifications.json")
        func makeEntry(_ snapshot: WireRowsSnapshot) -> EngineDockMenuApplication {
            let application = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/never-launched"),
                applicationVersion: "s4", allowedEnvironment: [:], offline: true, readOnly: true),
                settingsStore: store, createsNativePanels: false, cockpitEntryEnabled: true,
                makeClient: { _, store in S4RowsClient(store: store, rows: snapshot) },
                isolatedResetNotificationLedger: ledger, activateSettings: {})
            application.composition.currentDate = { clock }
            return application
        }
        let entry = makeEntry(rows)
        var deliveries: [String] = []
        var titles: [String] = []
        entry.composition.setResetNotificationDelivery { id, title in
            deliveries.append(id)
            titles.append(title)
        }
        try teAnswerCards(entry.composition)
        await entry.prepare();await entry.composition.start()
        defer { entry.composition.dock.close() }
        guard case .available(let decoded)=entry.composition.rowEvents else { throw Failure(description:"normal entry must admit the explicit reset event fixture") }
        try require(decoded.count == 1 && decoded[0].rowID == "codex" && decoded[0].status == "confirmed", "normal entry must preserve the fixture event and its row")
        for _ in 0..<100 where deliveries.isEmpty { try await Task.sleep(for:.milliseconds(10)) }
        try require(deliveries == [decoded[0].id],"normal entry must deliver one notification for the event episode")
        try require(titles == ["Codex limit reset confirmed"], "normal entry must use the confirmed reset notification title")
        try require(FileManager.default.fileExists(atPath: ledger.path), "normal entry must persist the event to the isolated ledger")
        guard let synthetic=entry.composition.client as? S4RowsClient else { throw Failure(description:"synthetic rows client missing") }
        try await synthetic.replaceRows(rows)
        try await Task.sleep(for:.milliseconds(50))
        try require(deliveries == [decoded[0].id],"a repeated event must not produce a second notification")
        let cacheURL=directory.appendingPathComponent("notification-cache.json")
        var replay:[String]=[]
        let firstNotifier=try EngineResetNotifier(composition:entry.composition,settings:store,cacheURL:cacheURL,deliverToSystem:false)
        firstNotifier.deliveryOverride={ id, _ in replay.append(id) };firstNotifier.start()
        for _ in 0..<100 where replay.isEmpty { try await Task.sleep(for:.milliseconds(10)) }
        try require(replay == [decoded[0].id],"fresh notification cache must admit one event")
        firstNotifier.stop()
        let secondNotifier=try EngineResetNotifier(composition:entry.composition,settings:store,cacheURL:cacheURL,deliverToSystem:false)
        secondNotifier.deliveryOverride={ id, _ in replay.append(id) };secondNotifier.start()
        try await Task.sleep(for:.milliseconds(50))
        try require(replay.count == 1,"restored Settings notification ledger must deduplicate across notifier restart")
        secondNotifier.stop()
        let legacyURL = directory.appendingPathComponent("legacy-reset-notifications.json")
        var legacyPreferences = (await store.snapshot()).preferences
        legacyPreferences.notifications.kinds = [.reset]
        var legacyPolicy = NotificationPolicy(authorization: .authorized)
        legacyPolicy.recordDelivered(.init(kind: .reset, subscriptionID: decoded[0].rowID,
            episodeID: decoded[0].id + ":announced", beganAt: decoded[0].publishedAt, expiresAt: decoded[0].expiresAt),
            preferences: legacyPreferences, now: clock)
        try JSONEncoder().encode(legacyPolicy.ledger).write(to: legacyURL)
        let legacyNotifier = try EngineResetNotifier(composition: entry.composition, settings: store,
            cacheURL: legacyURL, deliverToSystem: false)
        var legacyDeliveries = 0
        legacyNotifier.deliveryOverride = { _, _ in legacyDeliveries += 1 }
        legacyNotifier.start()
        try await Task.sleep(for: .milliseconds(50))
        legacyNotifier.stop()
        try require(legacyDeliveries == 0, "the old status-suffixed ledger must still suppress a duplicate")
        let corruptURL=directory.appendingPathComponent("corrupt-reset-notifications.json")
        let corrupt=Data("{broken".utf8);try corrupt.write(to:corruptURL)
        var recoveredDeliveries:[String]=[]
        let recovered=try EngineResetNotifier.recovering(composition:entry.composition,settings:store,cacheURL:corruptURL,deliverToSystem:false)
        recovered.deliveryOverride={ id, _ in recoveredDeliveries.append(id) };recovered.start()
        for _ in 0..<100 where recoveredDeliveries.isEmpty { try await Task.sleep(for:.milliseconds(10)) }
        try require(recoveredDeliveries == [decoded[0].id],"a quarantined corrupt ledger must not disable reset delivery")
        let quarantined=try FileManager.default.contentsOfDirectory(at:directory,includingPropertiesForKeys:nil)
            .filter { $0.lastPathComponent.hasPrefix("corrupt-reset-notifications.json.corrupt-") }
        try require(quarantined.count == 1 && (try Data(contentsOf:quarantined[0])) == corrupt,"recovery must retain the exact corrupt bytes in one quarantine file")
        try await synthetic.replaceRows(rows);try await Task.sleep(for:.milliseconds(50))
        try require(recoveredDeliveries.count == 1,"recovered ledger must deduplicate repeated events")
        recovered.stop()
        entry.composition.dock.setPresentationAllowed(true)
        try require(entry.noticeIndicator.notice != nil, "normal entry must show the projected menu notice")
        entry.composition.dock.showConsole = {}
        entry.composition.dock.perform(NSSelectorFromString("openConsole"))
        // Master spec C6 / §5.1 (D474): opening the cockpit is no look; the page's look (recorded in the clock) clears it.
        try require(entry.noticeIndicator.notice != nil, "opening the cockpit alone must not clear the menu indicator")
        entry.composition.dock.newsClock?.look(entry.composition.resetSignals.compactMap { $0.reset?.newsKey }, at: entry.composition.currentDate())
        entry.composition.dock.newsLooksChanged()
        try require(entry.noticeIndicator.notice == nil, "the first look must clear the menu indicator")
        let signals=entry.composition.presentedContent.signals
        guard let matching=signals.first(where:{$0.id == "0123456789abcdef"}),let unmatched=signals.first(where:{$0.id == "fedcba9876543210"}) else { throw Failure(description:"event members missing") }
        try require(matching.reset?.id == decoded[0].id && unmatched.reset == nil,"only the matching member must expose the event signal")
        let card=try entry.composition.dock.cardContent(for:"0123456789abcdef")
        try require(card?.rows.contains(where:{$0.id == "reset-event:"+decoded[0].id+":confirmed"}) == true,"matching card must expose the public reset event")
        var attention=DockAttentionState()
        let stations=[matching.id:"station"]
        let initial=try attention.project(signals,stationBySubscription:stations,at:clock)
        try require(initial.menuNotice != nil && initial.dots.count == 1,"a confirmed signal must project menu and sliver notices")
        guard let firstNotice=initial.menuNotice else { throw Failure(description:"menu notice missing") }
        try require(attention.firstAppearance(of:firstNotice.key,on:.dock) && !attention.firstAppearance(of:firstNotice.key,on:.dock),"notice pulse must occur on first appearance only")
        try attention.acknowledge(.cockpitOpening,signals:signals,at:clock)
        let cockpitOpened=try attention.project(signals,stationBySubscription:stations,at:clock)
        try require(cockpitOpened.menuNotice == nil && cockpitOpened.dots.count == 1,"opening cockpit must acknowledge only the menu notice")
        try attention.acknowledge(.dockRevealed,signals:signals,at:clock)
        let acknowledged=try attention.project(signals,stationBySubscription:stations,at:clock)
        try require(acknowledged.menuNotice == nil && acknowledged.dots.isEmpty,"revealing Dock must acknowledge the strip dots")
        try require(DockNoticeProjection.selected(for:matching,at:clock) != nil,"acknowledgement must not erase the Dock-face notice")
        // Simulate a slow host before delivering the confirmation. Its expiry
        // is based on the controlled delivery time, not journey wall time.
        clock=clock.addingTimeInterval(31)
        let confirmationClock=clock
        events[0]["status"]="confirmed";events[0]["confirms"]=decoded[0].id
        events[0]["publishedAt"]=formatter.string(from:confirmationClock.addingTimeInterval(-1))
        let expiryString=formatter.string(from:clock.addingTimeInterval(30))
        guard let confirmationExpiry=formatter.date(from:expiryString) else { throw Failure(description:"confirmation expiry fixture invalid") }
        events[0]["expiresAt"]=expiryString
        var superseded=events[0];superseded["status"]="announced";superseded.removeValue(forKey:"confirms")
        superseded["publishedAt"]=formatter.string(from:clock.addingTimeInterval(-10))
        projection["resetEvents"]=[superseded,events[0]];data["projection"]=projection
        let confirmed=try WireDecoder.decode(WireRowsSnapshot.self,from:JSONSerialization.data(withJSONObject:data))
        try await synthetic.replaceRows(confirmed)
        guard let confirmedSignal=entry.composition.resetSignals.first(where:{$0.id == matching.id}),let notice=DockNoticeProjection.selected(for:confirmedSignal,at:confirmationClock) else { throw Failure(description:"linked confirmation was not projected") }
        try require(notice.key.kind == .resetConfirmed && notice.shape == .solid,"linked confirmation must project the solid confirmed notice")
        try await Task.sleep(for: .milliseconds(50))
        try require(deliveries.count == 1,"confirmation must not notify again for the same official reset event")
        let relaunched = makeEntry(confirmed)
        defer { relaunched.composition.dock.close() }
        var relaunchedTitles: [String] = []
        relaunched.composition.setResetNotificationDelivery { _, title in relaunchedTitles.append(title) }
        await relaunched.prepare(); await relaunched.composition.start()
        try await Task.sleep(for: .milliseconds(50))
        try require(relaunchedTitles.isEmpty, "the same event must stay deduplicated after normal-entry relaunch")
        try await store.update { $0.language = .chinese }
        var separateEvent = events[0]
        separateEvent["id"] = "synthetic-separate-official-reset"; separateEvent["confirms"] = "synthetic-separate-official-reset"
        projection["resetEvents"] = [superseded, events[0], separateEvent]; data["projection"] = projection
        let withSeparateEvent = try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: data))
        guard let relaunchedClient = relaunched.composition.client as? S4RowsClient else { throw Failure(description: "relaunch lost fixture client") }
        try await relaunchedClient.replaceRows(withSeparateEvent)
        for _ in 0..<100 where relaunchedTitles.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
        try require(relaunchedTitles == ["Codex 额度重置已确认"], "a different event must still notify in the current language")
        await relaunched.composition.stop()
        projection["resetEvents"] = [superseded, events[0]]; data["projection"] = projection
        try require(DockNoticeProjection.selected(for:confirmedSignal,at:clock.addingTimeInterval(31)) == nil,"wire expiry must cap the confirmed notice before the 24-hour default")
        let beforeExpiry=clock
        clock=confirmationExpiry.addingTimeInterval(-1)
        try require(entry.composition.resetSignals.first(where:{$0.id == matching.id})?.reset?.status == .confirmed,"normal entry must retain the confirmation before its wire expiry")
        clock=confirmationExpiry
        try require(entry.composition.resetSignals.first(where:{$0.id == matching.id})?.reset == nil,"normal entry must retire the confirmation at its wire expiry")
        clock=beforeExpiry
        let captured=try JSONSerialization.jsonObject(with:Data(contentsOf:capture)) as! [String:Any]
        let originalProjection=captured["projection"] as! [String:Any]
        let originalRow=(originalProjection["rows"] as! [[String:Any]])[0]
        let originalAccount=(originalRow["accounts"] as! [[String:Any]])[0]
        // #3494: only the engine says whether the reset has reached an account. A weekly period that started at the
        // confirmation, without an arrival from the engine, leaves the notice where it was.
        let template=(originalAccount["windows"] as! [[String:Any]])[0]
        var week=template;week.removeValue(forKey:"modelScope");week["id"]="week";week["role"]="weekly";week["current"]=true
        week["durationSeconds"]=604800;week["observedAt"]=formatter.string(from:confirmationClock)
        week["resetsAt"]=formatter.string(from:confirmationClock.addingTimeInterval(604800))
        var eventRows=projection["rows"] as! [[String:Any]], eventAccounts=eventRows[0]["accounts"] as! [[String:Any]]
        eventAccounts[0]["valueState"]="current";eventAccounts[0]["windows"]=[week]
        eventRows[0]["accounts"]=eventAccounts;projection["rows"]=eventRows;data["projection"]=projection
        try await synthetic.replaceRows(WireDecoder.decode(WireRowsSnapshot.self,from:JSONSerialization.data(withJSONObject:data)))
        try await Task.sleep(for:.milliseconds(50))
        guard let unanswered=entry.composition.resetSignals.first(where:{$0.id == matching.id}) else { throw Failure(description:"member missing before the arrival") }
        try require(unanswered.reset?.status == .confirmed && DockNoticeProjection.selected(for:unanswered,at:confirmationClock) != nil,"a new period alone must not clear the confirmed notice")
        // The engine's answer for this account: the dot and the menu notice clear, the card says since when.
        var arrivedEvent=events[0]
        arrivedEvent["arrivals"]=[["subscriptionRef":matching.id,"state":"arrived","arrivedAt":formatter.string(from:confirmationClock)]]
        projection["resetEvents"]=[superseded,arrivedEvent];data["projection"]=projection
        try await synthetic.replaceRows(WireDecoder.decode(WireRowsSnapshot.self,from:JSONSerialization.data(withJSONObject:data)))
        func arrivedMember() -> DockSubscriptionSignal? { entry.composition.resetSignals.first(where:{$0.id == matching.id}) }
        func cleared() -> Bool { arrivedMember()?.reset == nil && entry.noticeIndicator.notice == nil && entry.composition.menuPresentation.title.isEmpty }
        for _ in 0..<100 where !cleared() { try await Task.sleep(for:.milliseconds(10)) }
        guard let arrivedSignal=arrivedMember() else { throw Failure(description:"arrived member missing") }
        try require(arrivedSignal.reset == nil && DockNoticeProjection.selected(for:arrivedSignal,at:confirmationClock) == nil,"an arrived reset must clear the confirmed notice")
        try require(entry.noticeIndicator.notice == nil && entry.composition.menuPresentation.title.isEmpty,"an arrived reset must leave no menu-bar notice")
        let arrivedCard=try entry.composition.dock.cardContent(for:matching.id)
        let arrivedRow=arrivedCard?.rows.first(where:{$0.id.hasPrefix("reset-event:"+decoded[0].id)})
        try require(arrivedRow?.value.hasPrefix("Reset on this account since ") == true,"the card must say that the reset arrived on this account: \(arrivedRow?.value ?? "no row")")
        try require(deliveries.count == 1,"an arrival after the confirmation notice must not notify again")
        projection["resetEvents"]=[superseded,events[0]];data["projection"]=projection
        events[0].removeValue(forKey:"confirms");projection["resetEvents"]=events;data["projection"]=projection
        let unlinked=try WireDecoder.decode(WireRowsSnapshot.self,from:JSONSerialization.data(withJSONObject:data))
        try await synthetic.replaceRows(unlinked)
        try require(entry.composition.resetSignals.first(where:{$0.id == matching.id})?.reset == nil,"unlinked confirmations must be discarded")
        var linked=events[0];linked["confirms"]=decoded[0].id
        projection["resetEvents"]=[events[0],linked];data["projection"]=projection
        let mixed=try WireDecoder.decode(WireRowsSnapshot.self,from:JSONSerialization.data(withJSONObject:data))
        try await synthetic.replaceRows(mixed)
        guard case .available(let retained)=entry.composition.rowEvents else { throw Failure(description:"linked confirmation missing") }
        try require(retained.count == 1 && retained[0].status == "confirmed","an invalid confirmation must not shadow a later valid confirmation")
        events[0]["status"]="announced"
        projection["resetEvents"]=[];data["projection"]=projection
        let empty=try WireDecoder.decode(WireRowsSnapshot.self,from:JSONSerialization.data(withJSONObject:data))
        try await synthetic.replaceRows(empty)
        try require(entry.composition.rowEvents == .available([]),"empty event list must remain distinct from unsupported")
        events[0]["publishedAt"]=formatter.string(from:clock.addingTimeInterval(-7200))
        events[0]["expiresAt"]=formatter.string(from:clock.addingTimeInterval(-60))
        events[0]["schedule"]=["precision":"window","from":formatter.string(from:clock.addingTimeInterval(-3600)),"through":formatter.string(from:clock.addingTimeInterval(-60))]
        projection["resetEvents"]=events;data["projection"]=projection
        let expired=try WireDecoder.decode(WireRowsSnapshot.self,from:JSONSerialization.data(withJSONObject:data))
        try await synthetic.replaceRows(expired)
        try require(entry.composition.resetSignals.first(where:{$0.id == "0123456789abcdef"})?.reset == nil,"expired event must not appear on its member")
        try require(entry.composition.menuPresentation.title.isEmpty,"expired event must not leave a menu dot")
        projection.removeValue(forKey:"resetEvents");data["projection"]=projection
        let absent=try WireDecoder.decode(WireRowsSnapshot.self,from:JSONSerialization.data(withJSONObject:data))
        try await synthetic.replaceRows(absent)
        try require(entry.composition.rowEvents == .absentFromSchema,"omitted event list must remain unsupported")
        try require(entry.composition.menuPresentation.title.isEmpty,"missing events must clear the menu dot")

        // A different event arriving after the original announcement's deadline
        // must not evict the already-notified identity before a late confirmation.
        clock = clock.addingTimeInterval(7200)
        var intervening = superseded
        intervening["id"] = "synthetic-intervening-reset"
        intervening["publishedAt"] = formatter.string(from: clock.addingTimeInterval(-10))
        intervening["expiresAt"] = formatter.string(from: clock.addingTimeInterval(3600))
        // D166: only a confirmation notifies, so the intervening event is a confirmed one.
        intervening["status"] = "confirmed"; intervening["confirms"] = "synthetic-intervening-reset"
        intervening.removeValue(forKey: "schedule")
        projection["resetEvents"] = [intervening]; data["projection"] = projection
        try await synthetic.replaceRows(WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: data)))
        for _ in 0..<100 where deliveries.count < 2 { try await Task.sleep(for: .milliseconds(10)) }
        try require(deliveries == [decoded[0].id, "synthetic-intervening-reset"], "the intervening event must be recorded")
        var lateConfirmation = linked
        lateConfirmation["publishedAt"] = formatter.string(from: clock.addingTimeInterval(-1))
        lateConfirmation["expiresAt"] = formatter.string(from: clock.addingTimeInterval(3600))
        lateConfirmation.removeValue(forKey: "schedule")
        projection["resetEvents"] = [lateConfirmation]; data["projection"] = projection
        try await synthetic.replaceRows(WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: data)))
        try await Task.sleep(for: .milliseconds(50))
        try require(deliveries.count == 2, "a late confirmation must stay deduplicated after announcement expiry")
        await entry.composition.stop()
    }
    static func roles(capture:URL) async throws {
        var root=try JSONSerialization.jsonObject(with:Data(contentsOf:capture)) as! [String:Any]
        var projection=root["projection"] as! [String:Any]
        var row=(projection["rows"] as! [[String:Any]])[0]
        row["state"]="fresh";row["surfaces"]=["dock","menu"];row["expiresAt"]="2099-01-01T00:00:00Z"
        var account=(row["accounts"] as! [[String:Any]])[0]
        // This fixture rewrites the window IDs and tests the presentation fallback for engines without a verdict.
        row.removeValue(forKey:"quotaDisplay");account.removeValue(forKey:"quotaDisplay")
        account["valueState"]="current";account["freshUntil"]="2099-01-01T00:00:00Z"
        let original=(account["windows"] as! [[String:Any]])[0]
        func window(_ id:String,_ role:String,_ remaining:Double,_ duration:Int) -> [String:Any] {
            var w=original;w["id"]=id;w["role"]=role;w["remainingPercent"]=remaining;w["durationSeconds"]=duration
            w.removeValue(forKey:"modelScope")
            w["current"]=true;w["resetsAt"]="2099-01-01T00:00:00Z";w["validUntil"]="2099-01-01T00:00:00Z"
            w["limitKey"]=role == "other" ? "other":"main";w["poolKey"]=role == "other" ? "other":"main"
            return w
        }
        // Array order, duration and low extra all disagree with the semantic role.
        var scopedWeekly=window("model","weekly",2,604800);scopedWeekly["modelScope"]=["models":["opus"]]
        var special=window("review","weekly",1,604800);special["limitKey"]="code_review";special["poolKey"]="code_review"
        var unknown=window("unknown","session",3,18000);unknown["limitKey"]="other";unknown["poolKey"]="other"
        account["windows"]=[scopedWeekly,special,unknown,window("weekly","weekly",24,604800),window("extra","other",1,60),window("five","session",63,18000),window("month","monthly",12,2592000)]
        row["accounts"]=[account];projection["rows"]=[row];root["projection"]=projection
        let rows=try WireDecoder.decode(WireRowsSnapshot.self,from:JSONSerialization.data(withJSONObject:root))
        let directory=FileManager.default.temporaryDirectory.appendingPathComponent("s4-journey-"+UUID().uuidString)
        defer { removeScratch(directory) }
        let store=try SettingsStore(url:directory.appendingPathComponent("settings.json"))
        try await store.update { $0.language = .english }
        let entry=EngineRowsEntry.make(configuration:.init(executableURL:URL(fileURLWithPath:"/synthetic/never-launched"),applicationVersion:"s4",allowedEnvironment:[:],offline:true,readOnly:true),settingsStore:store,createsNativePanels:false,makeClient:{_,store in S4RowsClient(store:store,rows:rows)},activateSettings:{})
        await entry.prepare();entry.allowDockPresentation();await entry.composition.start()
        defer { entry.composition.dock.close() }
        guard let input=entry.composition.presentedContent.snapshot.inputs.first else { throw Failure(description:"normal entry lost the quota member") }
        let reading=try DockInstrumentProjection.evaluate(input,now:Date())
        try require(reading.remainingPercent == 12,"the tightest plan-wide reading must include the monthly window")
        let rendered = entry.composition.dock.dockView.presentedReadingsForChecks[input.id]
        try require(rendered?.selectedWindowID == "month" && rendered?.readout == "12%","normal Dock must paint the selected monthly value")
        try require(input.windows.first(where:{$0.id == "month"})?.isGeneral == true,"a plan-wide monthly window must be general")
        try require(reading.outer?.windowID == "weekly","D399: outer must use the weekly window")
        try require(reading.inner?.windowID.hasSuffix("five") == true,"D399: inner must use the shortest general window")
        try require(input.windows.filter{["model","review","unknown"].contains($0.id)}.allSatisfy{!$0.isGeneral},"scoped, special and unknown limits must stay out of general windows")
        try require(input.windows.first(where:{$0.id.hasSuffix("month")})?.period == .month,"monthly role must survive")
        try teAnswerAgain(entry.composition, ["native-roles"])
        guard let card=try entry.composition.dock.cardContent(for:input.id) else { throw Failure(description:"normal card missing") }
        try require(card.rows.first(where:{$0.id == "quota:five"})?.detail.hasPrefix("in ") == true,"card must carry the reported relative reset")
        try require(card.rows.contains{$0.id == "quota:extra" && $0.kind == .extraQuota && $0.value == "1%"},"extra quota belongs in the card only")
        let afterReset=Date(timeIntervalSince1970:4_102_444_800) // 2100-01-01
        let expired=try entry.composition.dock.cardContent(for:input.id,at:afterReset)
        try require(expired == nil,"the card must be withdrawn when its window proofs expire, including the cached reset text")
        var old=SettingsPreferences();old.subscriptionSettings["codex"] = .init(alias:"Saved",percentagePin:.week)
        old.subscriptions = .init(order:["codex"],hiddenIDs:["codex"])
        let migrated=entry.composition.accountMembers.migratingRowPreferences(old)
        try require(migrated.subscriptionSettings[input.id]?.alias == "Saved" && migrated.subscriptionSettings["codex"] == nil,"single member must inherit row preference exactly once")
        try require(migrated.subscriptions.order == [input.id] && migrated.subscriptions.hiddenIDs == [input.id],"single-member order/hide migration must use its key")
        var explicit=old;explicit.subscriptionSettings[input.id] = .init(alias:"Member")
        try require(entry.composition.accountMembers.migratingRowPreferences(explicit).subscriptionSettings[input.id]?.alias == "Member","explicit member choice must win over row migration")
        for (pin,expected) in [(PercentagePin.fiveHour,63.0),(.week,24.0)] {
            try await store.update { $0.subscriptionSettings[input.id] = .init(percentagePin:pin) }
            await entry.prepare()
            guard let preferences=entry.composition.dock.currentMenuBarPreferences else { throw Failure(description:"normal Dock lost Settings") }
            let pinned=try DockInstrumentProjection.evaluate(preferences.applying(to:input),now:Date())
            try require(pinned.remainingPercent == expected,"member-keyed window pin must select its semantic role")
            try require(pinned.outer?.windowID == "weekly" && pinned.inner?.windowID == "five","pin must not swap ring roles")
        }
        guard let synthetic=entry.composition.client as? S4RowsClient else { throw Failure(description:"synthetic rows client missing") }
        var generalFive=window("general-five","session",63,18000);generalFive["limitKey"]="five_hour"
        var generalWeek=window("general-week","weekly",24,604800);generalWeek["limitKey"]="weekly"
        var scopedFive=window("scoped-five","session",1,18000);scopedFive["modelScope"]=["models":["unknown"]]
        var namedPool=window("named-pool","weekly",2,604800);namedPool["poolKey"]="reserve"
        var future=window("future","weekly",3,604800);future["limitKey"]="future_limit"
        let ordered=[scopedFive,namedPool,future,generalFive,generalWeek]
        for windows in [ordered,Array(ordered.reversed())] {
            account["windows"]=windows;row["accounts"]=[account];projection["rows"]=[row];root["projection"]=projection
            let snapshot=try WireDecoder.decode(WireRowsSnapshot.self,from:JSONSerialization.data(withJSONObject:root))
            try await synthetic.replaceRows(snapshot)
            guard let next=entry.composition.presentedContent.snapshot.inputs.first else { throw Failure(description:"member disappeared on refresh") }
            let reading=try DockInstrumentProjection.evaluate(next,now:Date())
            try require(reading.remainingPercent == 24 && reading.outer?.windowID == "general-week" && reading.inner?.windowID == "general-five","general role selection must not depend on order or include model, named or future pools")
        }
        account["windows"]=[scopedFive,namedPool,future];row["accounts"]=[account];projection["rows"]=[row];root["projection"]=projection
        let restrictedOnly=try WireDecoder.decode(WireRowsSnapshot.self,from:JSONSerialization.data(withJSONObject:root))
        try await synthetic.replaceRows(restrictedOnly)
        guard let only=entry.composition.presentedContent.snapshot.inputs.first else { throw Failure(description:"restricted-only member disappeared") }
        let restrictedReading=try DockInstrumentProjection.evaluate(only,now:Date())
        try require(restrictedReading.remainingPercent == nil && restrictedReading.inner == nil && restrictedReading.outer == nil,"restricted-only accounts must not invent general rings")
        await entry.composition.stop()
    }
    static func members(capture:URL) async throws {
        var root=try JSONSerialization.jsonObject(with:Data(contentsOf:capture)) as! [String:Any]
        var projection=root["projection"] as! [String:Any],row=(projection["rows"] as! [[String:Any]])[0]
        var first=(row["accounts"] as! [[String:Any]])[0]
        var window=(first["windows"] as! [[String:Any]])[0]
        window.removeValue(forKey:"modelScope");window["limitKey"]="five_hour";window["poolKey"]="main"
        window["current"]=true;window["resetsAt"]="2099-01-01T00:00:00Z";window["validUntil"]="2099-01-01T00:00:00Z"
        // A recent reading: an old one puts its age where the card header names the plan (issue #2088).
        let read=ISO8601DateFormatter().string(from:Date())
        window["observedAt"]=read;first["observedAt"]=read
        first["windows"]=[window]
        var second=first
        first["subscriptionRef"]="0123456789abcdef";second["subscriptionRef"]="fedcba9876543210"
        first["credits"]=["balance":42.5,"unit":"credits"];second["credits"]=["balance":7,"unit":"credits"]
        row["state"]="fresh";row["expiresAt"]="2099-01-01T00:00:00Z"
        first["freshUntil"]="2099-01-01T00:00:00Z";second["freshUntil"]="2099-01-01T00:00:00Z"
        row["surfaces"]=["dock","menu","settings"];row["accounts"]=[first,second]
        projection["rows"]=[row];root["projection"]=projection
        let rows=try WireDecoder.decode(WireRowsSnapshot.self,from:JSONSerialization.data(withJSONObject:root))
        let directory=FileManager.default.temporaryDirectory.appendingPathComponent("s4-members-"+UUID().uuidString)
        defer { removeScratch(directory) }
        let store=try SettingsStore(url:directory.appendingPathComponent("settings.json"))
        try await store.update { $0.language = .english }
        let entry=EngineRowsEntry.make(configuration:.init(executableURL:URL(fileURLWithPath:"/synthetic/never-launched"),applicationVersion:"s4",allowedEnvironment:[:],offline:true,readOnly:true),settingsStore:store,createsNativePanels:false,makeClient:{_,store in S4RowsClient(store:store,rows:rows)},activateSettings:{})
        await entry.prepare();await entry.composition.start()
        defer { entry.composition.dock.close() }
        let content=entry.composition.presentedContent
        try require(content.snapshot.inputs.map(\.id) == ["0123456789abcdef","fedcba9876543210"],"two account members must have their verified display keys")
        try require(content.snapshot.inputs.allSatisfy{$0.windows.count == 1},"one account's windows must not be duplicated into its neighbour")
        // D40 / DOCK-3.5-01: the first of a shared name stays plain, the next is " · 2".
        try require(content.snapshot.inputs.map(\.name) == ["synthetic","synthetic · 2"],"each duplicate-account nozzle needs its tag")
        try require(content.snapshot.subscriptions.map(\.id) == ["0123456789abcdef","fedcba9876543210"],"Settings catalogue must use the same member keys")
        try teAnswerAgain(entry.composition, ["native-members", "native-members:2"])
        guard let firstCard=try entry.composition.dock.cardContent(for:"0123456789abcdef"),
              let secondCard=try entry.composition.dock.cardContent(for:"fedcba9876543210") else { throw Failure(description:"normal Dock must expose the actual member card content") }
        try require(firstCard.plan.isEmpty && secondCard.plan == "synthetic","the engine omits a plan identical to the first name and keeps it beside the numbered name")
        // WP-15 (DOCK-3.8-50, amends DOCK-3.8-05): the header is only the reading's age; the source moved to Settings.
        try require(firstCard.sourceAndAge.hasPrefix("Updated "),"card header must state the admitted reading's age")
        func reserveParts(_ row:DockCardRow)->[String]{row.value.components(separatedBy:" · ")}
        try require(firstCard.rows.contains{$0.kind == .reserve && reserveParts($0).contains("Credits 43")},"first card needs its own rounded credits")
        try require(secondCard.rows.contains{$0.kind == .reserve && reserveParts($0).contains("Credits 7")},"second card needs its own reported credits")
        try require(firstCard.name == "synthetic" && secondCard.name == "synthetic · 2","duplicate cards are told apart by number without an alias")
        try await store.update { $0.subscriptionSettings["fedcba9876543210"] = SubscriptionSetting(alias:"Work") };await entry.prepare()
        try teAnswerAgain(entry.composition, ["native-members-aliased", "native-members-aliased:2"])
        try require(try entry.composition.dock.cardContent(for:"fedcba9876543210")?.name == "synthetic · Work","a duplicate with an alias shows the alias instead of the number")
        try require(try entry.composition.dock.cardContent(for:"0123456789abcdef")?.name == "synthetic","the alias belongs to its own subscription only")
        try require(!secondCard.rows.contains{$0.kind == .reserve && reserveParts($0).contains("Credits 43")},"source totals must not leak across members")
        var old=SettingsPreferences();old.subscriptionSettings["codex"] = .init(alias:"Wrong shared alias",percentagePin:.fiveHour)
        old.subscriptions = .init(order:["codex"],hiddenIDs:["codex"])
        let migrated=entry.composition.accountMembers.migratingRowPreferences(old)
        try require(migrated.subscriptionSettings.isEmpty && migrated.subscriptions.order.isEmpty && migrated.subscriptions.hiddenIDs.isEmpty,"multi-member row preference must be dropped, never copied")
        try require(entry.composition.accountMembers.members.map(\.id) == content.snapshot.inputs.map(\.id),"placement member list must match the Dock")
        // Invalidation must withdraw member identity and card facts on the same delivery turn.
        await entry.composition.store.consume(.clearPrivateViews(.init(revision:2,reason:.connectionLost,previous:nil,nextFloor:nil)))
        try require(entry.composition.accountMembers.members.isEmpty && entry.composition.presentedContent.snapshot.inputs.isEmpty,"clear must withdraw identity with readings")
        try require(try entry.composition.dock.cardContent(for:"0123456789abcdef") == nil,"clear must withdraw the old card facts")
        await entry.composition.stop()
    }
    static func unknownFacts(capture:URL) async throws {
        var root=try JSONSerialization.jsonObject(with:Data(contentsOf:capture)) as! [String:Any]
        var projection=root["projection"] as! [String:Any],row=(projection["rows"] as! [[String:Any]])[0]
        var account=(row["accounts"] as! [[String:Any]])[0]
        row["state"]="fresh";row["expiresAt"]="2099-01-01T00:00:00Z"
        account["plan"]=["id":"unknown"];account["valueState"]="none"
        account["credits"]=["balance":55,"unit":"credits"];account.removeValue(forKey:"observedAt")
        var window=(account["windows"] as! [[String:Any]])[0]
        window.removeValue(forKey:"modelScope");window["limitKey"]="main";window["poolKey"]="main"
        window.removeValue(forKey:"remainingPercent");window.removeValue(forKey:"resetsAt");account["windows"]=[window]
        row["accounts"]=[account];projection["rows"]=[row];root["projection"]=projection
        let rows=try WireDecoder.decode(WireRowsSnapshot.self,from:JSONSerialization.data(withJSONObject:root))
        let directory=FileManager.default.temporaryDirectory.appendingPathComponent("s4-unknown-"+UUID().uuidString)
        defer { removeScratch(directory) }
        let store=try SettingsStore(url:directory.appendingPathComponent("settings.json"))
        try await store.update { $0.language = .english }
        let entry=EngineRowsEntry.make(configuration:.init(executableURL:URL(fileURLWithPath:"/synthetic/never-launched"),applicationVersion:"s4",allowedEnvironment:[:],offline:true,readOnly:true),settingsStore:store,createsNativePanels:false,makeClient:{_,store in S4RowsClient(store:store,rows:rows)},activateSettings:{})
        await entry.prepare();await entry.composition.start()
        defer { entry.composition.dock.close() }
        try teAnswerAgain(entry.composition, ["native-no-reading"])
        guard let input=entry.composition.presentedContent.snapshot.inputs.first,
              let card=try entry.composition.dock.cardContent(for:input.id) else { throw Failure(description:"unknown-facts member/card missing") }
        try require(card.plan.isEmpty && !card.rows.contains{$0.kind == .reserve},"unavailable plan/reserve must stay absent, not become zero or an inferred current value")
        // card-failed-must-act-no-reading: without a reading there are no windows, bars or countdowns.
        let lines = card.rows.map { "\($0.id): \($0.value)" }.joined(separator: "\n")
        try require(card.rows.first?.value == "No quota reading","unknown quota must not become zero fuel\n" + lines)
        try require(!card.rows.contains { $0.value.contains("0%") },"unknown quota must not show a percentage\n" + lines)
        try require(card.teLegend == nil && card.teMainRowID == nil,"unknown quota must have no fuel bar")
        try require(!card.rows.contains{$0.kind == .quota || $0.kind == .extraQuota || $0.remainingFraction != nil || $0.fillFraction != nil || $0.timeLeftFraction != nil},"unknown reset time stays blank, never invented (board-3)")
        try require(card.rows.first(where:{$0.id == "te.basis"})?.value == "Not read yet","the card must say that the reading time is missing")
        try require(card.sourceAndAge == "Not read yet","missing reading time must not use rendering time")
        await entry.composition.stop()
    }
    static func collisions(capture:URL) async throws {
        var root=try JSONSerialization.jsonObject(with:Data(contentsOf:capture)) as! [String:Any]
        var projection=root["projection"] as! [String:Any],row=(projection["rows"] as! [[String:Any]])[0]
        let base=(row["accounts"] as! [[String:Any]])[0]
        let original=(base["windows"] as! [[String:Any]])[0]
        let specs:[(String?,String,Double)]=[("0123456789abcdef","saved_login_api",70),(nil,"saved_login_api",20),(nil,"saved_login_api",30),(nil,"runtime_rpc",40)]
        row["accounts"]=specs.enumerated().map { index,spec in
            var account=base,window=original
            window.removeValue(forKey:"modelScope")
            account["subscriptionRef"]=spec.0.map{$0 as Any} ?? NSNull()
            account["accountLocator"]=String(repeating:String(index+1),count:16)
            account["route"]=spec.1;account["valueState"]="current";account["freshUntil"]="2099-01-01T00:00:00Z"
            window["id"]="quota";window["role"]="session";window["durationSeconds"]=18000
            window["current"]=true;window["remainingPercent"]=spec.2;window["resetsAt"]="2099-01-01T00:00:00Z";window["validUntil"]="2099-01-01T00:00:00Z"
            window["limitKey"]="main";window["poolKey"]="main";account["windows"]=[window]
            return account
        }
        row["state"]="fresh";row["surfaces"]=["dock","menu","settings"];row["expiresAt"]="2099-01-01T00:00:00Z"
        projection["rows"]=[row];root["projection"]=projection
        let rows=try WireDecoder.decode(WireRowsSnapshot.self,from:JSONSerialization.data(withJSONObject:root))
        let directory=FileManager.default.temporaryDirectory.appendingPathComponent("s4-collisions-"+UUID().uuidString)
        defer { removeScratch(directory) }
        let store=try SettingsStore(url:directory.appendingPathComponent("settings.json"))
        try await store.update { $0.language = .english }
        let entry=EngineRowsEntry.make(configuration:.init(executableURL:URL(fileURLWithPath:"/synthetic/never-launched"),applicationVersion:"s4",allowedEnvironment:[:],offline:true,readOnly:true),settingsStore:store,createsNativePanels:false,makeClient:{_,store in S4RowsClient(store:store,rows:rows)},activateSettings:{})
        await entry.prepare();await entry.composition.start()
        defer { entry.composition.dock.close() }
        let inputs=entry.composition.presentedContent.snapshot.inputs
        try require(inputs.map(\.id) == ["0123456789abcdef","codex#saved_login_api#1","codex#saved_login_api#2","codex#runtime_rpc"],"colliding unbound members need separate CLI-order keys, counting only the colliding members")
        try require(inputs.map(\.name) == ["synthetic","synthetic · 2","synthetic · 3","synthetic · 4"],"every nozzle must retain its duplicate-account tag")
        try require(inputs.compactMap(\.duplicateAccountTag) == [1,2,3,4],"official appearance must receive structured duplicate tags without parsing names")
        let readings=try inputs.map { try DockInstrumentProjection.evaluate($0,now:Date()) }
        try require(readings.map(\.remainingPercent) == [70,nil,nil,40],"colliding unbound nozzles must remain visible with values withheld; independently proved members keep their own values")
        try teAnswerAgain(entry.composition, ["native-collisions", "native-collisions:2", "native-collisions:3", "native-collisions:4"])
        func requireWithheld(_ values:[DockInstrumentInput]) throws {
            for input in values where ["codex#saved_login_api#1","codex#saved_login_api#2"].contains(input.id) {
                let reading=try DockInstrumentProjection.evaluate(input,now:Date())
                try require(reading.remainingPercent == nil && reading.readout == "--" && reading.status == .unknown,"unverified nozzle must use the existing unknown treatment")
                try require(input.windows.allSatisfy{$0.remainingPercent == nil},"no window may borrow another member's numeric value")
                guard let card=try entry.composition.dock.cardContent(for:input.id) else { throw Failure(description:"withheld member must still expose its card") }
                try require(card.rows.first?.value == "No quota reading" && card.teMainRowID == nil && card.teLegend == nil,"unverified members need the engine's unknown reading without a fuel bar")
                try require(!card.rows.contains{$0.kind == .quota || $0.kind == .extraQuota || $0.remainingFraction != nil},"unverified card must not disclose numeric quota")
                try require(!card.rows.contains{$0.kind == .reserve || $0.kind == .statistic},"unverified card must not borrow other numeric facts")
            }
        }
        try requireWithheld(inputs)
        let catalogue=entry.composition.accountMembers
        let temporary:Set<String>=["codex#saved_login_api#1","codex#saved_login_api#2"]
        try require(catalogue.unstableKeys == temporary && catalogue.members.map(\.isStable) == [true,false,false,true],"only the colliding unbound keys are unstable")
        try require(entry.composition.memberInstability == ["0123456789abcdef":false,"codex#saved_login_api#1":true,"codex#saved_login_api#2":true,"codex#runtime_rpc":false],"the normal provider must expose per-member instability to placement and scope consumers")
        try require(catalogue.members.filter{!$0.isStable}.allSatisfy {
            $0.persistenceDisabledReason?.english == "Unverified account — changes can't be saved yet" && $0.persistenceDisabledReason?.chinese == "账号还没验证，设置暂时保存不了"
        },"Settings must receive the exact localized persistence-disabled reason")
        var candidate=SettingsPreferences()
        candidate.subscriptionSettings["0123456789abcdef"] = .init(alias:"Stable")
        candidate.subscriptionSettings["codex#saved_login_api#1"] = .init(alias:"Temporary one",percentagePin:.fiveHour)
        candidate.subscriptionSettings["codex#saved_login_api#2"] = .init(alias:"Temporary two")
        candidate.subscriptions = .init(order:["codex#saved_login_api#1","0123456789abcdef","codex#saved_login_api#2"],hiddenIDs:["codex#saved_login_api#1","0123456789abcdef"])
        let durable=catalogue.persistentPreferences(candidate)
        try require(Set(durable.subscriptionSettings.keys) == ["0123456789abcdef"] && durable.subscriptions.order == ["0123456789abcdef"] && durable.subscriptions.hiddenIDs == ["0123456789abcdef"],"the writer guard must exclude every unstable choice while retaining stable choices")
        var accounts=row["accounts"] as! [[String:Any]]
        accounts.swapAt(1,2);row["accounts"]=accounts;projection["rows"]=[row];root["projection"]=projection
        let reordered=try WireDecoder.decode(WireRowsSnapshot.self,from:JSONSerialization.data(withJSONObject:root))
        try await (entry.composition.client as! S4RowsClient).replaceRows(reordered)
        let refreshed=entry.composition.presentedContent.snapshot.inputs
        try require(refreshed.map(\.id) == inputs.map(\.id),"reordering must retain one nozzle per emitted member")
        let refreshedReadings=try refreshed.map { try DockInstrumentProjection.evaluate($0,now:Date()) }
        try require(refreshedReadings.map(\.remainingPercent) == [70,nil,nil,40],"reused temporary identities must not carry values from either delivery")
        try requireWithheld(refreshed)
        try require(entry.composition.memberInstability["codex#saved_login_api#2"] == true,"the reused ordinal must remain marked unstable after refresh")
        let afterRefresh=entry.composition.accountMembers.persistentPreferences(candidate)
        try require(afterRefresh.subscriptionSettings["codex#saved_login_api#1"] == nil && afterRefresh.subscriptionSettings["codex#saved_login_api#2"] == nil,"old unstable choices must never become durable after refresh")
        accounts[1]["subscriptionRef"]="fedcba9876543210";row["accounts"]=accounts
        projection["rows"]=[row];root["projection"]=projection;root["sequence"]=8
        let verified=try WireDecoder.decode(WireRowsSnapshot.self,from:JSONSerialization.data(withJSONObject:root))
        try await (entry.composition.client as! S4RowsClient).replaceRows(verified)
        let updated=entry.composition.accountMembers
        let promoted=updated.members.first{$0.id == "fedcba9876543210"}
        try require(promoted?.isStable == true && promoted?.persistenceDisabledReason == nil,"a verified ref must immediately replace its unstable key")
        let afterVerification=updated.migratingRowPreferences(candidate)
        try require(afterVerification.subscriptionSettings["fedcba9876543210"] == nil && afterVerification.subscriptionSettings["codex#saved_login_api#1"] == nil && afterVerification.subscriptionSettings["codex#saved_login_api#2"] == nil,"verification must not migrate any old unstable choice")
        await entry.composition.store.consume(.clearPrivateViews(.init(revision:3,reason:.connectionLost,previous:nil,nextFloor:nil)))
        try require(entry.composition.accountMembers.persistentPreferences(candidate).subscriptionSettings.count == 1,"the unstable namespace must remain non-persistent even after rows are cleared")
        await entry.composition.stop()
    }
    static func language(capture:URL) async throws {
        var root=try JSONSerialization.jsonObject(with:Data(contentsOf:capture)) as! [String:Any]
        var projection=root["projection"] as! [String:Any],row=(projection["rows"] as! [[String:Any]])[0]
        row["name"]=["en":"Tool","zh":"合成工具"]
        row["reason"]=["code":"ok","text":["en":"Reading ready","zh":"读数已更新"]]
        row["nextStep"]=["action":"open_settings_consent","text":["en":"Open Settings","zh":"打开设置"]]
        row["state"]="fresh";row["surfaces"]=["dock","menu","settings"];row["expiresAt"]="2099-01-01T00:00:00Z"
        let base=(row["accounts"] as! [[String:Any]])[0],original=(base["windows"] as! [[String:Any]])[0]
        row["accounts"]=["money","other","credits"].enumerated().map { index,unit in
            var account=base,window=original
            window.removeValue(forKey:"modelScope")
            account["subscriptionRef"]=String(repeating:String(index+1),count:16)
            account["plan"]=["id":"codex","name":["en":"Standard plan","zh":"标准方案"]]
            account["valueState"]="current";account["observedAt"]="2026-01-01T00:00:00Z";account["freshUntil"]="2099-01-01T00:00:00Z"
            account["credits"]=["balance":12.5,"unit":unit]
            window["id"]="quota";window["role"]="session";window["label"]=["en":"5 hours","zh":"5 小时"]
            window["limitKey"]="main";window["poolKey"]="main";window["current"]=true;window["remainingPercent"]=50
            window["resetsAt"]="2099-01-01T00:00:00Z";window["validUntil"]="2099-01-01T00:00:00Z";account["windows"]=[window]
            return account
        }
        var summary=projection["rowsSummary"] as! [String:Any]
        summary["text"]=["en":"Readings ready","zh":"读数已更新"]
        summary["reason"]=row["reason"];summary["nextStep"]=row["nextStep"]
        projection["rows"]=[row];projection["rowsSummary"]=summary;root["projection"]=projection
        let rows=try WireDecoder.decode(WireRowsSnapshot.self,from:JSONSerialization.data(withJSONObject:root))
        let directory=FileManager.default.temporaryDirectory.appendingPathComponent("s4-language-"+UUID().uuidString)
        defer { removeScratch(directory) }
        let store=try SettingsStore(url:directory.appendingPathComponent("settings.json"))
        let entry=EngineRowsEntry.make(configuration:.init(executableURL:URL(fileURLWithPath:"/synthetic/never-launched"),applicationVersion:"s4",allowedEnvironment:[:],offline:true,readOnly:true),settingsStore:store,createsNativePanels:false,makeClient:{_,store in S4RowsClient(store:store,rows:rows)},activateSettings:{})
        try teAnswerCards(entry.composition, ["native-language", "native-language:2", "native-language:3"])
        await entry.prepare();await entry.composition.start()
        defer { entry.composition.dock.close() }
        for language in [SettingsLanguage.chinese,.english,.chinese] {
            try await store.update { $0.language=language };await entry.prepare()
            let content=entry.composition.presentedContent
            var visible=(content.menuStatusLines ?? [])+[content.emptyText ?? ""]+content.snapshot.inputs.map(\.name)
            var cards:[DockCardContent]=[]
            for input in content.snapshot.inputs {
                guard let card=try entry.composition.dock.cardContent(for:input.id) else { throw Failure(description:"localized card missing") }
                cards.append(card);visible += [card.name,card.plan,card.sourceAndAge,card.stateLabel,card.enterLabel,card.dismissLabel]
                visible += card.rows.flatMap{[$0.label,$0.value,$0.detail]}
            }
            let balanceLabels = cards.map { $0.rows.first { $0.id == "reserve" && $0.kind == .reserve }?.label }
            let expectedBalanceLabels = language == .chinese ? ["储备", "储备", "储备"] : ["Reserve", "Reserve", "Reserve"]
            try require(balanceLabels == expectedBalanceLabels,"the reserve row keeps one neutral name; the money balance is named in its text, without inventing a currency")
            if language == .chinese {
                // D40: the card's compact reset time ("3h18", "5d20h", "45m") is the prototype's form in both languages.
                let prose = visible.joined().replacingOccurrences(of: #"\d+(\.\d+)?[kM]|\d+(d\d+h|h\d{2}|m)|t/s"#, with: "", options: .regularExpression)
                try require(!prose.unicodeScalars.contains{(65...90).contains(Int($0.value)) || (97...122).contains(Int($0.value))},"Chinese projection must not leak raw English unit or fallback text: "+prose)
                try require(!visible.joined().contains("观测"),"reading age must use user-facing glossary copy")
                try require(content.snapshot.inputs.map(\.name).prefix(2) == ["合成工具","合成工具 · 2"],"duplicate member copy is numbered the same way in Chinese")
                try require(cards.allSatisfy{$0.rows.first(where:{$0.kind == .quota})?.label == "5时额"},"the short quota row must use the glossary label")
            } else {
                try require(!visible.joined().unicodeScalars.contains{(0x3400...0x9FFF).contains(Int($0.value))},"English projection must not retain Chinese strings after language change")
                try require(cards.allSatisfy{$0.rows.first(where:{$0.kind == .quota})?.label == "5h"},"English quota row must use the glossary label")
            }
        }
        await entry.composition.stop()
    }

    // MARK: SET-9-18 v1 notification delivery (quota reset and official banked reset)

    @MainActor private final class FixedNotificationAuthorization:SettingsNotificationAuthorizationServing {
        let value:NotificationAuthorization
        init(_ value:NotificationAuthorization) { self.value=value }
        func authorization() async -> NotificationAuthorization { value }
        func requestAuthorization() async -> NotificationAuthorization { value }
    }
    /// A current Codex window read twice: the second reading reports the next reset instant after
    /// the first one passed. "Quota reset" on → delivered once per episode; off → not delivered.
    static func quotaResetDelivery(capture:URL,kindOn:Bool,switchAccount:Bool = false,disconnect:Bool = false,
                                   advanceConsent:Bool = false,failedReading:Bool = false) async throws {
        var root=try JSONSerialization.jsonObject(with:Data(contentsOf:capture)) as! [String:Any]
        var projection=root["projection"] as! [String:Any],row=(projection["rows"] as! [[String:Any]])[0]
        var account=(row["accounts"] as! [[String:Any]])[0],window=(account["windows"] as! [[String:Any]])[0]
        row["state"]="fresh";row["consent"]="allowed";row["surfaces"]=["dock","menu"];row["expiresAt"]="2099-01-01T00:00:00Z"
        account["subscriptionRef"]="0123456789abcdef";account["valueState"]="current";account["freshUntil"]="2099-01-01T00:00:00Z"
        // Without a verified subscription the member key is the tool and route.
        if switchAccount { account.removeValue(forKey:"subscriptionRef") }
        window["id"]="five-hour";window["role"]="session";window["limitKey"]="five_hour";window["poolKey"]="main"
        window["current"]=true;window["remainingPercent"]=10;window["validUntil"]="2099-01-01T00:00:00Z"
        window.removeValue(forKey:"modelScope");projection.removeValue(forKey:"resetEvents")
        let formatter=ISO8601DateFormatter(),start=Date()
        func rows(observed:Date,resets:Date,remaining:Double) throws -> WireRowsSnapshot {
            window["observedAt"]=formatter.string(from:observed);window["resetsAt"]=formatter.string(from:resets);window["remainingPercent"]=remaining
            account["observedAt"]=formatter.string(from:observed)
            account["windows"]=[window];row["accounts"]=[account];projection["rows"]=[row];root["projection"]=projection
            return try WireDecoder.decode(WireRowsSnapshot.self,from:JSONSerialization.data(withJSONObject:root))
        }
        let directory=FileManager.default.temporaryDirectory.appendingPathComponent("set918-quota-reset-"+UUID().uuidString)
        defer { removeScratch(directory) }
        let store=try SettingsStore(url:directory.appendingPathComponent("settings.json"))
        try await store.update { $0.language = .english; $0.notifications.optedIn = true; if !kindOn { $0.notifications.kinds.remove(.reset) } }
        let first=try rows(observed:start.addingTimeInterval(-7200),resets:start.addingTimeInterval(-3600),remaining:10)
        let entry=EngineRowsEntry.make(configuration:.init(executableURL:URL(fileURLWithPath:"/synthetic/never-launched"),applicationVersion:"s4",allowedEnvironment:[:],offline:true,readOnly:true),settingsStore:store,createsNativePanels:false,makeClient:{_,engine in S4RowsClient(store:engine,rows:first)},activateSettings:{})
        var now = disconnect ? start.addingTimeInterval(-5400) : start
        entry.composition.currentDate = { now }
        var deliveries:[String]=[]
        entry.composition.setNotificationDelivery { kind,episode in deliveries.append(kind.rawValue+"|"+episode) }
        await entry.prepare();await entry.composition.start()
        defer { entry.composition.dock.close() }
        guard let client=entry.composition.client as? S4RowsClient else { throw Failure(description:"synthetic rows client missing") }
        let editor=entry.settingsHost.application.editor
        let settingsRows=try SettingsCatalogue.rows(preferences:try XCTUnwrapOrThrow(editor.snapshot).preferences,context:editor.context)
        for key in [SettingKey.reset,.official] {
            try require(settingsRows.first { $0.key == key }?.availability == .available,"SET-9-18: \(key) must be usable once delivery is wired")
        }
        try await Task.sleep(for:.milliseconds(50))
        try require(deliveries.isEmpty,"the first reading of a window must not notify")
        if disconnect {
            let engine = entry.composition.store
            try require(engine.snapshot.rows?.projection.rows.first?.accounts.first?.accountLocator != nil,
                        "the reconnect fixture needs an account locator")
            try await client.restart(advanceConsent: advanceConsent)
            try require(engine.snapshot.rows == nil,"the restart must clear the rows")
            now = start
        }
        if switchAccount {
            var signedOut=account
            signedOut["valueState"]="none";signedOut["windows"]=[]
            signedOut.removeValue(forKey:"observedAt");signedOut.removeValue(forKey:"freshUntil")
            signedOut["lastFailure"]=["code":"not_signed_in","at":formatter.string(from:start.addingTimeInterval(-120))]
            row["state"]="failed";row["accounts"]=[signedOut];projection["rows"]=[row];root["projection"]=projection
            try await client.replaceRows(WireDecoder.decode(WireRowsSnapshot.self,from:JSONSerialization.data(withJSONObject:root)))
            row["state"]="fresh"
            account["accountLocator"]="fedcba9876543210"
        }
        if failedReading {
            // The same account with nothing still valid, for a reason other than a sign-out.
            var failed=account
            failed["valueState"]="none";failed["windows"]=[]
            for key in ["observedAt","freshUntil","accountLocator"] { failed.removeValue(forKey:key) }
            failed["lastFailure"]=["code":"timeout","at":formatter.string(from:start.addingTimeInterval(-120))]
            row["state"]="failed";row["accounts"]=[failed];projection["rows"]=[row];root["projection"]=projection
            try await client.replaceRows(WireDecoder.decode(WireRowsSnapshot.self,from:JSONSerialization.data(withJSONObject:root)))
            row["state"]="fresh"
            try await Task.sleep(for:.milliseconds(100))
            try require(deliveries.isEmpty,"a failed reading must not notify: \(deliveries)")
        }
        let second=try rows(observed:start.addingTimeInterval(-60),resets:start.addingTimeInterval(4*3600),remaining:100)
        try await client.replaceRows(second)
        if advanceConsent {
            try await Task.sleep(for:.milliseconds(100))
            try require(deliveries.isEmpty,"a consent change or Forget during restart must clear the baseline: \(deliveries)")
            await entry.composition.stop()
            return
        }
        if switchAccount {
            try await Task.sleep(for:.milliseconds(100))
            try require(deliveries.isEmpty,"the new account's first reading must not announce the previous account's reset: \(deliveries)")
            now=start.addingTimeInterval(5*3600)
            let next=try rows(observed:now.addingTimeInterval(-60),resets:now.addingTimeInterval(4*3600),remaining:100)
            try await client.replaceRows(next)
            for _ in 0..<100 where deliveries.isEmpty { try await Task.sleep(for:.milliseconds(10)) }
            try require(deliveries == ["reset|quota:five-hour:"+String(Int(start.timeIntervalSince1970)+4*3600)],
                        "the new account's own reset must deliver once: \(deliveries)")
            await entry.composition.stop()
            return
        }
        if kindOn {
            for _ in 0..<100 where deliveries.isEmpty { try await Task.sleep(for:.milliseconds(10)) }
            try require(deliveries.count == 1 && deliveries[0].hasPrefix("reset|quota:five-hour:"),"a read reset must deliver one Quota reset notice: \(deliveries)")
            if disconnect || failedReading {
                let expired = Int(start.timeIntervalSince1970) - 3600
                try require(deliveries == ["reset|quota:five-hour:\(expired)"],"the notice must name the cycle read before the gap")
            }
        } else {
            try await Task.sleep(for:.milliseconds(100))
            try require(deliveries.isEmpty,"Quota reset off must not deliver: \(deliveries)")
        }
        try await client.replaceRows(second);try await Task.sleep(for:.milliseconds(50))
        try require(deliveries.count == (kindOn ? 1:0),"a repeated reading must not deliver again: \(deliveries)")
        await entry.composition.stop()
    }
    /// A public reset event is the "Official reset" kind: on → one delivery on its confirmation, off → none.
    /// D166: the forecast before it never notifies.
    static func officialResetDelivery(kindOn:Bool) async throws {
        let fixture=URL(fileURLWithPath:#filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/proposals/fixtures/app-journey-plan-scoped.json").standardizedFileURL
        let document=try JSONSerialization.jsonObject(with:Data(contentsOf:fixture)) as! [String:Any]
        var data=(document["result"] as! [String:Any])["data"] as! [String:Any],projection=data["projection"] as! [String:Any]
        var events=projection["resetEvents"] as! [[String:Any]]
        let now=Date(),formatter=ISO8601DateFormatter()
        events[0]["publishedAt"]=formatter.string(from:now.addingTimeInterval(-60))
        events[0]["expiresAt"]=formatter.string(from:now.addingTimeInterval(3600))
        events[0]["schedule"]=["precision":"window","from":formatter.string(from:now),"through":formatter.string(from:now.addingTimeInterval(3600))]
        projection["resetEvents"]=events;data["projection"]=projection
        let rows=try WireDecoder.decode(WireRowsSnapshot.self,from:JSONSerialization.data(withJSONObject:data))
        let directory=FileManager.default.temporaryDirectory.appendingPathComponent("set918-official-"+UUID().uuidString)
        defer { removeScratch(directory) }
        let store=try SettingsStore(url:directory.appendingPathComponent("settings.json"))
        try await store.update { $0.language = .english; $0.notifications.optedIn = true; if !kindOn { $0.notifications.kinds.remove(.official) } }
        let entry=EngineRowsEntry.make(configuration:.init(executableURL:URL(fileURLWithPath:"/synthetic/never-launched"),applicationVersion:"s4",allowedEnvironment:[:],offline:true,readOnly:true),settingsStore:store,createsNativePanels:false,makeClient:{_,engine in S4RowsClient(store:engine,rows:rows)},activateSettings:{})
        entry.composition.currentDate = { now }
        var deliveries:[String]=[]
        entry.composition.setNotificationDelivery { kind,episode in deliveries.append(kind.rawValue+"|"+episode) }
        await entry.prepare();await entry.composition.start()
        defer { entry.composition.dock.close() }
        let id=events[0]["id"] as! String
        try await Task.sleep(for:.milliseconds(100))
        try require(deliveries.isEmpty,"D166: an announced reset (a forecast) must not notify: \(deliveries)")
        events[0]["status"]="confirmed";events[0]["confirms"]=id;events[0].removeValue(forKey:"schedule")
        projection["resetEvents"]=events;data["projection"]=projection
        let confirmed=try WireDecoder.decode(WireRowsSnapshot.self,from:JSONSerialization.data(withJSONObject:data))
        guard let client=entry.composition.client as? S4RowsClient else { throw Failure(description:"synthetic rows client missing") }
        try await client.replaceRows(confirmed)
        if kindOn {
            for _ in 0..<100 where deliveries.isEmpty { try await Task.sleep(for:.milliseconds(10)) }
            try require(deliveries == ["official|"+id],"a public reset event must deliver one Official reset notice: \(deliveries)")
        } else {
            try await Task.sleep(for:.milliseconds(100))
            try require(deliveries.isEmpty,"Official reset off must not deliver: \(deliveries)")
        }
        try await client.replaceRows(confirmed);try await Task.sleep(for:.milliseconds(50))
        try require(deliveries.count == (kindOn ? 1:0),"a repeated confirmation must not notify again: \(deliveries)")
        await entry.composition.stop()
    }
    /// macOS turned notifications off for ModelPlan: the opt-in row shows the System Settings hint.
    static func deniedAuthorizationHint() async throws {
        let directory=FileManager.default.temporaryDirectory.appendingPathComponent("set918-denied-"+UUID().uuidString)
        defer { removeScratch(directory) }
        let store=try SettingsStore(url:directory.appendingPathComponent("settings.json"))
        let entry=EngineRowsEntry.make(configuration:.init(executableURL:URL(fileURLWithPath:"/synthetic/never-launched"),applicationVersion:"s4",allowedEnvironment:[:],offline:true,readOnly:true),settingsStore:store,createsNativePanels:false,activateSettings:{})
        entry.notificationAuthorizationService=FixedNotificationAuthorization(.denied)
        await entry.prepare()
        let editor=entry.settingsHost.application.editor
        let rows=try SettingsCatalogue.rows(preferences:try XCTUnwrapOrThrow(editor.snapshot).preferences,context:editor.context)
        let consent=rows.first { $0.key == .notificationConsent }
        try require(consent != nil && editor.context.notificationAuthorization == .denied,"denied authorization must reach the Notifications pane")
        await entry.composition.stop()
    }
    private static func XCTUnwrapOrThrow<T>(_ value:T?) throws -> T {
        guard let value else { throw Failure(description:"settings snapshot missing") }
        return value
    }
}
