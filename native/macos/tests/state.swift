func check(_ value:@autoclosure()->Bool,_ message:String){guard value() else{fputs("FAIL: \(message)\n",stderr);exit(1)};print("PASS: \(message)")}
let application=NSApplication.shared;application.setActivationPolicy(.accessory)
final class Subject:AppDelegate {override func refresh(){}}
let subject=Subject();check(subject.createWindow(),"Native assets load for state checks");subject.startupState = .ready
subject.currentView="connected";subject.status=["connected":true,"verified":true,"codexEnabled":true,"effectiveActive":true,"services":["codex":true,"claude":false,"grok":false],"licenseExpiresAt":NSNull()]
subject.status["usage"]=["tracked":true,"usedSeconds":3780,"limitSeconds":7200,"remainingSeconds":3420,"resetTime":"04:00","lastSyncedAgoSeconds":4] as [String:Any]
subject.render()
check(subject.duration(3780)=="01 hr 03 min" && subject.duration(1)=="< 1 min","Time formatting matches original")
check(subject.serviceState("claude")=="Unavailable" && (subject.controls["claude"] as? NSButton)?.isEnabled==false,"Unassigned service remains unavailable")
check((subject.controls["expiry"] as? NativeLabel)?.stringValue=="No expiration","Explicit null expiry means unlimited plan")
subject.status["quota"]=["mode":"credits","usedCredits":1234.56,"creditLimit":5000,"remainingCredits":3765.44,"lastSyncedAgoSeconds":1,"syncError":NSNull()] as [String:Any]
subject.render()
check((subject.controls["usageRemaining"] as? NativeLabel)?.stringValue=="3,765.44 remaining" && (subject.controls["usageReset"] as? NativeLabel)?.stringValue=="","Credits use total cap and hide daily reset")
check(subject.controls["disconnect"]?.frame==NSRect(x:60,y:475,width:280,height:44),"All usage states keep button geometry")
subject.status["verified"]=false;subject.render()
check(!subject.anyActive && subject.serviceState("codex")=="Verification paused" && !subject.ticker.active,"Expired verification is visually inactive")
subject.status.removeValue(forKey:"licenseExpiresAt");subject.render()
check((subject.controls["expiry"] as? NativeLabel)?.stringValue=="—","Missing expiry never promises unlimited plan")
subject.currentView="idle";subject.tokenInvalid=true;subject.notice=subject.activationError("invalid_code");subject.render()
check(subject.tokenErrorFrame.contains(subject.controls["notice"]!.frame),"Activation error text remains within its painted box")
check(subject.controls["notice"]!.frame.maxY<463 && subject.controls["login"]!.frame.minY==475,"Activation errors stay inside fixed sign-in stage")
subject.applicationWillTerminate(Notification(name:NSApplication.willTerminateNotification))
