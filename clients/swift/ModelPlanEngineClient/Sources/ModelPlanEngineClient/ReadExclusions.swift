// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanWire

extension ProcessEngineClient {
    /// The subscriptions hidden in the app, by member id. Kept while no engine runs, so every engine this client starts,
    /// also one its supervisor restarts, is told in `initialize`, before its first automatic read. A list with an older
    /// revision is dropped (callers report from unordered tasks).
    public func exclude(_ members: [String], revision: UInt64) async {
        guard exclusions.map({ revision > $0.revision }) ?? true else { return }
        exclusions = (members, revision)
        deliveryAuthority.hide(members)
        sendExclusions()
    }
    /// A member refresh is asked for while its subscription is shown, and the engine reads a named one also when it is
    /// hidden. So one that is hidden while it waits is refused at the write, as not sent.
    func hiddenWithdrawn(_ message: ClientWrite, child id: UUID) {
        guard child?.id == id, let key = message.key else { return }
        finishRequest(key, error: .interrupted(.notSent))
    }
    /// The id the app hides a member by: its verified reference, else row and route.
    static func memberID(of params: WireJSONValue) -> String? {
        guard case .object(let fields) = params, case .object(let member)? = fields["member"] else { return nil }
        if case .string(let reference)? = member["subscriptionRef"] { return reference }
        guard case .string(let row)? = member["rowId"], case .string(let route)? = member["route"] else { return nil }
        return row + "#" + route
    }
    /// For `initialize`. An empty list says the same as none.
    func launchExclusions() throws -> WireReadExclusions? {
        let members = exclusions?.members ?? []
        announcedExclusions = members
        return members.isEmpty ? nil : try WireReadExclusions(members: members)
    }
    /// Sends the list when the running engine was told another one; also called once its handshake is accepted.
    func sendExclusions() {
        guard handshaken, child != nil, capabilities.contains("readExclusionsV1"),
              let members = exclusions?.members, members != announcedExclusions,
              let params = try? WireReadExclusions(members: members),
              let data = try? encodedRequest("reads/exclude", id: nextID(), params: wireJSON(params)) else { return }
        announcedExclusions = members
        // A control write: it is never dropped for a full queue, and it leaves ahead of every refresh still waiting.
        // No pending entry: the reply carries nothing and nothing waits for it.
        controlWrites.append(ClientWrite(data: data, key: nil, credentialOperation: nil))
        pumpWriter()
    }
}
