import Foundation
import CoreGraphics
import Darwin

// Read modifier/button state only. No event interception, key logging, or screenshots.
let parent = getppid()
var previous = -1
var ticks = 0
while getppid() == parent {
    let flags = CGEventSource.flagsState(.combinedSessionState)
    var state = 0
    if flags.contains(.maskControl) { state |= 1 }
    if flags.contains(.maskShift) { state |= 2 }
    if flags.contains(.maskAlternate) { state |= 4 }
    if flags.contains(.maskCommand) { state |= 8 }
    if CGEventSource.buttonState(.combinedSessionState, button: .left) { state |= 16 }
    if CGEventSource.buttonState(.combinedSessionState, button: .right) { state |= 32 }
    if state != previous || ticks >= 12 {
        guard let data = "\(state)\n".data(using: .utf8) else { break }
        do { try FileHandle.standardOutput.write(contentsOf: data) } catch { break }
        previous = state
        ticks = 0
    }
    ticks += 1
    usleep(8000)
}
