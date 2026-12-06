// Isolated native focus regression probe. Sends one click only to its own overlay.
import AppKit
import Foundation
let dir=CommandLine.arguments[1]
let right=CommandLine.arguments.count>2 && CommandLine.arguments[2]=="right"
let app=NSApplication.shared
app.setActivationPolicy(.regular)
let screen=NSScreen.main!.frame
let window=NSWindow(contentRect:NSRect(x:200,y:screen.height-220-420,width:640,height:420),styleMask:[.titled,.closable],backing:.buffered,defer:false)
window.title="Genshin Overlay Focus Probe — isolated test"
window.makeKeyAndOrderFront(nil)
app.activate(ignoringOtherApps:true)
let setup:[String:Any]=["pid":ProcessInfo.processInfo.processIdentifier,"x":window.frame.minX,"y":screen.height-window.frame.maxY]
func write(_ name:String,_ value:[String:Any]) {try! JSONSerialization.data(withJSONObject:value).write(to:URL(fileURLWithPath:dir+"/"+name),options:.atomic)}
write("host.json",setup)
var started=false
var deactivations=0
let observer=NotificationCenter.default.addObserver(forName:NSApplication.didResignActiveNotification,object:app,queue:.main){_ in if started {deactivations+=1}}
func finish(_ extra:[String:Any]) {write("result.json",extra.merging(["active":app.isActive,"key":window.isKeyWindow,"deactivations":deactivations,"front_pid":NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0]){a,_ in a});app.terminate(nil)}
Timer.scheduledTimer(withTimeInterval:0.1,repeats:true){timer in
 guard !started, let data=try? Data(contentsOf:URL(fileURLWithPath:dir+"/overlay.json")),let overlay=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any],let pid=overlay["pid"] as? Int,let bounds=overlay["bounds"] as? [String:NSNumber] else{return}
 timer.invalidate()
 window.makeKeyAndOrderFront(nil)
 app.activate(ignoringOtherApps:true)
 DispatchQueue.main.asyncAfter(deadline:.now()+0.4){
  guard app.isActive && window.isKeyWindow else{finish(["error":"host not active before click"]);return}
  let clickY=(overlay["clickY"] as? NSNumber)?.doubleValue ?? 70
  let point=CGPoint(x:bounds["x"]!.doubleValue+100,y:bounds["y"]!.doubleValue+clickY)
  let windows=CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements],kCGNullWindowID) as? [[String:Any]] ?? []
  let top=windows.first{entry in guard let rect=entry[kCGWindowBounds as String] as? NSDictionary,let r=CGRect(dictionaryRepresentation:rect) else{return false};return r.contains(point)}
  guard let owner=top?[kCGWindowOwnerPID as String] as? Int,owner==pid else{finish(["error":"pointer target differs from isolated overlay","top_pid":top?[kCGWindowOwnerPID as String] ?? -1]);return}
  started=true
  CGEvent(mouseEventSource:nil,mouseType:right ? .rightMouseDown : .leftMouseDown,mouseCursorPosition:point,mouseButton:right ? .right : .left)?.post(tap:.cghidEventTap)
  DispatchQueue.main.asyncAfter(deadline:.now()+0.05){
   CGEvent(mouseEventSource:nil,mouseType:right ? .rightMouseUp : .leftMouseUp,mouseCursorPosition:point,mouseButton:right ? .right : .left)?.post(tap:.cghidEventTap)
   DispatchQueue.main.asyncAfter(deadline:.now()+0.8){finish(["clicked":true,"overlay_pid":pid])}
  }
 }
}
DispatchQueue.main.asyncAfter(deadline:.now()+15){finish(["error":"timeout"])}
app.run()
