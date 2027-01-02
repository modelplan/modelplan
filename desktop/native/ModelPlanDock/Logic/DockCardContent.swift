// SPDX-License-Identifier: MIT
import Foundation

/// A failed read can have a date for the card even when it supplies no quota observation.
public struct DockCardFailure: Sendable {
    public let lastSuccessfulReadAt: Date?

    public init(lastSuccessfulReadAt: Date?) {
        self.lastSuccessfulReadAt = lastSuccessfulReadAt
    }
}

public struct DockCardRow:Equatable,Sendable {
    /// `event`: a plain sentence under the readout (prototype card.js .cd-events), such as D65's used-up line.
    /// `footnote`: D233 informational cause that needs no action; a small grey line at the bottom of the card.
    /// `alert`: DOCK-3.8-52, the shared alert sentence (ALR-50) at the very bottom, in its status ink.
    public enum Kind:Equatable,Sendable {case quota,extraQuota,reserve,statistic,notice,event,footnote,alert}
    public let id:String,kind:Kind,label:String,value:String,detail:String
    /// `remainingFraction` is the remaining truth; `fillFraction` is the bar length (D130: used in used mode). Tone follows remaining.
    public let remainingFraction:Double?,fillFraction:Double?,tone:DockQuotaStatus
    /// The window the ring shows: lit row and ink label (face.css .selected-window).
    public let emphasised:Bool
    /// A notice's state pill: 已预告 / 已确认.
    public let pill:String
    /// Producer classification of a credits figure ("credits", "money" or ""). Never shown or spoken.
    public let hint:String
    /// A plugin row (D327 variant A, see DockCardPluginStyle); nil for every quota row.
    public var plugin:DockCardPluginStyle?=nil
    /// Master spec S4 / decision 1 (D474): a quota row's second line under its reset (`detail`): the estimate
    /// ("预计 2d16h 后用完", always red), or "已用完" in red; a window that lasts to its reset has none (D522: silence means fine). Empty for every other row.
    public var secondLine:String=""
    public var secondLineTone:DockQuotaStatus = .unknown
    /// D504: the second line is the "resets soon, plenty left" hint, drawn in the cockpit teal (never red, amber or blue).
    public var secondLinePlenty:Bool=false
    /// A time-bound event displayed with the notice ink in the Next block.
    public var showsNoticeInk = false
    /// A proven reset's position in the quota window, from now to one full cycle.
    public var timeLeftFraction: Double?
    /// Compact TE wording for a dated public reset, separate from the account's local evidence.
    public var teNotice: String?
    /// Place the public status ahead of this account's own arrival.
    public var teResetArrived = false
    /// The read time that ends `value`. It takes the next line when both do not fit on one, so neither is cut.
    public var teReadTime: String?
    public init(id:String,kind:Kind,label:String,value:String,detail:String="",remainingFraction:Double?=nil,fillFraction:Double?? = nil,tone:DockQuotaStatus = .unknown,emphasised:Bool=false,pill:String="",hint:String=""){
        self.hint=hint;self.id=id;self.kind=kind;self.label=label;self.value=value;self.detail=detail;self.remainingFraction=remainingFraction;self.fillFraction=fillFraction ?? remainingFraction;self.tone=tone;self.emphasised=emphasised;self.pill=pill
    }
}
/// D504: the "resets soon, plenty left" hint. ONE definition, repeated identically by the cockpit cell (engine-model.js plentyHint):
/// a weekly or monthly window, reset within 12 h (inclusive), at least 25 % left, no run-out forecast before the reset.
public enum DockPlentyHint {
    public static let resetWithinMinutes:Double=720,minimumRemainingPercent:Double=25
    public static func applies(period:DockQuotaPeriod,remainingPercent:Double?,minutesToReset:Double?,runsOutBeforeReset:Bool)->Bool{
        guard period == .week || period == .month,!runsOutBeforeReset,let remaining=remainingPercent,remaining >= minimumRemainingPercent,
              let minutes=minutesToReset,minutes > 0,minutes <= resetWithinMinutes else {return false}
        return true
    }
}
/// The second line of a quota row, before its colour is known (the projection colours it from the window's status).
public struct DockCardSecondLine:Equatable,Sendable {
    public enum Kind:Equatable,Sendable {case estimate,usedUp,plenty,full}
    public let kind:Kind,text:String
    public init(kind:Kind,text:String){self.kind=kind;self.text=text}
}
public struct DockCardLink:Equatable,Sendable {
    public let label:String,url:URL
    public init(label:String,url:URL){self.label=label;self.url=url}
    public var allowed:Bool{url.scheme?.lowercased()=="https" && !(url.host ?? "").isEmpty && url.user==nil && url.password==nil}
}
/// Already validated, scoped and localized facts from the app's data projection. No fallback/scoring/TTL inference.
public struct DockCardContent:Equatable,Sendable {
    public let subscriptionID:String,revision:UInt64,name:String,plan:String,sourceAndAge:String,stateLabel:String
    public let rows:[DockCardRow],links:[DockCardLink],enterLabel:String,dismissLabel:String
    /// A local action this subscription needs now (D41: allow the Keychain read); empty when none.
    public let actionLabel:String
    /// D371 B4e: the card's one cockpit entry, a full-width footer row under a hairline: the glyph, `cockpitLabel`
    /// ("在完整面板查看"), `cockpitTarget` (the subscription's or plugin's name, in grey) and "›". Empty label = no row.
    public let cockpitLabel:String,cockpitTarget:String
    /// Master spec header (D474): the age ("2 小时前更新") is ink-3 once the reading is over an hour old.
    public var sourceAndAgeDimmed=false
    /// The TE headline's window is drawn once, above the divider. The row still carries the
    /// admitted quota and reset for accessibility and the other card consumers.
    public var teMainRowID: String?
    public var teLegend: TEWidgetCardWords.Legend?
    public var teDimmed = false
    public var teDimmedHeadline = false
    /// A failed read's time must stay visible even when the cause and time exceed one line.
    public var teLastOK: String?
    public var teWrapBasis = false
    public init(subscriptionID:String,revision:UInt64=0,name:String,plan:String="",sourceAndAge:String="",stateLabel:String="",rows:[DockCardRow],links:[DockCardLink]=[],enterLabel:String="Open",dismissLabel:String="✕",actionLabel:String="",cockpitLabel:String="",cockpitTarget:String=""){
        self.cockpitLabel=cockpitLabel;self.cockpitTarget=cockpitTarget
        self.subscriptionID=subscriptionID;self.revision=revision;self.name=name;self.plan=plan;self.sourceAndAge=sourceAndAge;self.stateLabel=stateLabel
        self.rows=rows;self.links=links;self.enterLabel=enterLabel;self.dismissLabel=dismissLabel;self.actionLabel=actionLabel
    }
    public func validate()throws{
        let strings=[subscriptionID,name,plan,sourceAndAge,stateLabel,enterLabel,dismissLabel,actionLabel,cockpitLabel,cockpitTarget]+rows.flatMap{[$0.id,$0.label,$0.value,$0.detail,$0.hint,$0.secondLine]}+links.map(\.label)
        guard !subscriptionID.isEmpty,rows.count<=64,links.count<=8,Set(rows.map(\.id)).count==rows.count,!rows.contains(where:{$0.id.isEmpty}),strings.allSatisfy({$0.utf8.count<=2048}),links.allSatisfy(\.allowed),rows.allSatisfy({r in (r.remainingFraction.map{$0.isFinite && (0...1).contains($0)} ?? true) && (r.fillFraction.map{$0.isFinite && (0...1).contains($0)} ?? true)}) else{throw DockLogicError.invalidCatalogue}
        for row in rows {
            if let time = row.timeLeftFraction, !(0...1).contains(time) { throw DockLogicError.invalidCatalogue }
        }
    }
}

public enum DockCardProjection {
    /// Reuse the canonical Dock quota truth/readout rules. Other facts/copy come from the validated owner.
    public static func content(input:DockInstrumentInput,selectedWindowID:String?=nil,revision:UInt64=0,plan:String="",sourceAndAge:String="",stateLabel:String="",windowDetails:[String:String]=[:],windowSecondLines:[String:DockCardSecondLine]=[:],leadingRows:[DockCardRow]=[],additionalRows:[DockCardRow]=[],links:[DockCardLink]=[],enterLabel:String="Open",dismissLabel:String="✕",actionLabel:String="",cockpitLabel:String="",cockpitTarget:String="",redBelow:Double=Double(QuotaColour.defaultRed),yellowBelow:Double=Double(QuotaColour.defaultYellow),teOverageCopy:Bool=false,teTimeMarkers:Bool=false,usedUpText:String?=nil,neverUsedUp:Set<String>=[],at now:Date)throws->DockCardContent{
        _=try DockInstrumentProjection.evaluate(input,now:now,redBelow:redBelow,yellowBelow:yellowBelow)
        if let ring=input.pluginRing{
            // A plugin card: its own rows, then its footer line; never quota windows.
            let footer=ring.cardFooter.isEmpty ? [] : [DockCardRow(id:"plugin.footer",kind:.footnote,label:"",value:ring.cardFooter)]
            let result=DockCardContent(subscriptionID:input.id,revision:revision,name:input.name,plan:plan,sourceAndAge:ring.cardSource.isEmpty ? sourceAndAge:ring.cardSource,stateLabel:stateLabel,rows:ring.cardRows+footer,links:links,enterLabel:enterLabel,dismissLabel:dismissLabel,actionLabel:actionLabel,cockpitLabel:ring.cardAction.isEmpty ? cockpitLabel:ring.cardAction,cockpitTarget:cockpitTarget.isEmpty ? input.name:cockpitTarget)
            try result.validate();return result
        }
        var rows = leadingRows
        let listed=input.windows.enumerated().sorted{($0.element.cardOrder ?? $0.offset,$0.offset)<($1.element.cardOrder ?? $1.offset,$1.offset)}.map(\.element)
        for window in listed where window.showsCardRow{
            var scoped=input,cardWindow=window;cardWindow.isGeneral=true
            scoped.windows=[cardWindow];scoped.selectedWindowID=window.id
            let reading=try DockInstrumentProjection.evaluate(scoped,now:now,redBelow:redBelow,yellowBelow:yellowBelow)
            let overage = teOverageCopy && reading.atOverageLimit
            let detail = overage ? TEWidgetOverage.detail(until: reading.selectedResetAt, now: now, chinese: !input.englishLabels)
                : windowDetails[window.id] ?? ""
            // #2088: a window with nothing left says so in a word; one that may run over is full, not used up (D507).
            let usedUp = reading.remainingPercent == 0 && !neverUsedUp.contains(window.id) ? usedUpText : nil
            let count = reading.remainingPercent == nil ? nil : window.mcpRemaining.map { String($0) }
            var row=DockCardRow(id:"quota:"+window.id,kind:window.isGeneral && (window.period == .fiveHour || window.period == .week || window.period == .month) ? .quota:.extraQuota,
                label:window.label,value:count ?? (overage ? "0%" : usedUp ?? reading.readout),detail:detail,
                remainingFraction:reading.remainingPercent.map{$0/100},fillFraction:.some(overage ? 0 : reading.outer?.fraction),
                tone:reading.status,emphasised:window.id == selectedWindowID)
            if teTimeMarkers { row.timeLeftFraction = reading.timeLeftFraction }
            // Decision 1 / 2 (D474), D514: the run-out estimate is always the one run-out red (`RunOutWording.tone`); used up is red; "lasts" has no line (D522).
            if let second=windowSecondLines[window.id], reading.remainingPercent != nil {
                row.secondLine=second.text
                switch second.kind {
                case .estimate: row.secondLineTone = RunOutWording.tone
                case .usedUp: row.secondLineTone = .critical
                case .plenty: row.secondLineTone = .unknown; row.secondLinePlenty = true
                case .full: row.secondLineTone = .unknown
                }
            }
            rows.append(row)
        }
        let result=DockCardContent(subscriptionID:input.id,revision:revision,name:input.name,plan:plan,sourceAndAge:sourceAndAge,stateLabel:stateLabel,rows:rows+additionalRows,links:links,enterLabel:enterLabel,dismissLabel:dismissLabel,actionLabel:actionLabel,cockpitLabel:cockpitLabel,cockpitTarget:cockpitTarget)
        try result.validate();return result
    }
}
