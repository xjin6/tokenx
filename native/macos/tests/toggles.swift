func check(_ value:@autoclosure()->Bool,_ message:String){guard value() else{fputs("FAIL: \(message)\n",stderr);exit(1)};print("PASS: \(message)")}
let application=NSApplication.shared;application.setActivationPolicy(.accessory)
final class Subject:AppDelegate {
    var requests:[(String,[String:Any])]=[]
    var simulatedError:String?
    var response:[String:Any]=["ok":true]
    var delayPath=""
    var completeLater:(([String:Any]?,String?)->Void)?
    var announcements:[String]=[]
    override func postProviderAnnouncement(_ message:String,element:NSView) {announcements.append(message)}
    override func refresh(){}
    override func request(_ path:String,body:[String:Any]?=nil,completion:@escaping([String:Any]?,String?)->Void){requests.append((path,body ?? [:]));if path==delayPath{completeLater=completion;return};completion(response,simulatedError)}
}
let subject=Subject();check(subject.createWindow(),"Native controls load");subject.startupState = .ready;subject.currentView="idle";subject.render()
check((subject.controls["login"] as? NSButton)?.isEnabled==false,"Blank activation cannot submit")
(subject.controls["token"] as? NSSecureTextField)?.stringValue="TX-EXAMPLE";subject.render();subject.login()
check(subject.requests.last?.0=="/api/token-login" && subject.requests.last?.1["token"] as? String=="TX-EXAMPLE","Connect sends original activation-code protocol")
subject.status=["connected":true,"verified":true,"services":["codex":true,"claude":true,"grok":true],"codexEnabled":true,"effectiveActive":true,"claudeEnabled":false,"grokEnabled":false,"desktopLaunchSupported":true,"claudeDesktopLaunchSupported":true,"grokDesktopLaunchSupported":true];subject.currentView="connected";subject.render();subject.ticker.frozen=true
let codex=subject.controls["codexLaunch"] as! NativeButton,claude=subject.controls["claudeLaunch"] as! NativeButton
codex.setHover(true);claude.setHover(true)
check(codex.layer?.shadowOpacity==0.16 && claude.layer?.shadowOpacity==0,"Hover glow follows enabled switch consistently")
let blocked=subject.requests.count
subject.openClaude()
check(!claude.isEnabled && subject.requests.count==blocked,"Paused Claude cannot launch even through a direct action")
subject.status["verified"]=false;subject.render();subject.openCodex()
check(!codex.isEnabled && subject.requests.count==blocked,"Verification pause blocks a selected launcher")
subject.status["verified"]=true;subject.render()
subject.simulatedError="network timeout"
subject.toggleClaude()
check(subject.providerStatusText("claude")=="Network failed" && subject.providerStatusText("codex")=="Active" && subject.controls["notice"]!.isHidden,"Toggle errors stay on their own row")
check(claude.accessibilityValue() as? String=="Network failed" && subject.announcements.last=="Claude: Network failed","VoiceOver receives toggle errors")
subject.simulatedError=nil
subject.toggleClaude()
check(subject.providerStatusText("claude")=="Paused","Retry clears stale toggle feedback")
subject.simulatedError="launch_failed"
subject.openCodex()
check(subject.providerStatusText("codex")=="Open failed" && codex.failed && subject.controls["notice"]!.isHidden,"Launcher failures stay on the affected provider")
subject.simulatedError=nil
subject.openCodex()
check(subject.providerStatusText("codex")=="Active" && !codex.failed,"Successful launch restores the effective status")
codex.prepareForKeyboardActivation()
check(codex.keyboardFocus,"Keyboard navigation displays keyboard focus")
claude.prepareForPointerActivation()
check(!codex.keyboardFocus && !claude.keyboardFocus,"Pointer activation clears keyboard focus")
let beforeDenied=subject.requests.count;subject.toggleWorkBuddy()
check(subject.requests.count==beforeDenied,"A direct toggle cannot activate an unassigned service")
let providerServices=["codex":true,"claude":true,"antigravity":true,"grok":true,"workbuddy":true]
subject.status["services"]=providerServices
let count=subject.requests.count;subject.toggleCodex();subject.toggleClaude();subject.toggleGrok();subject.toggleAntigravity();subject.toggleWorkBuddy()
check(subject.requests.count==count+5 && subject.requests.suffix(5).map{$0.0}==["/api/toggle-codex","/api/toggle-claude","/api/toggle-grok","/api/toggle-antigravity","/api/toggle-workbuddy"],"Five toggles share native control routes")

subject.status["providers"]=["workbuddy":["phase":"failed","reason":"install_pending","detail":"workbuddy_install_pending","revision":2]]
subject.status["workbuddyCompatibility"]=[["edition":"international","reason":"custom_models_unavailable","version":"8.0.0"]]
subject.render()
check(subject.providerStatusText("workbuddy")=="Check install · Retry","WorkBuddy installation state takes precedence over old flags")
check(subject.controls["workbuddy"]!.toolTip!.contains("WorkBuddy AI 8.0.0") && subject.controls["workbuddy"]!.toolTip!.contains("update finish"),"WorkBuddy tooltip explains the affected installation")
subject.delayPath="/api/toggle-claude";subject.toggleClaude()
check(!subject.busy && (subject.controls["codex"] as? NSButton)?.isEnabled==true,"A slow provider does not block other rows")
subject.applyProviderReply(["providers":["claude":["revision":4,"phase":"preparing"]]])
subject.render()
check(subject.providerStatusText("claude")=="Preparing… · Cancel","Preparing row offers cancellation")
subject.response=["providers":["claude":["revision":5,"phase":"paused"]]]
subject.toggleClaude()
check(subject.requests.last?.0=="/api/cancel-claude","Second click cancels preparation")
subject.completeLater?(["providers":["claude":["revision":4,"phase":"active"]]],nil)
check(subject.providerStatusText("claude")=="Paused","An obsolete enable completion cannot undo cancellation")
subject.applyProviderReply(["providers":["claude":["revision":3,"phase":"active"]]])
check(!subject.serviceSelected("claude"),"Out of order provider payload cannot revive a paused switch")
subject.response=["providers":["codex":["revision":6,"phase":"pending_restore","reason":"restore_conflict","detail":"external_change"]]]
subject.simulatedError="private path"
subject.toggleCodex()
check(subject.providerStatusText("codex")=="Restore pending · Retry" && !subject.canLaunch("codex"),"An error response can carry recovery state")
subject.currentView="idle";subject.status["connected"]=false;subject.status["services"]=[:];subject.render()
check(subject.controls["codexRestore"]?.isHidden==false && (subject.controls["login"] as? NSButton)?.isEnabled==false,"Recovery remains actionable after disconnect")
let blockedLogin=subject.requests.count
subject.login()
check(subject.requests.count==blockedLogin,"Activation cannot overwrite outstanding recovery")
subject.simulatedError=nil
subject.response=["providers":["codex":["revision":7,"phase":"paused"]]]
subject.retryRestore(subject.controls["codexRestore"] as! NativeButton)
check(subject.requests.last?.0=="/api/toggle-codex" && subject.pendingRecovery==nil && subject.controls["codexRestore"]?.isHidden==true,"Disconnected recovery restores only the selected bridge")
subject.status=["connected":true,"verified":false,"services":providerServices,"codexEnabled":true,"authError":"device_store_unavailable"]
subject.currentView="connected";subject.render()
check(subject.providerStatusText("codex")=="Storage unavailable" && subject.controls["codex"]!.toolTip!.contains("Restart your device"),"Storage failure has an actionable explanation without a raw code")
subject.applicationWillTerminate(Notification(name:NSApplication.willTerminateNotification))
