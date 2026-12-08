func check(_ value:@autoclosure()->Bool,_ message:String){guard value() else{fputs("FAIL: \(message)\n",stderr);exit(1)};print("PASS: \(message)")}
let application=NSApplication.shared;application.setActivationPolicy(.accessory)
final class Subject:AppDelegate {
    var requests:[(String,[String:Any])]=[]
    override func refresh(){}
    override func request(_ path:String,body:[String:Any]?=nil,completion:@escaping([String:Any]?,String?)->Void){requests.append((path,body ?? [:]));completion(["ok":true],nil)}
}
let subject=Subject();check(subject.createWindow(),"Native controls load");subject.startupState = .ready;subject.currentView="idle";subject.render()
check((subject.controls["login"] as? NSButton)?.isEnabled==false,"Blank activation cannot submit")
(subject.controls["token"] as? NSSecureTextField)?.stringValue="TX-EXAMPLE";subject.render();subject.login()
check(subject.requests.last?.0=="/api/token-login" && subject.requests.last?.1["token"] as? String=="TX-EXAMPLE","Connect sends original activation-code protocol")
subject.status=["connected":true,"verified":true,"services":["codex":true,"claude":true,"grok":true],"codexEnabled":true,"effectiveActive":true,"claudeEnabled":false,"grokEnabled":false,"desktopLaunchSupported":true,"claudeDesktopLaunchSupported":true,"grokDesktopLaunchSupported":true];subject.currentView="connected";subject.render();subject.dither.frozen=true
let codex=subject.controls["codexLaunch"] as! NativeButton,claude=subject.controls["claudeLaunch"] as! NativeButton
codex.setHover(true);claude.setHover(true)
check(codex.layer?.shadowOpacity==0.16 && claude.layer?.shadowOpacity==0,"Hover glow follows enabled switch consistently")
let count=subject.requests.count;subject.toggleCodex();subject.toggleClaude();subject.toggleGrok();subject.toggleAntigravity();subject.toggleWorkBuddy()
check(subject.requests.count==count+5 && subject.requests.suffix(5).map{$0.0}==["/api/toggle-codex","/api/toggle-claude","/api/toggle-grok","/api/toggle-antigravity","/api/toggle-workbuddy"],"Five toggles share native control routes")
subject.applicationWillTerminate(Notification(name:NSApplication.willTerminateNotification))
