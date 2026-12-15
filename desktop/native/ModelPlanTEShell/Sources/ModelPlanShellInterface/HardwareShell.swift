// SPDX-License-Identifier: MIT

/// The native host applies page frames and forwards hardware input through this interface.
@MainActor
public protocol HardwareShell: AnyObject {
  var layout: ShellLayout { get }
  var onInput: ((HardwareInput) -> Void)? { get set }

  func apply(_ frame: HardwareFrame)
}
