// The small macOS program that feels how hard the trackpad is pressed: a web page is never told. See README.md.
export const HELPER_SOURCE = String.raw`
import AppKit

setvbuf(stdout, nil, _IOLBF, 0)
var tap: CFMachPort?
var stage = 0

let heard: CGEventTapCallBack = { _, type, event, _ in
  if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
    if let tap { CGEvent.tapEnable(tap: tap, enable: true) }
  } else {
    autoreleasepool {
      guard let press = NSEvent(cgEvent: event), press.type == .pressure, press.stage != stage else { return }
      if press.stage == 2 { print("force") }
      stage = press.stage
    }
  }
  return Unmanaged.passUnretained(event)
}

// Pressure arrives inside gesture events. Listen-only: nothing is held back or changed.
let gestures = CGEventMask(1) << CGEventMask(NSEvent.EventType.gesture.rawValue)
if CGPreflightListenEventAccess() {
  tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .tailAppendEventTap, options: .listenOnly, eventsOfInterest: gestures, callback: heard, userInfo: nil)
}
guard let tap else {
  print("denied")
  exit(0)
}
CFRunLoopAddSource(CFRunLoopGetMain(), CFMachPortCreateRunLoopSource(nil, tap, 0), .commonModes)
print("ready")

// bb holds the other end of the input: when bb is gone, so is this.
FileHandle.standardInput.readabilityHandler = { if $0.availableData.isEmpty { exit(0) } }
CFRunLoopRun()
`;
