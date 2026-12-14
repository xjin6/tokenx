func check(_ value:@autoclosure()->Bool,_ message:String){guard value() else{fputs("FAIL: \(message)\n",stderr);exit(1)};print("PASS: \(message)")}
let application=NSApplication.shared;application.setActivationPolicy(.accessory)
final class Subject:AppDelegate {
    var reply:[String:Any]?;var failure:String?
    override func request(_ path:String,body:[String:Any]?=nil,completion:@escaping([String:Any]?,String?)->Void){
        if path=="/api/settings"{completion(["startAtLogin":false,"closeToTray":true],nil)}else{completion(reply,failure)}
    }
    override func startServer(){fatalError("No live process in isolated startup test")}
}
let subject=Subject();check(subject.createWindow(),"Startup UI loads without live bridge")
for view in ["starting","idle","token","bridge-error","settings","connected"] {
    subject.currentView=view
    subject.notice=view=="settings" ? "Settings could not be saved." : ""
    subject.render()
    let visible=subject.controls.values.filter{!$0.isHidden}
    check(visible.allSatisfy{subject.window.contentView!.bounds.contains($0.frame)} && subject.ticker.frame == .zero,
          "All visible controls fit the compact \(view) window")
    if view=="settings" {
        let notice=subject.controls["notice"]!
        check(!notice.isHidden && notice.frame.minY>=subject.controls["tray"]!.frame.maxY &&
              notice.frame.maxY<=subject.controls["done"]!.frame.minY,"Settings feedback fits between the last option and Done")
    }
}
subject.currentView="starting";subject.notice="";subject.render()
subject.beginStartup();subject.failure="connection refused";subject.refresh()
check(subject.startupState == .waiting && subject.currentView=="starting" && subject.controls["token"]?.isHidden==true,"Port startup race never flashes sign-in form")
subject.failure=nil;subject.reply=["ready":false,"connected":false];subject.refresh()
check(subject.currentView=="starting","Unresolved session remains neutral")
subject.reply=["ready":true,"connected":true,"verified":true,"services":["codex":true],"codexEnabled":true,"effectiveActive":true];subject.refresh()
check(subject.startupState == .ready && subject.currentView=="connected","Restored session opens connected view directly")
subject.reply=["ready":true,"connected":false];subject.refresh()
check(subject.currentView=="idle" && subject.controls["token"]?.isHidden==false,"Resolved missing session shows activation form")
subject.failStartup("Fixture unavailable")
check(subject.startupState == .failed && subject.currentView=="bridge-error","Definitive core failure is visible")
subject.applicationWillTerminate(Notification(name:NSApplication.willTerminateNotification))
