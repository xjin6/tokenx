func check(_ value:@autoclosure()->Bool,_ message:String){guard value() else{fputs("FAIL: \(message)\n",stderr);exit(1)};print("PASS: \(message)")}
let application=NSApplication.shared;application.setActivationPolicy(.regular)
final class Subject:AppDelegate {
    var requests:[String]=[]
    var artworkRects:[String:NSRect]=[:]
    override func drawArtwork(_ key:String,in rect:NSRect,tint:NSColor?=nil){artworkRects[key]=rect;super.drawArtwork(key,in:rect,tint:tint)}
    override func refresh(){}
    override func request(_ path:String,body:[String:Any]?=nil,completion:@escaping([String:Any]?,String?)->Void){
        requests.append(path)
        if path.hasPrefix("/api/toggle-"){let name=String(path.dropFirst("/api/toggle-".count));completion([name+"Enabled":!(status[name+"Enabled"] as? Bool ?? false)],nil)}else{completion(["ok":true],nil)}
    }
}
let subject=Subject();subject.setUpMainMenu();subject.setUpStatusItem()
check(subject.createWindow(),"Native TokenX assets load")
check(subject.window.contentView?.bounds.size==NSSize(width:400,height:550),"TokenX extends original compact content by a fifth service row")
check(!subject.window.styleMask.contains(.resizable),"Native window keeps fixed layout")
check(subject.statusItem?.button?.image?.isTemplate==true && subject.statusItem?.button?.accessibilityLabel()=="TokenX","Menu bar uses adaptive TokenX brand")
let bundle:[String:Any]=["TokenXVersion":"3.0.0","CFBundleShortVersionString":"3.0.0","CFBundleVersion":"3.0.0","TokenXBuildDate":"2026-12-14"]
subject.status["version"]="3.0.0"
let about=subject.aboutPanelOptions(bundleInfo:bundle)
check(about[.applicationVersion] as? String=="3.0.0" && about[.version] as? String=="" && about[.credits] != nil,"About displays one full version")
let aboutCredits=about[.credits] as! NSAttributedString
let project=URL(string:"https://github.com/xjin6/tokenx")!
let linkRange=(aboutCredits.string as NSString).range(of:project.absoluteString)
check(aboutCredits.string.contains("Developer: xjin6") && aboutCredits.string.contains("Released 2026-12-14") && !aboutCredits.string.contains("Core "),"About includes developer and release date without duplicate versions")
check(linkRange.location != NSNotFound && aboutCredits.attribute(.link,at:linkRange.location,effectiveRange:nil) as? URL == project,"About uses clickable TokenX project link")
subject.status["version"]="3.1.3"
check((subject.aboutPanelOptions(bundleInfo:bundle)[.credits] as? NSAttributedString)?.string.contains("Core 3.1.3")==true,"About exposes a mismatched core")
check(subject.window.isOpaque && subject.window.backgroundColor.alphaComponent==1 && subject.window.contentView!.isOpaque,"Window and content are fully opaque")
check(subject.ticker.frame == .zero && subject.controls["subtitle"] == nil && subject.window.contentView!.bounds.maxY-subject.controls["disconnect"]!.frame.maxY == 31,"Compact native dashboard keeps the 31-point inset")
subject.startupState = .ready;subject.currentView="connected"
subject.status=["connected":true,"verified":true,"services":["codex":true,"claude":true,"grok":false],"codexEnabled":true,"effectiveActive":true,"claudeEnabled":false,"grokEnabled":false]
subject.render()
check(subject.statusBridgeItems.count==5 && subject.statusBridgeItems.values.allSatisfy{!$0.isHidden},"Status menu fixes five service rows")
check(subject.statusBridgeItems["codexEnabled"]?.isEnabled==true && subject.statusBridgeItems["claudeEnabled"]?.isEnabled==true && subject.statusBridgeItems["grokEnabled"]?.isEnabled==false,"Menu respects activation service access")
check(subject.statusBridgeArtwork.values.allSatisfy{$0.active.isTemplate && $0.inactive.isTemplate},"All service menu artwork is adaptive")
check((subject.statusBridgeItems["codexEnabled"]?.attributedTitle?.attribute(.foregroundColor,at:0,effectiveRange:nil) as? NSColor)==NSColor.labelColor,"Active service uses normal menu color")
check((subject.statusBridgeItems["claudeEnabled"]?.attributedTitle?.attribute(.foregroundColor,at:0,effectiveRange:nil) as? NSColor)==NSColor.secondaryLabelColor,"Paused service stays clickable and gray")
let before=subject.requests.count
let item=subject.statusBridgeItems["claudeEnabled"]!;NSApp.sendAction(item.action!,to:item.target,from:item)
check(subject.requests.count==before+1 && subject.requests.last=="/api/toggle-claude","Menu invokes the shared toggle exactly once")
// WorkBuddy-only activation must animate shared quota and retain native launcher semantics.
let savedStatus=subject.status
subject.status=["connected":true,"verified":true,"services":["codex":false,"claude":false,"grok":false,"antigravity":false,"workbuddy":true],"workbuddyEnabled":true,"workbuddyEffectiveActive":true,"workbuddyDesktopLaunchSupported":true]
subject.render();subject.ticker.frozen=true
let workbuddy=subject.controls["workbuddyLaunch"] as! NativeButton
check(subject.anyActive && subject.serviceState("workbuddy")=="Active" && subject.ticker.active,"WorkBuddy-only activity drives shared usage and pulse")
check(subject.statusBridgeItems["workbuddyEnabled"]?.title=="WorkBuddy" && subject.statusBridgeItems["workbuddyEnabled"]?.isEnabled==true,"WorkBuddy has its own granted status-menu row")
check(subject.statusBridgeArtwork["workbuddyEnabled"]?.active.size==NSSize(width:16,height:16),"WorkBuddy menu uses dedicated 16-point adaptive artwork")
check(subject.controls["workbuddy"]?.frame==NSRect(x:57,y:274,width:286,height:36) && workbuddy.frame==NSRect(x:57,y:276,width:32,height:32),"Fifth row keeps existing compact rhythm")
func launcherPixels(_ button:NativeButton)->Data? {
    button.needsDisplay=true
    guard let bitmap=button.bitmapImageRepForCachingDisplay(in:button.bounds) else{return nil}
    button.cacheDisplay(in:button.bounds,to:bitmap)
    return bitmap.representation(using:.png,properties:[:])
}
let initialPixels=launcherPixels(workbuddy)
check(initialPixels != nil && subject.artworkRects["workbuddy"]==NSRect(x:1,y:1,width:30,height:30),"WorkBuddy artwork fills tile inside the one-point border")
workbuddy.setHover(true);workbuddy.stopTransitions()
check((workbuddy.layer?.shadowOpacity ?? 0)>=0.15 && launcherPixels(workbuddy) != initialPixels,"WorkBuddy keeps the shared hover border and blue glow")
workbuddy.setHover(false);workbuddy.stopTransitions()
let title=workbuddy.title;workbuddy.title=""
check(launcherPixels(workbuddy)==initialPixels,"Launcher artwork does not depend on button title")
workbuddy.title=title
let launchCount=subject.requests.count
workbuddy.performClick(nil)
check(subject.requests.count==launchCount+1 && subject.requests.last=="/api/workbuddy/open" && subject.status["workbuddyEnabled"] as? Bool==true,"WorkBuddy launch uses its route without toggling service")
subject.status["workbuddyEnabled"]=false;subject.status["workbuddyEffectiveActive"]=false;subject.render()
workbuddy.setHover(true)
check(!workbuddy.isEnabled && workbuddy.layer?.shadowOpacity==0 && !subject.anyActive,"Paused WorkBuddy cannot launch or glow")
subject.status["services"]=["workbuddy":false];subject.render()
check(subject.serviceState("workbuddy")=="Unavailable" && (subject.controls["workbuddy"] as? NSButton)?.isEnabled==false && subject.statusBridgeItems["workbuddyEnabled"]?.isEnabled==false,"Revoked WorkBuddy disables dashboard and menu")
subject.status=savedStatus;subject.ticker.frozen=false;subject.render()
let originalWindow=subject.window,originalContent=subject.window.contentView
subject.window.performClose(nil)
check(!subject.window.isVisible && subject.ticker.timer==nil,"Red close hides the native window and suspends animation")
check(application.activationPolicy() == .regular && !subject.applicationShouldTerminateAfterLastWindowClosed(application),"Close preserves Dock and running core")
_ = subject.applicationShouldHandleReopen(application,hasVisibleWindows:false)
check(subject.window===originalWindow && subject.window.contentView===originalContent && subject.window.isVisible,"Dock restores the same window and controls")
let process=Process(),input=Pipe();process.executableURL=URL(fileURLWithPath:"/bin/cat");process.standardInput=input;process.standardOutput=FileHandle.nullDevice;try process.run()
subject.serverProcess=process;subject.serverInput=input
check(subject.applicationShouldTerminate(application) == .terminateLater,"Quit waits for own core to restore configuration")
process.waitUntilExit();check(process.terminationStatus==0,"Quit closes own child's stdin gracefully")
subject.applicationWillTerminate(Notification(name:NSApplication.willTerminateNotification))
