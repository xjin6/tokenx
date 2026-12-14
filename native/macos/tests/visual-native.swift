// Appended to the production Cocoa source in an isolated test bundle.
final class VisualNative:AppDelegate {
    let output=URL(fileURLWithPath:CommandLine.arguments[1])
    let fixtures=["connected","idle","paused","credit","unavailable","token-error"]
    var index=0
    override func startServer(){fatalError("No live bridge in visual checks")}
    override func request(_ path:String,body:[String:Any]?=nil,completion:@escaping([String:Any]?,String?)->Void){completion(nil,"No network in visual checks")}
    override func refresh(){}
    override func applicationDidFinishLaunching(_ notification:Notification) {
        NSApp.setActivationPolicy(.accessory);setUpMainMenu();setUpStatusItem()
        guard createWindow() else{exit(1)}
        startupState = .ready;ticker.frozen=true;nextFixture()
    }
    func nextFixture(){
        guard index<fixtures.count else{NSApp.terminate(nil);return}
        let fixture=fixtures[index],connected = !["idle","token-error"].contains(fixtures[index])
        currentView=connected ? "connected":"idle";notice="";tokenInvalid=false
        status=["appearance":"dark","connected":connected,"verified":true,"effectiveActive":fixture != "paused","codexEnabled":fixture != "paused","claudeEnabled":false,"grokEnabled":false,"antigravityEnabled":false,"workbuddyEnabled":false,"services":["codex":true,"claude":fixture != "unavailable","grok":fixture != "unavailable","antigravity":fixture != "unavailable","workbuddy":fixture != "unavailable"],"desktopLaunchSupported":true,"claudeDesktopLaunchSupported":true,"grokDesktopLaunchSupported":true,"antigravityDesktopLaunchSupported":true,"workbuddyDesktopLaunchSupported":true,"version":"3.1.0","licenseExpiresAt":1798718400]
        status["usage"]=["tracked":true,"usedSeconds":3780,"limitSeconds":7200,"remainingSeconds":3420,"resetTime":"00:00","lastSyncedAgoSeconds":4] as [String:Any]
        let quota:[String:Any]=fixture=="credit" ? ["mode":"credits","usedCredits":1234.56,"creditLimit":5000,"remainingCredits":3765.44,"lastSyncedAgoSeconds":4]:["mode":"time"]
        status["quota"]=quota
        if fixture=="token-error" {tokenInvalid=true;notice=activationError("invalid_code");(controls["token"] as? NSSecureTextField)?.stringValue="example"}
        render();window.makeFirstResponder(nil);ticker.phase=1.25;ticker.timer?.invalidate();ticker.timer=nil
        assert(controls["login"]!.frame == controls["disconnect"]!.frame)
        assert(controls["connectedDecoration"]!.frame.height==550)
        assert(controls["codex"]!.frame.origin==NSPoint(x:57,y:90))
        assert(controls["claude"]!.frame.origin==NSPoint(x:57,y:136))
        assert(controls["grok"]!.frame.origin==NSPoint(x:57,y:182))
        assert(controls["antigravity"]!.frame.origin==NSPoint(x:57,y:228))
        assert(controls["workbuddy"]!.frame.origin==NSPoint(x:57,y:274))
        assert(ticker.frame == .zero && window.contentView!.bounds.maxY-controls["disconnect"]!.frame.maxY == 31)
        if fixture=="unavailable" {assert((controls["claude"] as? NSButton)?.isEnabled==false);assert(serviceState("claude")=="Unavailable")}
        if fixture=="paused" {assert(!anyActive);assert(statusPlaceholder?.isHidden==false)}
        DispatchQueue.main.asyncAfter(deadline:.now()+0.2){
            let content=self.window.contentView!;content.needsDisplay=true;content.displayIfNeeded()
            let bitmap=content.bitmapImageRepForCachingDisplay(in:content.bounds)!;content.cacheDisplay(in:content.bounds,to:bitmap)
            try! bitmap.converting(to:.sRGB,renderingIntent:.default)!.representation(using:.png,properties:[:])!.write(to:self.output.appendingPathComponent("native-\(fixture).png"))
            print("PASS native \(fixture)");self.index+=1;self.nextFixture()
        }
    }
}
let app=NSApplication.shared,subject=VisualNative();app.delegate=subject
DispatchQueue.main.asyncAfter(deadline:.now()+30){exit(1)}
app.run()
