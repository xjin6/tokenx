// Isolated historical HTML renderer; WebKit is test-only and never in TokenX.app.
import Cocoa
import WebKit
final class Reference: NSObject, NSApplicationDelegate, WKNavigationDelegate {
    var window:NSWindow!, web:WKWebView!
    let source=URL(fileURLWithPath:CommandLine.arguments[1]), output=URL(fileURLWithPath:CommandLine.arguments[2])
    let fixtures=["connected","idle","paused","credit","unavailable","token-error"]
    var index=0
    var normalized=false
    func applicationDidFinishLaunching(_ notification:Notification) {
        NSApp.setActivationPolicy(.accessory)
        try! FileManager.default.createDirectory(at:output,withIntermediateDirectories:true)
        let config=WKWebViewConfiguration();config.websiteDataStore = .nonPersistent()
        config.userContentController.addUserScript(WKUserScript(source:"""
        window.fetch=async()=>({ok:true,status:200,json:async()=>({connected:false,version:'3.0.0'})});
        window.setInterval=()=>0;window.requestAnimationFrame=()=>0;window.cancelAnimationFrame=()=>{};navigator.sendBeacon=()=>true;
        """,injectionTime:.atDocumentStart,forMainFrameOnly:true))
        web=WKWebView(frame:NSRect(x:0,y:0,width:400,height:668),configuration:config);web.navigationDelegate=self
        window=NSWindow(contentRect:web.frame,styleMask:[.titled],backing:.buffered,defer:false);window.contentView=web;window.orderFront(nil)
        var html=try! String(contentsOf:source.appendingPathComponent("ui.html"),encoding:.utf8)
        html=html.replacingOccurrences(of:"/codex-logo.png",with:"data:image/png;base64,"+(try! Data(contentsOf:source.appendingPathComponent("codex.png"))).base64EncodedString())
        html=html.replacingOccurrences(of:"/antigravity-logo.png",with:"data:image/png;base64,"+(try! Data(contentsOf:source.appendingPathComponent("antigravity.png"))).base64EncodedString())
        html=html.replacingOccurrences(of:"/workbuddy-logo.png",with:"data:image/png;base64,"+(try! Data(contentsOf:source.appendingPathComponent("workbuddy.png"))).base64EncodedString())
        html=html.replacingOccurrences(of:"var P=4,D=3,W=0,H=0,t=0,",with:"var P=4,D=3,W=0,H=0,t=1.25,")
        web.loadHTMLString(html,baseURL:nil)
    }
    func webView(_ webView:WKWebView,didFinish navigation:WKNavigation!) {next()}
    func next() {
        guard index<fixtures.count else {
            guard !normalized else{NSApp.terminate(nil);return}
            // Hosted macOS runners force classic scrollbars, reserving 17px
            // through the historical scrollbar-gutter rule. Native geometry has
            // no reserved scrollbar. Keep the unmodified captures as evidence,
            // then compare in an explicit overlay-scrollbar reference environment.
            web.evaluateJavaScript("""
            (()=>{const before=document.querySelector('.card').clientWidth;const style=document.createElement('style');style.textContent='.card{scrollbar-gutter:auto!important;scrollbar-width:none!important}.card::-webkit-scrollbar{width:0;height:0}';document.head.append(style);return JSON.stringify({normalization:'Test-only overlay scrollbars; production HTML source unchanged',viewport:{width:innerWidth,height:innerHeight},beforeClientWidth:before,normalizedClientWidth:document.querySelector('.card').clientWidth,originalCapturePrefix:'reference-classic-',normalizedCapturePrefix:'reference-'});})()
            """){value,error in
                if let error{fputs("Reference normalization: \(error)\n",stderr);exit(1)}
                try! (value as! String).write(to:self.output.appendingPathComponent("reference-scrollbars.json"),atomically:true,encoding:.utf8)
                self.normalized=true;self.index=0;self.next()
            }
            return
        }
        let fixture=fixtures[index], connected = !["idle","token-error"].contains(fixtures[index])
        let prefix=normalized ? "reference-":"reference-classic-"
        let script="""
        (()=>{applyStatus({connected:\(connected),verified:true,effectiveActive:\(fixture != "paused"),codexEnabled:\(fixture != "paused"),claudeEnabled:false,grokEnabled:false,antigravityEnabled:false,workbuddyEnabled:false,services:{codex:true,claude:\(fixture != "unavailable"),grok:\(fixture != "unavailable"),antigravity:\(fixture != "unavailable"),workbuddy:\(fixture != "unavailable")},desktopLaunchSupported:true,claudeDesktopLaunchSupported:true,grokDesktopLaunchSupported:true,antigravityDesktopLaunchSupported:true,workbuddyDesktopLaunchSupported:true,licenseExpiresAt:1798718400,usage:{tracked:true,usedSeconds:3780,limitSeconds:7200,remainingSeconds:3420,resetTime:'00:00',lastSyncedAgoSeconds:4},quota:\(fixture == "credit" ? "{mode:'credits',usedCredits:1234.56,creditLimit:5000,remainingCredits:3765.44,lastSyncedAgoSeconds:4}" : "{mode:'time'}")});
        \(fixture == "token-error" ? "document.getElementById('token-input').value='example';tokenFail('invalid_code');document.activeElement?.blur();" : "document.activeElement?.blur();")
        document.getAnimations().forEach(a=>{a.pause();a.currentTime=1250});
        let metrics=[];for(const s of ['.logo','.sub','.state-stage','#view-idle','#token-area','.token-label','#token-input','#token-err','#token-errmsg','.panel','.service-list','.panel-row','.bridge-logo','.panel-label','.panel-value','.toggle','.today-card','.today-head','.today-numbers','.today-track','.today-meta','.plan-expiry','#token-submit','#dx','#dx-canvas'])document.querySelectorAll(s).forEach(e=>{const r=e.getBoundingClientRect();if(r.width&&r.height)metrics.push({selector:s,x:r.x,y:r.y,width:r.width,height:r.height,text:e.innerText})});return JSON.stringify(metrics);})()
        """
        web.evaluateJavaScript(script){value,error in
            if let error{fputs("Reference: \(error)\n",stderr);exit(1)}
            try! (value as! String).write(to:self.output.appendingPathComponent("\(prefix)\(fixture).json"),atomically:true,encoding:.utf8)
            DispatchQueue.main.asyncAfter(deadline:.now()+0.2){let config=WKSnapshotConfiguration();config.rect=NSRect(x:0,y:0,width:400,height:668);config.snapshotWidth=400
                self.web.takeSnapshot(with:config){image,error in
                    guard let image,let tiff=image.tiffRepresentation,let bitmap=NSBitmapImageRep(data:tiff),let png=bitmap.representation(using:.png,properties:[:]) else{exit(1)}
                    try! png.write(to:self.output.appendingPathComponent("\(prefix)\(fixture).png"));self.index+=1;self.next()
                }
            }
        }
    }
}
let app=NSApplication.shared, reference=Reference();app.delegate=reference
DispatchQueue.main.asyncAfter(deadline:.now()+30){exit(1)}
app.run()
