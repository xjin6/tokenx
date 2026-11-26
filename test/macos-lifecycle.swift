func check(_ condition: @autoclosure () -> Bool, _ message: String) {
    guard condition() else {
        fputs("FAIL: \(message)\n", stderr)
        exit(1)
    }
    print("PASS: \(message)")
}

final class PixelLayoutResult: NSObject, WKScriptMessageHandler {
    var message: String?
    func userContentController(_ controller: WKUserContentController, didReceive reply: WKScriptMessage) {
        message = reply.body as? String
    }
}

func checkPixelLayout(_ view: WKWebView) throws {
    let result = PixelLayoutResult()
    let scripts = view.configuration.userContentController
    scripts.add(result, name: "pixelLayout")
    let fixture = """
    window.__layoutState = {
      connected:true, verified:true, services:{codex:true,claude:true,grok:true},
      codexEnabled:true, effectiveActive:true, claudeAvailable:true,claudeEnabled:false,claudeEffectiveActive:false,
      grokEnabled:false,grokEffectiveActive:false,desktopLaunchSupported:true,
      claudeDesktopLaunchSupported:true,grokDesktopLaunchSupported:true,
      licenseExpiresAt:1798732740,quota:{mode:'time',creditLimit:null,usedCredits:0,remainingCredits:null},
      usage:{tracked:true,limitSeconds:7200,usedSeconds:2700,remainingSeconds:4500,totalSeconds:2700,resetTime:'00:00',lastSyncedAgoSeconds:1},
      inbox:{licenseId:'fixture',unreadCount:0},update:{state:'up-to-date',currentVersion:'Fixture'}
    };
    window.fetch = async path => ({ok:true,json:async()=>path==='/api/status'
      ? window.__layoutState : {ok:false,error:'grok_other_profile_running'}});
    navigator.sendBeacon = () => true;
    """
    scripts.addUserScript(WKUserScript(source:fixture,injectionTime:.atDocumentStart,forMainFrameOnly:true))
    let assertions = """
    (async()=>{
      async function measure(name) {
        document.getAnimations().forEach(animation=>{
          if(Number.isFinite(animation.effect?.getComputedTiming().endTime))animation.finish();
        });
        dispatchEvent(new Event('resize'));
        const card=document.querySelector('.card'),btn=document.getElementById('token-submit'),
          canvas=document.getElementById('dx-canvas'),r=canvas.getBoundingClientRect(),b=btn.getBoundingClientRect();
        const gapAbove=r.top-b.bottom,gapBelow=innerHeight-r.bottom,dpr=Math.min(2,devicePixelRatio);
        if(Math.abs(r.height-64)>0.5 || gapAbove<15 || gapBelow<15 || r.bottom>innerHeight)
          throw Error(name+' footer '+JSON.stringify({height:r.height,gapAbove,gapBelow,viewport:innerHeight}));
        if(card.scrollHeight>card.clientHeight+1 || document.documentElement.scrollWidth>innerWidth+1)
          throw Error(name+' unexpected overflow');
        if(Math.abs(canvas.width-r.width*dpr)>1 || Math.abs(canvas.height-r.height*dpr)>1)
          throw Error(name+' stretched canvas backing store');
        const labels=['codex','claude','grok'].map(id=>document.getElementById(id+'-row').getBoundingClientRect());
        if(window.__layoutState.connected && labels.some((row,i)=>row.height<30 || (i>0 && row.top<labels[i-1].bottom)))
          throw Error(name+' overlapping service rows');
        return name+' '+r.width+'x'+r.height+' gaps '+gapAbove+'/'+gapBelow;
      }
      await refreshStatus();
      const reports=[await measure('time')];
      window.__layoutState.quota={mode:'credits',creditLimit:300,usedCredits:78.3,remainingCredits:221.7,lastSyncedAgoSeconds:1};
      applyStatus(window.__layoutState);
      reports.push(await measure('credits'));
      window.__layoutState.grokEnabled=true;window.__layoutState.grokEffectiveActive=true;
      applyStatus(window.__layoutState);
      await openGrokDesktop();
      reports.push(await measure('launch-error'));
      for(const name of ['codex','claude','grok'])window.__layoutState[name+'Enabled']=false;
      window.__layoutState.effectiveActive=false;window.__layoutState.grokEffectiveActive=false;
      applyStatus(window.__layoutState);
      reports.push(await measure('paused'));
      if(document.getElementById('dx').dataset.state!=='paused')throw Error('animation remains active');
      window.__layoutState.connected=false;
      applyStatus(window.__layoutState);
      reports.push(await measure('activation'));
      return 'ok '+reports.join('; ');
    })().catch(error=>String(error)).then(message=>webkit.messageHandlers.pixelLayout.postMessage(message));
    """
    scripts.addUserScript(WKUserScript(source:assertions,injectionTime:.atDocumentEnd,forMainFrameOnly:true))
    let htmlPath = CommandLine.arguments[1]
    var html = try String(contentsOfFile:htmlPath,encoding:.utf8)
    let iconURL = URL(fileURLWithPath:htmlPath).deletingLastPathComponent().appendingPathComponent("codex.png")
    let icon = try Data(contentsOf:iconURL).base64EncodedString()
    html = html.replacingOccurrences(of:"/codex-logo.png",with:"data:image/png;base64," + icon)
    view.loadHTMLString(html,baseURL:nil)
    let deadline = Date(timeIntervalSinceNow:15)
    while result.message == nil && Date() < deadline {
        RunLoop.current.run(until:Date(timeIntervalSinceNow:0.02))
    }
    check(result.message?.hasPrefix("ok ") == true,"Full pixel animation and controls fit native WebKit (\(result.message ?? "timed out"))")
}

let application = NSApplication.shared
application.setActivationPolicy(.regular)
let subject = AppDelegate()
let service = Process()
service.executableURL = URL(fileURLWithPath: "/bin/sleep")
service.arguments = ["60"]
try service.run()
subject.serverProcess = service
defer {
    if service.isRunning { service.terminate() }
    service.waitUntilExit()
}
subject.createWindow()
subject.window.contentView?.viewWithTag(999)?.removeFromSuperview()
try checkPixelLayout(subject.webView)
subject.window.performClose(nil)
check(!subject.window.isVisible, "The red close action closes the window")
check(!subject.applicationShouldTerminateAfterLastWindowClosed(application),
      "Closing the last window does not terminate the application")

let originalWindow = subject.window
let originalWebView = subject.webView
let lifecycle: NSApplicationDelegate = subject
_ = lifecycle.applicationShouldHandleReopen?(application, hasVisibleWindows: false)
check(subject.window.isVisible, "Dock reopening restores a closed window")
check(subject.window === originalWindow && subject.webView === originalWebView,
      "Dock reopening preserves the same window and web view")

for _ in 0..<3 {
    subject.window.performClose(nil)
    _ = lifecycle.applicationShouldHandleReopen?(application, hasVisibleWindows: false)
}
check(subject.window === originalWindow && subject.webView === originalWebView,
      "Repeated close and reopen does not create new UI instances")
check(subject.serverProcess === service && service.isRunning,
      "The same child process survives closing and reopening")
subject.window.miniaturize(nil)
_ = lifecycle.applicationShouldHandleReopen?(application, hasVisibleWindows: true)
check(!subject.window.isMiniaturized && subject.window.isVisible,
      "Dock reopening restores a minimized window")
application.hide(nil)
_ = lifecycle.applicationShouldHandleReopen?(application, hasVisibleWindows: false)
check(subject.window.isVisible, "Dock reopening orders a hidden app's window front")
check(application.activationPolicy() == .regular, "The application remains Dock-eligible")
subject.setUpMainMenu()
let quitItem = application.mainMenu?.items.first?.submenu?.items.first { $0.keyEquivalent == "q" }
check(quitItem?.action == #selector(NSApplication.terminate(_:)),
      "Cmd-Q still targets application termination")
subject.applicationWillTerminate(Notification(name: NSApplication.willTerminateNotification))
service.waitUntilExit()
check(!service.isRunning && service.terminationReason == .uncaughtSignal,
      "Explicit application termination signals its child process")
