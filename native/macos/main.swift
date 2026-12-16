import Cocoa

let UI_PORT = 18922

struct NativeColors {
    let background, text, muted, panel, border, button, hover, input: NSColor
    let accent, secondary, danger, track, on, tile, badge: NSColor
    let connected, disconnected: NSColor

    static var dark: Bool { NSApp.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua }
    static func rgba(_ value: UInt32, _ alpha: CGFloat) -> NSColor { rgb(value).withAlphaComponent(alpha) }
    var card: NSColor { background }
    var buttonBorder: NSColor { Self.dark ? Self.rgba(0x30363d,0.8) : Self.rgba(0x2e8b57,0.25) }
    var hoverBorder: NSColor { Self.dark ? Self.rgba(0x58a6ff,0.3) : Self.rgba(0x22c55e,0.5) }
    var codeBorder: NSColor { Self.dark ? Self.rgba(0x30363d,0.6) : Self.rgba(0x2e8b57,0.15) }
    var tileBorder: NSColor { Self.dark ? Self.rgba(0x525860,0.5) : Self.rgba(0x2e8b57,0.15) }
    var badgeBorder: NSColor { Self.dark ? Self.rgba(0x58a6ff,0.2) : Self.rgba(0x22c55e,0.25) }
    var badgeText: NSColor { Self.dark ? Self.rgb(0x58a6ff) : Self.rgb(0x16a34a) }
    var toggleBorder: NSColor { Self.dark ? Self.rgb(0x30363d) : Self.rgb(0x9ca3af) }
    var dot: NSColor { Self.dark ? Self.rgb(0x58a6ff) : Self.rgb(0x3fb950) }
    var dotGray: NSColor { Self.dark ? Self.rgb(0x484f58) : Self.rgb(0x9ca3af) }
    var dotShadow: NSColor { Self.dark ? Self.rgba(0x58a6ff,0.35) : Self.rgba(0x3fb950,0.4) }
    var onShadow: NSColor { on.withAlphaComponent(Self.dark ? 0.25 : 0.3) }
    var spinnerBorder: NSColor {Self.dark ? Self.rgba(0x30363d,0.8):Self.rgba(0x2e8b57,0.2)}

    static func rgb(_ value: UInt32) -> NSColor {
        NSColor(srgbRed: CGFloat((value >> 16) & 255) / 255,
                green: CGFloat((value >> 8) & 255) / 255,
                blue: CGFloat(value & 255) / 255, alpha: 1)
    }

    static var current: NativeColors {
        let dark = Self.dark
        let c: [NSColor] = dark
            ? [rgb(0x14191f),rgb(0xe6edf3),rgb(0x8b949e),rgb(0x1f242b),rgba(0x30363d,0.5),rgb(0x1e232a),rgb(0x2a3037),rgb(0x0e1319),rgb(0x58a6ff),rgb(0xa371f7),rgb(0xf85149),rgb(0x21262d),rgb(0x1f6feb),rgb(0x2f343d),rgba(0x58a6ff,0.1)]
            : [rgb(0xfefefe),rgb(0x1a2e1a),rgb(0x5a6e5a),rgb(0xf5fdf7),rgba(0x2e8b57,0.12),rgb(0xffffff),rgb(0xf1fdf5),rgb(0xf3fdf6),rgb(0x15803d),rgb(0x0891b2),rgb(0xb91c1c),rgb(0xd1d5db),rgb(0x238636),rgb(0xffffff),rgba(0x22c55e,0.1)]
        let high = NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast
        return NativeColors(background: c[0], text: c[1], muted: high ? c[1] : c[2], panel: c[3],
                            border: high ? c[1] : c[4], button: c[5], hover: c[6], input: c[7],
                            accent: c[8], secondary: c[9], danger: c[10], track: c[11],
                            on: c[12], tile: c[13], badge: c[14],
                            connected: high ? c[1] : rgb(dark ? 0x3fb950 : 0x15803d),
                            disconnected: high ? c[1] : rgb(dark ? 0x9ca3af : 0x6b7280))
    }
}

func withShadow(_ color: NSColor, blur: CGFloat, y: CGFloat = 0, draw: ()->Void) {
    NSGraphicsContext.saveGraphicsState()
    let shadow=NSShadow();shadow.shadowColor=color;shadow.shadowBlurRadius=blur;shadow.shadowOffset=NSSize(width:0,height:-y);shadow.set()
    draw();NSGraphicsContext.restoreGraphicsState()
}

func cssEase(_ t: Double, x1: Double = 0.42, y1: Double = 0, x2: Double = 0.58, y2: Double = 1)->Double {
    let t=max(0,min(1,t));var lo=0.0,hi=1.0
    for _ in 0..<24 {let u=(lo+hi)/2;let x=3*(1-u)*(1-u)*u*x1+3*(1-u)*u*u*x2+u*u*u;if x<t {lo=u}else{hi=u}}
    let u=(lo+hi)/2;return 3*(1-u)*(1-u)*u*y1+3*(1-u)*u*u*y2+u*u*u
}
func cssPulse(_ time: Double)->CGFloat {
    let phase=time.truncatingRemainder(dividingBy:2)
    return CGFloat(phase<1 ? 1-0.5*cssEase(phase) : 0.5+0.5*cssEase(phase-1))
}
func nextThemeMode(currentDark:Bool,systemDark:Bool)->String {
    let nextDark = !currentDark
    return nextDark==systemDark ? "system":nextDark ? "dark":"light"
}

func statusBarTokenXImage() -> NSImage {
    let image = NSImage(size: NSSize(width: 18, height: 18), flipped: false) { _ in
        let mark = NSBezierPath()
        // The same X silhouette as assets/tokenx-wordmark.svg, used as an
        // alpha template so AppKit controls light, dark and selection colors.
        func point(_ x:CGFloat,_ y:CGFloat)->NSPoint{NSPoint(x:2+(x-122)*14/62,y:2+(56-y)*14/52)}
        mark.move(to:point(125,14));mark.curve(to:point(151,38),controlPoint1:point(140,11),controlPoint2:point(141,29))
        mark.curve(to:point(183,42),controlPoint1:point(161,47),controlPoint2:point(175,48))
        mark.curve(to:point(147,44),controlPoint1:point(175,54),controlPoint2:point(158,53))
        mark.curve(to:point(125,14),controlPoint1:point(137,36),controlPoint2:point(136,22));mark.close()
        mark.move(to:point(122,52));mark.curve(to:point(155,16),controlPoint1:point(134,36),controlPoint2:point(143,26))
        mark.curve(to:point(184,4),controlPoint1:point(163,9),controlPoint2:point(174,5))
        mark.curve(to:point(152,33),controlPoint1:point(168,15),controlPoint2:point(162,22))
        mark.curve(to:point(122,52),controlPoint1:point(141,45),controlPoint2:point(132,50));mark.close()
        NSColor.black.setFill();mark.fill()
        return true
    }
    image.isTemplate = true
    image.accessibilityDescription = "TokenX"
    return image
}

func visibleArtworkBounds(_ source: NSImage) -> NSRect? {
    guard let data = source.tiffRepresentation,
          let bitmap = NSBitmapImageRep(data: data),
          bitmap.pixelsWide > 0, bitmap.pixelsHigh > 0 else { return nil }
    var minX = bitmap.pixelsWide, minY = bitmap.pixelsHigh, maxX = -1, maxY = -1
    for y in 0..<bitmap.pixelsHigh {
        for x in 0..<bitmap.pixelsWide {
            if (bitmap.colorAt(x: x, y: y)?.alphaComponent ?? 0) < 0.05 { continue }
            minX = min(minX, x); minY = min(minY, y)
            maxX = max(maxX, x); maxY = max(maxY, y)
        }
    }
    guard maxX >= minX, maxY >= minY else { return nil }
    let sx = source.size.width / CGFloat(bitmap.pixelsWide)
    let sy = source.size.height / CGFloat(bitmap.pixelsHigh)
    return NSRect(x: CGFloat(minX) * sx, y: CGFloat(minY) * sy,
                  width: CGFloat(maxX - minX + 1) * sx,
                  height: CGFloat(maxY - minY + 1) * sy)
}

var bundledMenuArtworkSources: [String: (source: NSImage, crop: NSRect)] = [:]
func bundledMenuArtwork(_ name: String, opacity: CGFloat = 1) -> NSImage? {
    let artwork: (source: NSImage, crop: NSRect)
    if let cached = bundledMenuArtworkSources[name] {
        artwork = cached
    } else {
        guard let url = Bundle.main.url(forResource: name, withExtension: "png"),
              let source = NSImage(contentsOf: url), source.size.width > 0, source.size.height > 0 else { return nil }
        artwork = (source, visibleArtworkBounds(source) ?? NSRect(origin: .zero, size: source.size))
        bundledMenuArtworkSources[name] = artwork
    }
    let source = artwork.source, crop = artwork.crop
    let logicalSize: CGFloat = name == "grok" ? 18 : 16
    let image = NSImage(size: NSSize(width: logicalSize, height: logicalSize), flipped: false) { box in
        let scale = min(box.width / crop.width, box.height / crop.height)
        let size = NSSize(width: crop.width * scale, height: crop.height * scale)
        let target = NSRect(x: box.midX - size.width / 2, y: box.midY - size.height / 2,
                            width: size.width, height: size.height)
        source.draw(in: target, from: crop, operation: .sourceOver, fraction: opacity,
                    respectFlipped: false, hints: [.interpolation: NSImageInterpolation.high])
        return true
    }
    image.isTemplate = true
    return image
}

func rounded(_ rect: NSRect, radius: CGFloat, fill: NSColor, border: NSColor) {
    let path = NSBezierPath(roundedRect: rect.insetBy(dx: 0.5, dy: 0.5), xRadius: radius, yRadius: radius)
    fill.setFill()
    path.fill()
    border.setStroke()
    path.lineWidth = 1
    path.stroke()
}

func nativeText(_ text: String, in rect: NSRect, font: NSFont, color: NSColor,
                alignment: NSTextAlignment = .left, wrap: Bool = false, lineHeight: CGFloat? = nil) {
    let paragraph = NSMutableParagraphStyle()
    paragraph.alignment = alignment
    paragraph.lineBreakMode = wrap ? .byWordWrapping:.byTruncatingTail
    if let lineHeight {paragraph.minimumLineHeight=lineHeight;paragraph.maximumLineHeight=lineHeight}
    var attributes:[NSAttributedString.Key:Any]=[.font:font,.foregroundColor:color,.paragraphStyle:paragraph]
    if let lineHeight {attributes[.baselineOffset]=(lineHeight-floor(font.ascender-font.descender))/2}
    (text as NSString).draw(in:rect,withAttributes:attributes)
}

func gradientText(_ text: String, in rect: NSRect, font: NSFont, centered: Bool = false, spacing: CGFloat = 0) {
    let colors = NativeColors.current
    let mask = NSImage(size: rect.size, flipped: true) { box in
        let paragraph = NSMutableParagraphStyle()
        paragraph.alignment = centered ? .center : .left
        var attributes: [NSAttributedString.Key:Any] = [.font:font,.foregroundColor:NSColor.white,.paragraphStyle:paragraph]
        if spacing != 0 {attributes[.kern]=spacing}
        (text as NSString).draw(in:box,withAttributes:attributes)
        return true
    }
    let image = NSImage(size: rect.size, flipped: true) { box in
        let ctx=NSGraphicsContext.current!.cgContext
        mask.draw(in:box,from:.zero,operation:.sourceOver,fraction:1)
        ctx.setBlendMode(.sourceIn)
        let gradient=CGGradient(colorsSpace:CGColorSpace(name:CGColorSpace.sRGB),colors:[colors.accent.cgColor,colors.secondary.cgColor] as CFArray,locations:[0,1])!
        let length=(box.width+box.height)/4
        ctx.drawLinearGradient(gradient,start:CGPoint(x:box.midX-length,y:box.midY-length),end:CGPoint(x:box.midX+length,y:box.midY+length),options:[.drawsBeforeStartLocation,.drawsAfterEndLocation])
        return true
    }
    image.draw(in: rect, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: false, hints: nil)
}

// Static labels own exactly one drawing path. A selectable NSTextField would
// install AppKit's field editor on top of this custom text, drawing it twice.
class NativeLabel: NSView {
    var stringValue: String {didSet {needsDisplay=true;setAccessibilityValue(stringValue)}}
    var font: NSFont? = .systemFont(ofSize:14) {didSet {needsDisplay=true}}
    var textColor: NSColor? {didSet {needsDisplay=true}}
    var alignment: NSTextAlignment = .left {didSet {needsDisplay=true}}
    var richText: NSAttributedString? {didSet {needsDisplay=true}}
    var fixedLineHeight: CGFloat? {didSet {needsDisplay=true}}
    init(wrappingLabelWithString text:String) {
        stringValue=text
        super.init(frame:.zero)
        setAccessibilityElement(true)
        setAccessibilityRole(.staticText)
        setAccessibilityValue(text)
    }
    convenience init(labelWithString text:String) {self.init(wrappingLabelWithString:text)}
    required init?(coder:NSCoder) {fatalError("Native labels are created programmatically")}
    override var isFlipped: Bool {true}
    override var acceptsFirstResponder: Bool {false}
    override func draw(_ dirtyRect:NSRect) {
        if let richText {richText.draw(in:bounds);return}
        nativeText(stringValue,in:bounds,font:font ?? .systemFont(ofSize:14),color:textColor ?? NativeColors.current.muted,alignment:alignment,wrap:true,lineHeight:fixedLineHeight)
    }
}

final class GradientField: NativeLabel {
    override var isFlipped: Bool { true }
    var centered = false
    override func draw(_ dirtyRect: NSRect) {
        gradientText(stringValue, in: bounds, font: font ?? .systemFont(ofSize: 20, weight: .bold),
                     centered: centered, spacing: centered ? 5.76 : 0)
    }
}

final class DecorationView: NSView {
    weak var owner: AppDelegate?
    var kind="connected"
    override var isFlipped: Bool {true}
    override func hitTest(_ point:NSPoint)->NSView? {nil}
    override func draw(_ dirtyRect:NSRect) {
        guard let owner else{return}
        let c=NativeColors.current
        if kind=="connected" {
            rounded(NSRect(x:40,y:73,width:320,height:390),radius:12,fill:c.panel,border:c.border)
            c.border.setFill();NSRect(x:57,y:323,width:286,height:1).fill();NSRect(x:57,y:417,width:286,height:1).fill()
            if let (used, total) = owner.usageValues {
                rounded(NSRect(x:57,y:388,width:286,height:5),radius:3,fill:c.track,border:c.track)
                if used > 0 {
                    let track = NSBezierPath(roundedRect: NSRect(x:57,y:388,width:max(1,min(1,used/total)*286),height:5),
                                             xRadius: 3, yRadius: 3)
                    NSGradient(starting: owner.anyActive ? c.accent:NativeColors.rgb(0x6e7681), ending: owner.anyActive ? c.secondary:c.muted)!.draw(in: track, angle: 0)
                }
            }
        } else {
            rounded(NSRect(x:32,y:230,width:336,height:168),radius:12,fill:c.input,border:c.codeBorder)
            withShadow(.clear,blur:0) {
                let circle=NSBezierPath(ovalIn:NSRect(x:33,y:426,width:12,height:12));circle.lineWidth=2;c.spinnerBorder.setStroke();circle.stroke()
                let start:CGFloat = -135+CGFloat(owner.ticker.phase/0.7*360)
                let arc=NSBezierPath();arc.appendArc(withCenter:NSPoint(x:39,y:432),radius:6,startAngle:start,endAngle:start+90);arc.lineWidth=2;c.accent.setStroke();arc.stroke()
            }
        }
    }
}

final class FlippedView: NSView {
    weak var owner: AppDelegate?
    override var isOpaque: Bool {true}
    override var isFlipped: Bool { true }
    override func draw(_ dirtyRect: NSRect) {
        let c = NativeColors.current
        c.background.setFill();bounds.fill()
        guard let owner else { return }
        owner.drawArtwork("tokenx-wordmark",in:NSRect(x:32,y:20,width:148,height:44))
        switch owner.currentView {
        case "connected", "device": break
        case "token", "idle":
            let focus = (owner.controls["token"] as? NSTextField)?.currentEditor() != nil
            rounded(NSRect(x:60,y:261.5-owner.tokenShift,width:280,height:39),radius:10,fill:c.input,border:owner.tokenInvalid ? c.danger.withAlphaComponent(0.3) : focus ? c.hoverBorder:c.codeBorder)
            if owner.tokenErrorHeight>0 {
                let y=owner.tokenErrorFrame.minY
                rounded(owner.tokenErrorFrame,radius:9,fill:c.danger.withAlphaComponent(NativeColors.dark ? 0.08:0.06),border:c.danger.withAlphaComponent(0.3))
                let circle=NSBezierPath(ovalIn:NSRect(x:72.6,y:y+11.6,width:11.8,height:11.8));circle.lineWidth=1.2;c.danger.setStroke();circle.stroke()
                let line=NSBezierPath();line.move(to:NSPoint(x:78.5,y:y+14.7));line.line(to:NSPoint(x:78.5,y:y+18));line.lineWidth=1.2;line.lineCapStyle = .round;line.stroke()
                c.danger.setFill();NSBezierPath(ovalIn:NSRect(x:77.7,y:y+19.5,width:1.6,height:1.6)).fill()
            }
        case "settings":
            rounded(NSRect(x: 32, y: 118, width: 336, height: 88), radius: 12, fill: c.panel, border: c.border)
            rounded(NSRect(x: 32, y: 218, width: 336, height: 88), radius: 12, fill: c.panel, border: c.border)
        default: break
        }
    }
}

// Zero-size ticker powers the active status dots without a decorative footer.
final class StatusTicker: NSView {
    var active = false
    var phase: Double = 0
    var timer: Timer?
    var frozen = false
    var spinner = false
    var frameTick: (()->Void)?
    override var isFlipped: Bool { true }
    func sync() {
        let animate = (active || spinner) && !frozen && !isHidden && window?.isVisible == true && window?.isMiniaturized == false &&
            window?.occlusionState.contains(.visible) == true && !NSApp.isHidden &&
            !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        if animate && timer == nil {
            timer = Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { [weak self] _ in
                guard let self else { return }; self.phase += 0.05; self.needsDisplay = true;self.frameTick?()
            }
        } else if !animate { timer?.invalidate(); timer = nil }
        needsDisplay = true
    }
    // This zero-sized view is now only the shared animation ticker for the
    // active-dot pulse and device spinner. It deliberately paints no pixels.
    override func draw(_ dirtyRect: NSRect) {}
    deinit { timer?.invalidate() }
}

final class NativeCheckboxCell: NSButtonCell {
    override func hitTest(for event: NSEvent, in cellFrame: NSRect, of controlView: NSView) -> NSCell.HitResult {
        let point = controlView.convert(event.locationInWindow, from: nil)
        let hit: NSRect
        if let button=controlView as? NativeButton,["claude","codex","grok","antigravity","workbuddy"].contains(button.key) {hit=NSRect(x:242,y:6,width:44,height:24)} else {hit=cellFrame}
        return hit.contains(point) ? [.contentArea,.trackableArea]:[]
    }
}

final class NativeButton: NSButton {
    weak var owner: AppDelegate?
    var key = ""
    var hover = false
    var hoverArea: NSTrackingArea?
    var hoverAmount: CGFloat = 0
    var hoverFrom: CGFloat = 0
    var hoverStart: TimeInterval = 0
    var toggleAmount: CGFloat?
    var toggleFrom: CGFloat = 0
    var toggleTarget: CGFloat = 0
    var toggleStart: TimeInterval = 0
    var pulseStarted: TimeInterval = CACurrentMediaTime()
    var transitionTimer: Timer?
    var keyboardFocus = false
    var failed = false
    var animateEffects: Bool {owner?.ticker.frozen != true && window?.isVisible == true && window?.isMiniaturized == false && !NSApp.isHidden && !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion}
    var bridgeButton: Bool {["claude","codex","grok","antigravity","workbuddy"].contains(key)}
    var launchGlow:Bool { !key.hasSuffix("Launch") || owner?.serviceActive(String(key.dropLast(6))) == true }
    func transitionFrame() {
        let now=CACurrentMediaTime()
        let hoverProgress=min(1,(now-hoverStart)/0.2)
        hoverAmount=hoverFrom+(CGFloat(hover ? 1:0)-hoverFrom)*CGFloat(cssEase(hoverProgress,x1:0.25,y1:0.1,x2:0.25,y2:1))
        let toggleProgress=min(1,(now-toggleStart)/0.3)
        if toggleAmount != nil {toggleAmount=toggleFrom+(toggleTarget-toggleFrom)*CGFloat(cssEase(toggleProgress,x1:0.25,y1:0.1,x2:0.25,y2:1))}
        needsDisplay=true
        if (hoverProgress>=1 && toggleProgress>=1) || !animateEffects {
            hoverAmount=hover ? 1:0;toggleAmount=toggleAmount == nil ? nil:toggleTarget
            transitionTimer?.invalidate();transitionTimer=nil
        }
    }
    func startTransition() {
        if !animateEffects {transitionTimer?.invalidate();transitionTimer=nil;hoverAmount=hover ? 1:0;toggleAmount=toggleAmount == nil ? nil:toggleTarget;needsDisplay=true;return}
        if transitionTimer == nil {
            let timer=Timer(timeInterval:1/60,repeats:true){[weak self] _ in self?.transitionFrame()}
            transitionTimer=timer;RunLoop.main.add(timer,forMode:.common)
        }
    }
    func confirmState(_ on:Bool,animated:Bool) {
        let target:CGFloat=on ? 1:0
        state=on ? .on:.off
        if toggleAmount == nil || !animated || !animateEffects {
            if toggleTarget != target {pulseStarted=CACurrentMediaTime()}
            toggleTarget=target;toggleAmount=target;toggleFrom=target;needsDisplay=true;return
        }
        if target != toggleTarget {
            toggleFrom=toggleAmount ?? target;toggleTarget=target;toggleStart=CACurrentMediaTime()
            if on {pulseStarted=toggleStart};startTransition()
        }
    }
    func stopTransitions() {transitionTimer?.invalidate();transitionTimer=nil;hoverAmount=hover ? 1:0;toggleAmount=toggleAmount == nil ? nil:toggleTarget}
    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { isEnabled }
    func prepareForPointerActivation() {
        if let controls=owner?.controls.values {
            for case let button as NativeButton in controls {button.keyboardFocus=false;button.needsDisplay=true}
        }
        keyboardFocus=false;needsDisplay=true
    }
    func prepareForKeyboardActivation() {keyboardFocus=true;needsDisplay=true}
    override func becomeFirstResponder() -> Bool { if NSApp.currentEvent?.type == .keyDown {prepareForKeyboardActivation()};needsDisplay = true;return super.becomeFirstResponder() }
    override func resignFirstResponder() -> Bool { needsDisplay = true; return super.resignFirstResponder() }
    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let hoverArea { removeTrackingArea(hoverArea) }
        let area = NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect], owner: self, userInfo: nil)
        addTrackingArea(area)
        hoverArea = area
    }
    func setHover(_ value: Bool) {
        if value == hover {return}
        hoverFrom=hoverAmount;hoverStart=CACurrentMediaTime()
        hover = value; needsDisplay = true
        startTransition()
        if key.hasSuffix("Launch") || ["connect","login","disconnect"].contains(key) {
            let opacity:Float=key.hasSuffix("Launch") ? 0.16:0.1
            let animation = CABasicAnimation(keyPath: "shadowOpacity")
            animation.fromValue = layer?.presentation()?.shadowOpacity ?? layer?.shadowOpacity ?? 0
            animation.toValue = value && isEnabled && launchGlow ? opacity:0
            animation.duration = animateEffects ? 0.2:0
            animation.timingFunction=CAMediaTimingFunction(controlPoints:0.25,0.1,0.25,1)
            layer?.add(animation, forKey: "hover")
            layer?.shadowOpacity = value && isEnabled && launchGlow ? opacity:0
        }
    }
    override func mouseEntered(with event: NSEvent) { setHover(true) }
    override func mouseExited(with event: NSEvent) { setHover(false) }
    override func resetCursorRects() {
        super.resetCursorRects()
        if key == "quit" || key.hasSuffix("Launch") { addCursorRect(bounds, cursor: isEnabled ? .pointingHand : .arrow) }
        if bridgeButton && isEnabled {addCursorRect(NSRect(x:242,y:6,width:44,height:24),cursor:.pointingHand)}
    }
    override func mouseDown(with event:NSEvent) {
        prepareForPointerActivation()
        if bridgeButton && !NSRect(x:242,y:6,width:44,height:24).contains(convert(event.locationInWindow,from:nil)) {return}
        let presses=["connect","login","disconnect"].contains(key) && isEnabled
        if presses {pressFeedback(true)}
        super.mouseDown(with:event)
        if presses {pressFeedback(false)}
    }
    override func keyDown(with event:NSEvent) {prepareForKeyboardActivation();super.keyDown(with:event)}
    func pressFeedback(_ pressed:Bool) {
        wantsLayer=true
        let scale:CGFloat=pressed ? 0.97:1
        let animation=CABasicAnimation(keyPath:"transform.scale")
        animation.fromValue=layer?.presentation()?.value(forKeyPath:"transform.scale") ?? 1
        animation.toValue=scale;animation.duration=animateEffects ? 0.2:0
        animation.timingFunction=CAMediaTimingFunction(controlPoints:0.25,0.1,0.25,1)
        layer?.add(animation,forKey:"button-press");layer?.transform=CATransform3DMakeScale(scale,scale,1)
    }
    override func draw(_ dirtyRect: NSRect) {
        let c = NativeColors.current
        let fg = c.text
        let font = NSFont.systemFont(ofSize: 14, weight: .semibold)
        switch key {
        case "claude", "codex", "grok", "antigravity", "workbuddy":
            let allowed=owner?.serviceAllowed(key) == true,active=owner?.serviceActive(key) == true
            nativeText(title,in:NSRect(x:44,y:2,width:180,height:17),font:.systemFont(ofSize:13,weight:.medium),color:allowed ? fg:c.muted)
            let on = state == .on
            let rowError=owner?.providerStatusIsError(key) == true
            let opening=owner?.providerLaunchStatus[key] == .opening || owner?.providerPhase(key) == "preparing" || owner?.providerActions[key] != nil
            let tint=rowError ? c.danger : opening ? c.accent:c.muted
            let pulse=(active || opening) && !rowError
            let time=owner?.ticker.frozen == true ? owner?.ticker.phase ?? 0:CACurrentMediaTime()-pulseStarted
            NSGraphicsContext.saveGraphicsState();NSGraphicsContext.current?.cgContext.setAlpha(pulse ? cssPulse(time):1)
            NSGraphicsContext.current?.cgContext.beginTransparencyLayer(auxiliaryInfo:nil)
            withShadow(pulse ? c.dotShadow:.clear,blur:8) {let dot=NSBezierPath(ovalIn:NSRect(x:44,y:25.5,width:6,height:6));(rowError ? c.danger : opening ? c.accent : active ? c.dot:c.dotGray).setFill();dot.fill()}
            NSGraphicsContext.current?.cgContext.endTransparencyLayer()
            NSGraphicsContext.restoreGraphicsState()
            nativeText(owner?.providerStatusText(key) ?? "Paused", in: NSRect(x:55,y:21,width:180,height:15),
                       font: .systemFont(ofSize: 11), color: tint)
            NSGraphicsContext.saveGraphicsState();NSGraphicsContext.current?.cgContext.setAlpha(allowed ? 1:0.45)
            NSGraphicsContext.current?.cgContext.beginTransparencyLayer(auxiliaryInfo:nil)
            let progress=toggleAmount ?? (on ? 1:0),track=c.track.blended(withFraction:progress,of:c.on)!,edge=c.toggleBorder.blended(withFraction:progress,of:c.on)!
            withShadow(c.onShadow.withAlphaComponent(c.onShadow.alphaComponent*progress),blur:12) {rounded(NSRect(x:242,y:6,width:44,height:24),radius:12,fill:track,border:edge)}
            withShadow(.black.withAlphaComponent(0.3),blur:3,y:1) {let knob=NSBezierPath(ovalIn:NSRect(x:245+20*progress,y:9,width:18,height:18));NSColor.white.setFill();knob.fill()}
            NSGraphicsContext.current?.cgContext.endTransparencyLayer()
            NSGraphicsContext.restoreGraphicsState()
        case "claudeLaunch", "codexLaunch", "grokLaunch", "antigravityLaunch", "workbuddyLaunch":
            rounded(bounds,radius:8,fill:c.tile,border:failed ? c.danger:c.tileBorder.blended(withFraction:isEnabled && launchGlow ? hoverAmount:0,of:c.hoverBorder)!)
            let name = String(key.dropLast(6))
            let size: CGFloat = name == "workbuddy" ? 30 : name == "codex" ? 24 : 20
            owner?.drawArtwork(name, in: NSRect(x: (32-size)/2, y: (32-size)/2, width: size, height: size),
                               tint: name == "claude" ? NativeColors.rgb(0xd97757) : name == "grok" ? c.text : nil)
        case "inbox", "update":
            if hover || owner?.dialogKind == key {rounded(bounds,radius:8,fill:c.button,border:c.border)}
            let path=NSBezierPath();path.lineWidth=1.19;path.lineCapStyle = .round;path.lineJoinStyle = .round
            func move(_ x:CGFloat,_ y:CGFloat){path.move(to:NSPoint(x:6+x*0.85,y:6+y*0.85))}
            func line(_ x:CGFloat,_ y:CGFloat){path.line(to:NSPoint(x:6+x*0.85,y:6+y*0.85))}
            if key=="inbox" {move(3,4.5);line(17,4.5);line(17,14.5);line(9,14.5);line(5,17.5);line(5,14.5);line(3,14.5);path.close();move(6,8);line(14,8);move(6,11);line(11,11)}
            else {move(10,3);line(10,12);move(7,9);line(10,12);line(13,9);move(4,12);line(4,16);line(16,16);line(16,12)}
            (hover ? fg:c.muted).setStroke();path.stroke()
            if key == "inbox",let unread=(owner?.status["inbox"] as? [String:Any])?["unreadCount"] as? Int,unread>0 {
                let badge=NSRect(x:15,y:0,width:14,height:14);rounded(badge,radius:7,fill:NativeColors.rgb(0x8678ed),border:.clear)
                nativeText(unread>99 ? "99+":"\(unread)",in:badge.insetBy(dx:0,dy:1),font:.systemFont(ofSize:9,weight:.semibold),color:.white,alignment:.center)
            }
            if key == "update",let state=(owner?.status["update"] as? [String:Any])?["state"] as? String,["available","downloading","ready"].contains(state) {
                NativeColors.rgb(0x8a85ff).setFill();NSBezierPath(ovalIn:NSRect(x:22,y:2,width:5,height:5)).fill()
            }
        case "startup", "tray":
            rounded(bounds, radius: 12, fill: c.panel, border: c.border)
            nativeText(title, in: NSRect(x: 16, y: 14, width: 256, height: 24), font: font, color: fg)
            rounded(NSRect(x: 294, y: 16, width: 20, height: 20), radius: 4,
                    fill: state == .on ? c.accent : c.button, border: state == .on ? c.accent : c.muted)
            if state == .on {
                let tick = NSBezierPath()
                tick.move(to: NSPoint(x: 298, y: 26))
                tick.line(to: NSPoint(x: 302, y: 30))
                tick.line(to: NSPoint(x: 310, y: 21))
                tick.lineWidth = 2
                NSColor.white.setStroke()
                tick.stroke()
            }
        case _ where ["tokenView", "browser", "project", "quit"].contains(key) || key.hasSuffix("Restore"):
            nativeText(title,in:NSRect(x:0,y:0,width:bounds.width,height:bounds.height),
                       font:.systemFont(ofSize:key == "project" ? 10:key == "browser" ? 13:12),
                       color:key == "project" ? c.muted.withAlphaComponent(0.65):key == "quit" ? c.danger:c.accent,
                       alignment: key == "project" ? .right : .center)
        default:
            let primary = key == "done"
            let textColor = fg
            let progress=isEnabled ? (isHighlighted ? 1:hoverAmount):0
            let fill=primary ? c.on:c.button.blended(withFraction:progress,of:c.hover)!
            let baseBorder=key == "theme" || key == "copy" ? c.codeBorder:c.buttonBorder
            let border=key=="copy" && owner?.copied == true ? c.dot:primary ? c.on:baseBorder.blended(withFraction:progress,of:c.hoverBorder)!
            let radius:CGFloat=key == "theme" ? 8:key == "copy" ? 6:10
            rounded(bounds,radius:radius,fill:fill,border:border)
            if key == "theme" {
                owner?.drawArtwork(NativeColors.dark ? "theme-moon":"theme-sun",in:NSRect(x:8,y:8,width:16,height:16),tint:c.muted)
            } else if key == "settings" {
                let dark = NSApp.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
                let symbol = key == "settings" ? "gearshape" : (dark ? "moon.fill" : "sun.max")
                let image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)
                image?.isTemplate = true
                let view = NSImageView(frame: NSRect(x: 8, y: 8, width: 16, height: 16))
                view.image = image
                view.contentTintColor = c.muted
                view.cell?.draw(withFrame: view.frame, in: self)
            } else if key == "connect" {
                owner?.drawArtwork("github", in: NSRect(x: 23, y: 12, width: 18, height: 18), tint: textColor)
                nativeText(title,in:NSRect(x:49,y:12,width:bounds.width-72,height:18),font:font,color:textColor)
            } else if key == "copy" {
                if owner?.copied == true {
                    let tick=NSBezierPath();tick.move(to:NSPoint(x:14.7,y:11));tick.line(to:NSPoint(x:17.7,y:14));tick.line(to:NSPoint(x:23.7,y:7.5));tick.lineWidth=1.2;tick.lineCapStyle = .round;tick.lineJoinStyle = .round;c.dot.setStroke();tick.stroke()
                } else {
                    let a=NSBezierPath(roundedRect:NSRect(x:13,y:7,width:7,height:9),xRadius:1,yRadius:1),b=NSBezierPath(roundedRect:NSRect(x:16,y:4,width:7,height:9),xRadius:1,yRadius:1)
                    c.muted.setStroke();a.lineWidth=1.2;a.stroke();fill.setFill();b.fill();b.lineWidth=1.2;b.stroke()
                }
                nativeText(title,in:NSRect(x:29,y:5,width:bounds.width-41,height:13),font:.systemFont(ofSize:11),color:owner?.copied == true ? c.dot:c.muted)
            } else {
                nativeText(title,in:NSRect(x:2,y:bounds.height/2-(key == "disconnect" ? 7.5:8.5),width:bounds.width-4,height:22),
                           font:font,
                           color: primary && isEnabled ? .white : textColor, alignment: .center)
            }
        }
        if window?.firstResponder === self && keyboardFocus {
            let ring = NSBezierPath(roundedRect:bridgeButton ? NSRect(x:239,y:3,width:50,height:30):bounds.insetBy(dx:2,dy:2),xRadius:bridgeButton ? 15:8,yRadius:bridgeButton ? 15:8)
            ring.lineWidth = 2
            c.accent.setStroke()
            ring.stroke()
        }
    }
    deinit {transitionTimer?.invalidate()}
}

enum ProviderLaunchStatus: Equatable {
    case opening, failed, restartRequired, unsupportedVersion, workBuddyIssue(String)

    var isFailure: Bool {
        switch self {
        case .opening, .restartRequired: return false
        case .failed, .unsupportedVersion, .workBuddyIssue: return true
        }
    }
}

enum BridgeStartupState: Equatable {case waiting, ready, failed}

final class FlippedDialog:NSView {override var isFlipped:Bool {true}}

class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, NSTextFieldDelegate, NSMenuDelegate {
    var window: NSWindow!
    var serverProcess: Process?
    var serverInput: Pipe?
    var statusItem: NSStatusItem?
    var statusBridgeItems: [String: NSMenuItem] = [:]
    var statusBridgeArtwork: [String: (active: NSImage, inactive: NSImage)] = [:]
    var statusPlaceholder: NSMenuItem?
    var closeToTray = true
    var desktopTimer: Timer?
    var ticker = StatusTicker(frame:.zero)
    var dialogKind:String?
    var dialog:NSPanel?
    var dialogContent:NSView?
    var inboxMessages:[[String:Any]]=[]
    var inboxBefore:Int?
    var selectedMessage:Int?
    var communicationsBusy=false
    var installRequested=false
    var communicationError=""
    var controls: [String: NSView] = [:]
    var groups: [String: [NSView]] = [:]
    var currentView = "starting"
    var startupState: BridgeStartupState = .waiting
    var startupTimer: Timer?
    var startupDeadlineTimer: Timer?
    var startupTimeout: TimeInterval = 20
    var lastStartupFailure: String?
    var lastRefreshFailure: String?
    var backendExited = false
    var status: [String: Any] = [:]
    var settings: [String: Any] = ["startAtLogin": false, "closeToTray": true]
    var controlToken = UUID().uuidString + UUID().uuidString
    var deviceCode = ""
    var verificationURL = ""
    var pollInterval: TimeInterval = 5
    var nextPoll = Date.distantFuture
    var expires = Date.distantFuture
    var busy = false
    var activePath: String?
    var tokenInvalid = false
    var refreshing = false
    var renderedView = ""
    var stateRevision: UInt64 = 0
    var terminating = false
    var startupHandled = false
    var notice = ""
    let providerKeys = ["codex","claude","grok","antigravity","workbuddy"]
    var providerActions: [String:(id:UUID,path:String)] = [:]
    var disconnectFailed = false
    var providerLaunchStatus: [String: ProviderLaunchStatus] = [:]
    var providerLaunchRevision: [String: UUID] = [:]
    var providerToggleError: [String: String] = [:]
    var providerAccessibilityState: [String: String] = [:]

    var copied = false
    var copiedReset: Timer?
    var artwork: [String: NSImage] = [:]
    var launchMessages: [String: String] = [:]
    weak var actionFocus: NSResponder?
    lazy var localSession: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.connectionProxyDictionary = ["HTTPEnable": 0, "HTTPSEnable": 0, "SOCKSEnable": 0]
        configuration.timeoutIntervalForRequest = 3600
        return URLSession(configuration: configuration)
    }()

    func applicationDidFinishLaunching(_ notification: Notification) {
        if let id = Bundle.main.bundleIdentifier,
           let existing = NSRunningApplication.runningApplications(withBundleIdentifier: id)
            .first(where: { $0.processIdentifier != ProcessInfo.processInfo.processIdentifier }) {
            existing.activate(options: [.activateAllWindows, .activateIgnoringOtherApps])
            NSApp.terminate(nil)
            return
        }
        NSApp.setActivationPolicy(.regular)
        setUpMainMenu()
        setUpStatusItem()
        guard createWindow() else { NSApp.terminate(nil); return }
        beginStartup()
        startServer()
        desktopTimer = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in
            self?.refresh()
            self?.pollDevice()
        }
        refresh()
    }

    func beginStartup() {
        stopStartupTimers()
        startupState = .waiting
        backendExited = false
        currentView = "starting"
        notice = ""
        lastStartupFailure = nil
        render()
        startupTimer = Timer.scheduledTimer(withTimeInterval:0.2,repeats:true) { [weak self] _ in
            guard let self,self.startupState == .waiting,!self.terminating else{return}
            self.refresh()
        }
        startupDeadlineTimer = Timer.scheduledTimer(withTimeInterval:startupTimeout,repeats:false) { [weak self] _ in
            guard let self,self.startupState == .waiting,!self.terminating else{return}
            if let failure=self.lastStartupFailure {NSLog("TokenX startup timed out: %@",failure)}
            self.failStartup("TokenX could not finish starting in time. Quit and reopen TokenX.")
        }
    }

    func stopStartupTimers() {
        startupTimer?.invalidate();startupTimer=nil
        startupDeadlineTimer?.invalidate();startupDeadlineTimer=nil
    }

    func failStartup(_ message:String) {
        guard !terminating else{return}
        stopStartupTimers()
        startupState = .failed
        currentView = "bridge-error"
        notice=message
        busy=false;activePath=nil
        render()
    }

    func aboutPanelOptions(bundleInfo: [String: Any]) -> [NSApplication.AboutPanelOptionKey: Any] {
        let core = status["version"] as? String
        guard let version = bundleInfo["TokenXVersion"] as? String
                ?? bundleInfo["CFBundleShortVersionString"] as? String ?? core else { return [:] }
        // AppKit otherwise appends CFBundleVersion in parentheses. Both
        // numeric bundle keys describe the same release; TokenXVersion also
        // identifies prereleases such as 3.0.0-beta.3.
        var options: [NSApplication.AboutPanelOptionKey: Any] = [.applicationVersion: version, .version: ""]
        let project = "https://github.com/xjin6/tokenx"
        var details = ["Native local AI bridge", "Developer: xjin6", "Project: " + project]
        if let date = bundleInfo["TokenXBuildDate"] as? String ?? status["releaseDate"] as? String, !date.isEmpty { details.append("Released " + date) }
        if let core = core, !core.isEmpty, core != version {
            details.append("Core " + core)
        }
        let credits = NSMutableAttributedString(string: details.joined(separator: "\n"))
        let projectRange = (credits.string as NSString).range(of: project)
        if projectRange.location != NSNotFound, let projectURL = URL(string: project) {
            credits.addAttribute(.link, value: projectURL, range: projectRange)
        }
        options[.credits] = credits
        return options
    }

    func setProviderLaunchStatus(_ key:String,_ value:ProviderLaunchStatus?,clearAfter delay:TimeInterval?=nil) {
        let revision=UUID();providerLaunchRevision[key]=revision
        if let value {providerLaunchStatus[key]=value}else{providerLaunchStatus.removeValue(forKey:key)}
        if value == nil {(controls[key+"Launch"] as? NativeButton)?.failed=false}
        controls[key]?.needsDisplay=true;controls[key+"Launch"]?.needsDisplay=true
        updateProviderAccessibility(key,announce:true)
        guard let delay else{return}
        DispatchQueue.main.asyncAfter(deadline:.now()+delay) {[weak self] in
            guard let self,self.providerLaunchRevision[key]==revision else{return}
            self.providerLaunchStatus.removeValue(forKey:key)
            (self.controls[key+"Launch"] as? NativeButton)?.failed=false
            self.controls[key]?.needsDisplay=true;self.controls[key+"Launch"]?.needsDisplay=true
            self.updateProviderAccessibility(key,announce:true)
        }
    }
    func providerName(_ key:String)->String {
        ["claude":"Claude","codex":"Codex","grok":"Grok","antigravity":"Antigravity","workbuddy":"WorkBuddy"][key] ?? key
    }
    func toggleProvider(_ path:String)->String? {
        ["/api/toggle-claude":"claude","/api/toggle-codex":"codex","/api/toggle-grok":"grok",
         "/api/toggle-antigravity":"antigravity","/api/toggle-workbuddy":"workbuddy"][path]
    }
    func toggleFailureLabel(_ key:String,_ message:String)->String {
        let value=message.lowercased()
        if value.contains("no verified") && value.contains("workbuddy") {return launchMessages["provider_not_installed"] ?? "App not found · Retry"}
        if value.contains("unsupported installation") {return "Unsupported app"}
        if value.contains("no_workbuddy_models") || value.contains("no available") && value.contains("model") {return "No models"}
        if value.contains("config") || value.contains("models.json") || value.contains("profile") {return "Config failed"}
        if value.contains("network") || value.contains("timeout") || value.contains("timed out") || value.contains("connection") || value.contains("eof") {return "Network failed"}
        return status[key+"Enabled"] as? Bool == true ? "Pause failed":"Enable failed"
    }
    func setProviderToggleError(_ key:String,_ value:String?) {
        if let value {providerToggleError[key]=value}else{providerToggleError.removeValue(forKey:key)}
        controls[key]?.needsDisplay=true;controls[key+"Launch"]?.needsDisplay=true
        updateProviderAccessibility(key,announce:true)
    }
    func providerState(_ key: String) -> [String: Any] {
        (status["providers"] as? [String: Any])?[key] as? [String: Any] ?? [:]
    }
    var pendingRecovery: String? {
        guard ["idle","token"].contains(currentView) else { return nil }
        return providerKeys.first { providerPhase($0) == "pending_restore" }
    }
    func providerPhase(_ key: String) -> String {
        if let phase = providerState(key)["phase"] as? String { return phase }
        return status[key+"Enabled"] as? Bool == true ? "active" : "paused"
    }
    func providerActive(_ key: String) -> Bool {
        ["active", "needs_restart"].contains(providerPhase(key))
    }
    func providerStatusText(_ key:String)->String {
        let phase = providerPhase(key)
        guard serviceAllowed(key) || phase == "pending_restore" else {return "Unavailable"}
        let activePath=providerActions[key]?.path
        if activePath == "/api/cancel-\(key)" { return launchMessages["provider_cancelling"] ?? "Cancelling…" }
        if activePath == "/api/toggle-\(key)" && phase != "preparing" {
            return providerActive(key) || phase == "pending_restore" ? "Restoring…" : "Preparing…"
        }
        switch phase {
        case "preparing": return launchMessages["provider_preparing"] ?? "Preparing…"
        case "pending_restore": return launchMessages["provider_pending_restore"] ?? "Restore pending · Retry"
        case "failed":
            let reason = providerState(key)["reason"] as? String ?? ""
            if ["catalog_unavailable", "configuration_failed", "storage_failed", "install_pending", "not_installed", "custom_models_unavailable", "model_format"].contains(reason),
               let label = launchMessages["provider_"+reason] { return label }
            return launchMessages["provider_failed"] ?? "Enable failed · Retry"
        default: break
        }
        if let value=providerToggleError[key] {return value}
        switch providerLaunchStatus[key] {
        case .opening: return "Opening…"
        case .failed: return "Open failed"
        case .unsupportedVersion: return launchMessages["provider_unsupported_version"] ?? "Unsupported version"
        case .workBuddyIssue(let reason): return launchMessages["provider_"+reason] ?? "Open failed"
        case .restartRequired: return "Restart required"
        case nil:
            if phase == "needs_restart" { return launchMessages["provider_needs_restart"] ?? "Restart required" }
            return serviceState(key)
        }
    }
    func providerStatusIsError(_ key:String)->Bool {
        guard serviceAllowed(key) || providerPhase(key) == "pending_restore" else{return false}
        if providerActions[key] != nil || providerLaunchStatus[key] == .opening { return false }
        if serviceSelected(key) && !serviceActive(key) && deviceIssue() != nil {return true}
        if ["pending_restore","failed","needs_restart"].contains(providerPhase(key)) { return true }
        if providerToggleError[key] != nil {return true}
        return providerLaunchStatus[key] != nil
    }
    func providerDetailText(_ key:String)->String {
        if serviceSelected(key), !serviceActive(key), let issue=deviceIssue() { return issue.detail }
        if key == "grok", providerLaunchStatus[key] == .unsupportedVersion {return launchMessages["grok_build_unreviewed"] ?? ""}
        if key == "workbuddy", providerActive(key), case .workBuddyIssue(let reason) = providerLaunchStatus[key] {
            return launchMessages["provider_detail_workbuddy_"+reason] ?? ""
        }
        guard let detail=providerState(key)["detail"] as? String,!detail.isEmpty else{return ""}
        return launchMessages["provider_detail_"+detail] ?? ""
    }
    func postProviderAnnouncement(_ message:String,element:NSView) {
        NSAccessibility.post(element:element,notification:.announcementRequested,userInfo:[
            .announcement:message,
            .priority:NSAccessibilityPriorityLevel.high.rawValue
        ])
    }
    func workBuddyCompatibilityHint() -> String {
        let installations = status["workbuddyCompatibility"] as? [[String:Any]] ?? []
        let names = ["domestic":"WorkBuddy", "international":"WorkBuddy AI", "custom":"WorkBuddy"]
        return installations.compactMap { entry -> String? in
            guard let edition = entry["edition"] as? String, let name = names[edition],
                  let reason = entry["reason"] as? String, !reason.isEmpty,
                  let explanation = launchMessages["workbuddy_"+reason] else { return nil }
            let version = entry["version"] as? String ?? ""
            if version.isEmpty && reason == "not_verified" { return nil }
            let label = version.isEmpty ? name : "\(name) \(version)"
            return "\(label) — \(explanation)"
        }.joined(separator:"\n")
    }
    func updateProviderAccessibility(_ key:String,announce:Bool) {
        guard let row=controls[key] as? NativeButton,let launcher=controls[key+"Launch"] as? NativeButton else{return}
        let name=providerName(key),value=providerStatusText(key),previous=providerAccessibilityState[key]
        providerAccessibilityState[key]=value
        row.setAccessibilityLabel(name)
        row.setAccessibilityValue(value)
        var help: String
        switch providerPhase(key) {
        case "preparing": help = "Cancel preparation for \(name)."
        case "failed": help = "Retry enabling \(name)."
        case "pending_restore": help = "Retry restoring \(name) settings."
        case "needs_restart": help = key=="antigravity" ? (launchMessages["antigravity_restart_required"] ?? "Reopen the managed window."):"Quit and reopen \(name)."
        default: help = "Toggle \(name). Current status: \(value)."
        }
        let detail = providerDetailText(key)
        if !detail.isEmpty { help += "\n" + detail }
        let compatibility = key == "workbuddy" && serviceAllowed(key) ? workBuddyCompatibilityHint() : ""
        var launchHelp = "Open \(name). Current status: \(value)."
        if !detail.isEmpty {launchHelp += "\n" + detail}
        if !compatibility.isEmpty {
            help += "\n" + compatibility
            launchHelp += "\n" + compatibility
        }
        row.setAccessibilityHelp(help)
        row.toolTip = help
        row.setAccessibilityRoleDescription("\(name) platform switch")
        launcher.setAccessibilityLabel("Open \(name)")
        launcher.setAccessibilityValue(value)
        launcher.setAccessibilityHelp(launchHelp)
        let launcherHints = [detail,compatibility].filter{!$0.isEmpty}.joined(separator:"\n")
        launcher.toolTip = launcherHints.isEmpty ? "Open \(name)" : launcherHints
        launcher.setAccessibilityRoleDescription("\(name) launcher")
        guard previous != value else{return}
        NSAccessibility.post(element:row,notification:.valueChanged)
        NSAccessibility.post(element:launcher,notification:.valueChanged)
        if announce {postProviderAnnouncement("\(name): \(value)",element:row)}
    }

    @objc func showAbout() {
        NSApp.orderFrontStandardAboutPanel(options: aboutPanelOptions(bundleInfo: Bundle.main.infoDictionary ?? [:]))
    }

    func setUpMainMenu() {
        let main = NSMenu()
        let appItem = NSMenuItem()
        main.addItem(appItem)
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "About TokenX", action: #selector(showAbout), keyEquivalent: "").target = self
        appMenu.addItem(withTitle: "Settings…", action:#selector(settingsView), keyEquivalent:",").target=self
        appMenu.addItem(withTitle: "Check for Updates…", action:#selector(openUpdates), keyEquivalent:"").target=self
        appMenu.addItem(NSMenuItem.separator())
        appMenu.addItem(withTitle: "Hide TokenX", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(withTitle: "Show All", action: #selector(NSApplication.unhideAllApplications(_:)), keyEquivalent: "")
        appMenu.addItem(NSMenuItem.separator())
        appMenu.addItem(withTitle: "Quit TokenX", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu
        let edit = NSMenuItem()
        main.addItem(edit)
        let menu = NSMenu(title: "Edit")
        menu.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        let redo = menu.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "z")
        redo.keyEquivalentModifierMask = [.command, .shift]
        menu.addItem(NSMenuItem.separator())
        menu.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        menu.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        menu.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        menu.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        edit.submenu = menu
        NSApp.mainMenu = main
    }

    func setUpStatusItem() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        statusItem?.button?.title = ""
        statusItem?.button?.image = statusBarTokenXImage()
        statusItem?.button?.imagePosition = .imageOnly
        statusItem?.button?.toolTip = "TokenX"
        statusItem?.button?.setAccessibilityLabel("TokenX")
        let menu = NSMenu()
        menu.autoenablesItems = false
        menu.delegate = self
        for (field, title, artwork, action) in [
            ("claudeEnabled", "Claude", "claude", #selector(toggleClaude)),
            ("codexEnabled", "Codex", "codex-menu", #selector(toggleCodex)),
            ("grokEnabled", "Grok", "grok", #selector(toggleGrok)),
            ("antigravityEnabled", "Antigravity", "antigravity", #selector(toggleAntigravity)),
            ("workbuddyEnabled", "WorkBuddy", "workbuddy-menu", #selector(toggleWorkBuddy))
        ] {
            let item = NSMenuItem(title: title, action: action, keyEquivalent: "")
            item.target = self
            if let active = bundledMenuArtwork(artwork),
               let inactive = bundledMenuArtwork(artwork, opacity: 0.52) {
                statusBridgeArtwork[field] = (active, inactive)
                item.image = inactive
            }
            statusBridgeItems[field] = item
            menu.addItem(item)
        }
        let placeholder = NSMenuItem(title: "Checking bridges…", action: nil, keyEquivalent: "")
        placeholder.isEnabled = false
        statusPlaceholder = placeholder
        menu.addItem(placeholder)
        menu.addItem(NSMenuItem.separator())
        let show = menu.addItem(withTitle: "Show TokenX", action: #selector(showWindow), keyEquivalent: "")
        show.target = self
        menu.addItem(NSMenuItem.separator())
        menu.addItem(withTitle: "Quit TokenX", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "")
        statusItem?.menu = menu
        updateStatusMenu()
    }

    func updateStatusMenu() {
        let connected = startupState == .ready && !backendExited && !terminating &&
            status["connected"] as? Bool == true
        let actionable = connected && !busy
        for (field, item) in statusBridgeItems {
            let service=String(field.dropLast(7)),allowed=serviceAllowed(service)
            let enabled = connected && serviceActive(service)
            item.isHidden = false
            item.isEnabled = actionable && canToggle(service)
            item.toolTip = !connected ? "Connect with your activation code first" : !allowed ? "Unavailable for this code" : serviceSelected(service) ? "Click to pause" : "Click to activate"
            if connected && (allowed || providerPhase(service)=="pending_restore") && !["active","paused"].contains(providerPhase(service)) {
                item.toolTip=[providerStatusText(service),providerDetailText(service)].filter{!$0.isEmpty}.joined(separator:"\n")
            }
            item.attributedTitle = NSAttributedString(string: item.title,
                attributes: [.foregroundColor: enabled ? NSColor.labelColor : NSColor.secondaryLabelColor])
            if let images = statusBridgeArtwork[field] {
                item.image = enabled ? images.active : images.inactive
            }
        }
        statusPlaceholder?.title = terminating ? "Stopping TokenX…" :
            startupState == .waiting ? "Checking bridges…" :
            backendExited || startupState == .failed ? "Bridge unavailable" :
            connected ? "No active bridges" : "Not connected"
        statusPlaceholder?.isHidden = connected && anyActive
    }

    func menuNeedsUpdate(_ menu: NSMenu) {
        if menu === statusItem?.menu { updateStatusMenu() }
    }

    func add(_ view: NSView, key: String, group: String, y: CGFloat, height: CGFloat = 34,
             x: CGFloat = 32, width: CGFloat = 336) {
        view.frame = NSRect(x: x, y: y, width: width, height: height)
        window.contentView?.addSubview(view)
        controls[key] = view
        groups[group, default: []].append(view)
    }

    func label(_ text: String, key: String, group: String, y: CGFloat, height: CGFloat = 34,
               x: CGFloat = 32, width: CGFloat = 336, size: CGFloat = 14) {
        let field = NativeLabel(wrappingLabelWithString: text)
        field.font = .systemFont(ofSize: size)
        add(field, key: key, group: group, y: y, height: height, x: x, width: width)
    }

    func button(_ title: String, key: String, group: String, y: CGFloat,
                action: Selector, x: CGFloat = 32, width: CGFloat = 336, height: CGFloat = 34) {
        let button = NativeButton(frame: .zero)
        button.title = title
        button.target = self
        button.action = action
        button.setButtonType(.momentaryPushIn)
        button.setAccessibilityRole(.button)
        button.owner = self
        button.key = key
        button.setAccessibilityLabel(title)
        button.toolTip = title
        if ["connect", "login", "disconnect"].contains(key) {
            let actionTitle = key == "disconnect" ? "Disconnect" :
                key == "login" ? "Connect with activation code" : "Connect"
            button.toolTip = actionTitle
            button.setAccessibilityHelp(actionTitle)
        }
        button.isBordered = false
        button.focusRingType = .none
        button.font = .systemFont(ofSize: 14)
        if key.hasSuffix("Launch") || ["connect","login","disconnect"].contains(key) {
            button.wantsLayer = true
            button.layer?.shadowColor = NativeColors.rgb(key.hasSuffix("Launch") || NativeColors.dark ? 0x58a6ff:0x22c55e).cgColor
            button.layer?.shadowOffset = .zero
            button.layer?.shadowRadius = 10
            button.layer?.shadowOpacity = 0
        }
        add(button, key: key, group: group, y: y, height: height, x: x, width: width)
        if key.hasSuffix("Launch") || ["connect","login","disconnect"].contains(key) {button.layer?.shadowPath=CGPath(roundedRect:button.bounds,cornerWidth:key.hasSuffix("Launch") || key=="disconnect" ? 8:10,cornerHeight:key.hasSuffix("Launch") || key=="disconnect" ? 8:10,transform:nil)}
    }

    func checkbox(_ title: String, key: String, group: String, y: CGFloat, height: CGFloat, action: Selector) {
        let button = NativeButton(frame: .zero)
        button.cell = NativeCheckboxCell(textCell: title)
        button.title = title
        button.target = self
        button.action = action
        button.setButtonType(.switch)
        button.setAccessibilityRole(.checkBox)
        button.owner = self
        button.key = key
        button.setAccessibilityLabel(title)
        button.focusRingType = .none
        button.font = .systemFont(ofSize: 14)
        add(button, key: key, group: group, y: y, height: height)
    }

    @discardableResult func createWindow() -> Bool {
        if let url=Bundle.main.url(forResource:"native-messages",withExtension:"json"),
           let data=try? Data(contentsOf:url),let messages=try? JSONSerialization.jsonObject(with:data) as? [String:String] {launchMessages=messages}
        NSApp.appearance=NSAppearance(named:.darkAqua)
        for name in ["tokenx-wordmark","claude","codex","grok","antigravity","workbuddy","theme-sun","theme-moon"] {
            guard let url = Bundle.main.url(forResource: name, withExtension: "png"),
                  let image = NSImage(contentsOf: url) else {
                showError("The app is missing its \(name) artwork.")
                return false
            }
            artwork[name] = image
        }
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 400, height: 550),
                          styleMask: [.titled, .closable, .miniaturizable],
                          backing: .buffered, defer: false)
        window.title = "TokenX"
        window.isOpaque=true
        window.backgroundColor=NativeColors.current.background
        window.delegate = self
        window.isReleasedWhenClosed = false
        let content = FlippedView(frame: NSRect(x: 0, y: 0, width: 400, height: 550))
        content.owner = self
        window.contentView = content
        for kind in ["connected"] {
            let decoration=DecorationView();decoration.owner=self;decoration.kind=kind
            add(decoration,key:kind+"Decoration",group:kind,y:0,height:550,x:0,width:400)
        }
        window.center()
        button("Messages",key:"inbox",group:"all",y:29,action:#selector(openInbox),x:309,width:29,height:29)
        button("App updates",key:"update",group:"all",y:29,action:#selector(openUpdates),x:343,width:29,height:29)
        label("Starting TokenX…",key:"startingTitle",group:"starting",y:241,height:20,size:14)
        (controls["startingTitle"] as? NativeLabel)?.alignment = .center
        label("Restoring your saved connection.",key:"startingDetail",group:"starting",y:269,height:18,size:12)
        (controls["startingDetail"] as? NativeLabel)?.alignment = .center
        label("Activation code",key:"tokenLabel",group:"idle",y:235.5,height:16,x:60,width:280,size:13)
        (controls["tokenLabel"] as? NativeLabel)?.alignment = .center
        (controls["tokenLabel"] as? NativeLabel)?.font = .systemFont(ofSize:13,weight:.semibold)
        let token = NSSecureTextField()
        token.placeholderString = "Paste your TokenX code"
        token.setAccessibilityLabel("Activation code")
        token.isBordered = false
        token.drawsBackground = false
        token.focusRingType = .none
        token.font = NSFont(name:"Menlo-Regular",size:13) ?? .monospacedSystemFont(ofSize:13,weight:.regular)
        token.delegate = self
        add(token,key:"token",group:"idle",y:272,height:19,x:74,width:252)
        button("Connect",key:"login",group:"idle",y:475,action:#selector(login),x:60,width:280,height:44)
        button("Disconnect",key:"disconnect",group:"connected",y:475,action:#selector(disconnect),x:60,width:280,height:44)
        for (index,name,action,launch) in [(0,"codex",#selector(toggleCodex),#selector(openCodex)),(1,"claude",#selector(toggleClaude),#selector(openClaude)),(2,"grok",#selector(toggleGrok),#selector(openGrok)),(3,"antigravity",#selector(toggleAntigravity),#selector(openAntigravity)),(4,"workbuddy",#selector(toggleWorkBuddy),#selector(openWorkBuddy))] {
            checkbox(name == "workbuddy" ? "WorkBuddy" : name.capitalized,key:name,group:"connected",y:90+CGFloat(index)*46,height:36,action:action)
            controls[name]?.frame.origin.x=57;controls[name]?.frame.size.width=286
            button("Open \(name == "workbuddy" ? "WorkBuddy" : name.capitalized)",key:name+"Launch",group:"connected",y:92+CGFloat(index)*46,action:launch,x:57,width:32,height:32)
        }
        label("Today’s usage",key:"usageLabel",group:"connected",y:334,height:15,x:57,width:150,size:12)
        label("Waiting for report",key:"usageSync",group:"connected",y:335,height:12,x:205,width:138,size:9)
        (controls["usageSync"] as? NativeLabel)?.alignment = .right
        label("—",key:"usageValue",group:"connected",y:355,height:27,x:57,width:286,size:21)
        label("No report yet",key:"usageRemaining",group:"connected",y:400,height:15,x:57,width:150,size:10)
        label("",key:"usageReset",group:"connected",y:400,height:15,x:194,width:149,size:10)
        (controls["usageReset"] as? NativeLabel)?.alignment = .right
        label("Expires on",key:"expiryLabel",group:"connected",y:433,height:16,x:57,width:70,size:10)
        label("—",key:"expiry",group:"connected",y:432,height:17,x:131,width:212,size:11)
        (controls["expiry"] as? NativeLabel)?.alignment = .right
        for key in providerKeys {
            let title = (launchMessages["provider_restore_action"] ?? "Retry restoring {app} settings")
                .replacingOccurrences(of:"{app}",with:providerName(key))
            button(title, key:key+"Restore", group:"restore", y:60, action:#selector(retryRestore(_:)), height:22)
        }
        label("Settings", key: "settingsTitle", group: "settings", y: 70, height: 32, width: 260, size: 18)
        button("Toggle light/dark mode",key:"theme",group:"settings",y:70,action:#selector(toggleTheme),x:336,width:32,height:32)
        (controls["settingsTitle"] as? NativeLabel)?.font = .systemFont(ofSize: 18, weight: .bold)
        checkbox("Start at login", key: "startup", group: "settings", y: 118, height: 88, action: #selector(saveStartup))
        label("Start TokenX when you sign in to your computer.", key: "startupHelp", group: "settings", y: 156, height: 34, x: 48, width: 268, size: 12)
        checkbox("Close to system tray", key: "tray", group: "settings", y: 218, height: 88, action: #selector(saveTray))
        label("Keep bridges running when the window is closed.", key: "trayHelp", group: "settings", y: 256, height: 34, x: 48, width: 268, size: 12)
        label("", key: "notice", group: "all", y: 373, height: 42, size: 12)
        button("Done", key: "done", group: "settings", y: 372, action: #selector(done), width: 336, height: 38)
        (controls["done"] as? NSButton)?.keyEquivalent = "\u{1b}"
        button("Quit TokenX", key: "quit", group: "settings", y: 418, action: #selector(NSApplication.terminate(_:)), x: 144, width: 112, height: 24)
        (controls["quit"] as? NSButton)?.target = NSApp
        window.contentView?.addSubview(ticker)
        ticker.frameTick = { [weak self] in
            guard let self else{return};for name in ["claude","codex","grok","antigravity","workbuddy","deviceDecoration"] {self.controls[name]?.needsDisplay=true}
        }
        NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(syncAnimation), name: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil)
        render()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        window.makeFirstResponder(nil)
        ticker.sync()
        return true
    }

    func startServer() {
        guard let resources = Bundle.main.resourceURL else { showError("The app bundle has no resources."); return }
        #if arch(arm64)
        let binary = "tokenx-arm64"
        #else
        let binary = "tokenx-x64"
        #endif
        let process = Process()
        process.executableURL = resources.appendingPathComponent("bin/\(binary)")
        process.arguments = ["--no-open"]
        var environment = ProcessInfo.processInfo.environment
        environment["TOKENX_APP_PATH"] = Bundle.main.bundleURL.path
        environment["TOKENX_CONTROL_TOKEN"] = controlToken
        process.environment = environment
        let input = Pipe()
        process.standardInput = input
        serverInput = input
        process.terminationHandler = { [weak self] process in
            DispatchQueue.main.async {
                self?.serverDidTerminate(process)
            }
        }
        do { try process.run(); serverProcess = process }
        catch {failStartup("TokenX could not start its local bridge: \(error.localizedDescription)")}
    }

    func serverDidTerminate(_ process:Process) {
        let reason=process.terminationReason == .uncaughtSignal ? "signal":"exit status"
        // NSLog persists the launcher-side outcome in the macOS log, including
        // signals that may not have reached the child's own cleanup logger.
        NSLog("TokenX bridge ended: %@ %d; requestedQuit=%@",reason,process.terminationStatus,terminating ? "true":"false")
        if terminating {
            completeRequestedTermination()
            return
        }
        if installRequested {serverProcess=nil;NSApp.terminate(nil);return}
        backendExited=true
        stateRevision &+= 1
        refreshing=false
        failStartup("The native bridge stopped unexpectedly (\(reason) \(process.terminationStatus)). Quit and reopen TokenX.")
        showWindow()
    }

    func completeRequestedTermination() {NSApp.reply(toApplicationShouldTerminate:true)}

    func request(_ path: String, body: [String: Any]? = nil,
                 completion: @escaping ([String: Any]?, String?) -> Void) {
        guard serverProcess?.isRunning == true else { completion(nil, "The native bridge is not running."); return }
        guard let url = URL(string: "http://127.0.0.1:\(UI_PORT)\(path)") else { completion(nil, "Invalid local URL."); return }
        var request = URLRequest(url: url)
        if body == nil {request.timeoutInterval = startupState == .waiting ? 1:10}
        request.setValue("Bearer \(controlToken)", forHTTPHeaderField: "Authorization")
        if let body {
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            do { request.httpBody = try JSONSerialization.data(withJSONObject: body) }
            catch { completion(nil, error.localizedDescription); return }
        }
        localSession.dataTask(with: request) { data, response, error in
            var result: [String: Any]?
            var message = error?.localizedDescription
            if message == nil,
               (response as? HTTPURLResponse)?.value(forHTTPHeaderField: "X-TokenX-Native") != "1" {
                message = "The native bridge is unavailable. Another app may be using its ports."
            }
            if let data, message == nil {
                do {
                    result = try JSONSerialization.jsonObject(with: data) as? [String: Any]
                    if result == nil { message = "The native bridge returned an invalid response." }
                } catch { message = error.localizedDescription }
                if let response = response as? HTTPURLResponse, response.statusCode != 200 {
                    let code = result?["error"] as? String ?? "Native bridge error \(response.statusCode)."
                    let names = ["/api/claude/open":"Claude","/api/codex/open":"Codex","/api/grok/open":"Grok","/api/antigravity/open":"Antigravity","/api/workbuddy/open":"WorkBuddy"]
                    if let name=names[path] {message=(self.launchMessages[code] ?? self.launchMessages["launch_failed"] ?? "Could not open {app}.").replacingOccurrences(of:"{app}",with:name)} else {message=code}
                }
            }
            let finalResult = message == nil || body != nil ? result : nil
            let finalMessage = message
            DispatchQueue.main.async { completion(finalResult, finalMessage) }
        }.resume()
    }

    func refresh() {
        guard !refreshing, !terminating, !busy, !backendExited else { return }
        refreshing = true
        let revision = stateRevision
        request("/api/status") { [weak self] value, error in
            guard let self else { return }
            guard revision == self.stateRevision,!self.terminating,!self.backendExited else { self.refreshing = false; return }
            if let value {
                if value["ready"] as? Bool == false {
                    self.refreshing=false
                    self.render()
                    return
                }
                guard let connected=value["connected"] as? Bool else {
                    self.refreshing=false
                    self.handleRefreshFailure("The native bridge returned an incomplete startup status.")
                    return
                }
                let firstReady=self.startupState != .ready
                let previousView=self.currentView
                self.startupState = .ready
                self.stopStartupTimers()
                let oldID=(self.status["inbox"] as? [String:Any])?["licenseId"] as? String
                let newID=(value["inbox"] as? [String:Any])?["licenseId"] as? String
                if (self.status["connected"] as? Bool) != connected || oldID != newID {
                    self.clearProviderFeedback()
                    self.disconnectFailed=false
                    self.tokenInvalid=false
                    (self.controls["token"] as? NSSecureTextField)?.stringValue=""
                }
                if !connected || oldID != newID {
                    self.inboxMessages=[];self.inboxBefore=nil;self.selectedMessage=nil
                    if self.dialogKind=="inbox" {self.closeDialog()}
                }
                self.status = value
                if firstReady || self.notice == self.lastRefreshFailure {self.notice=""}
                self.lastStartupFailure=nil;self.lastRefreshFailure=nil
                if firstReady {self.currentView=connected ? "connected":"idle"}
                else if self.currentView != "settings",connected {self.currentView="connected"}
                else if self.currentView == "connected",!connected {self.currentView="idle"}
                if !connected && (firstReady || previousView=="connected"),let code=value["authError"] as? String,!code.isEmpty {
                    self.notice=self.activationError(code);self.tokenInvalid=true
                }
                self.render()
            } else {
                self.refreshing=false
                self.handleRefreshFailure(error ?? "The native bridge did not return a status.")
                return
            }
            self.request("/api/settings") { [weak self] value, error in
                guard let self else { return }
                self.refreshing = false
                guard revision == self.stateRevision,!self.terminating,!self.backendExited else { return }
                if let value {
                    self.settings = value
                    self.closeToTray = value["closeToTray"] as? Bool ?? true
                    if !self.startupHandled {
                        self.startupHandled = true
                        if ProcessInfo.processInfo.arguments.contains("--startup"), self.closeToTray {
                            self.window.orderOut(nil)
                            self.ticker.sync()
                        }
                    }
                }
                self.render()
            }
        }
    }

    func handleRefreshFailure(_ message:String) {
        guard !terminating,!backendExited else{return}
        if startupState == .waiting {
            lastStartupFailure=message
            // A spawned child has not necessarily bound its local HTTP port yet.
            // Keep the neutral first frame until a ready status or the deadline.
            render()
            return
        }
        if startupState == .ready {lastRefreshFailure=message;notice=message;render()}
    }

    func canToggle(_ key:String) -> Bool {
        if let action=providerActions[key] {
            return action.path.hasPrefix("/api/toggle-") && providerPhase(key)=="preparing" && serviceAllowed(key)
        }
        return providerPhase(key)=="pending_restore" || (status["connected"] as? Bool == true && serviceAllowed(key))
    }

    func applyProviderReply(_ reply:[String:Any]) {
        let incoming=reply["providers"] as? [String:Any] ?? [:]
        var rows=status["providers"] as? [String:Any] ?? [:]
        for key in providerKeys {
            if let row=incoming[key] as? [String:Any] {
                let old=number(providerState(key)["revision"]) ?? 0
                if (number(row["revision"]) ?? 0) < old {continue}
                rows[key]=row
            }
            if let enabled=reply[key+"Enabled"] as? Bool {status[key+"Enabled"]=enabled}
            let effective=key=="codex" ? "effectiveActive":key+"EffectiveActive"
            if let active=reply[effective] as? Bool {status[effective]=active}
            if key=="workbuddy",let compatibility=reply["workbuddyCompatibility"] { status["workbuddyCompatibility"]=compatibility }
        }
        if !rows.isEmpty {status["providers"]=rows}
    }

    // Preparing one bridge must not disable the other switches. A cancel
    // supersedes the long-running POST, even if the first reply arrives last.
    func providerAction(_ key:String) {
        guard canToggle(key) else{return}
        let phase=providerPhase(key)
        let path=(phase=="preparing" ? "/api/cancel-":"/api/toggle-")+key
        let actionID=UUID()
        providerActions[key]=(actionID,path)
        providerLaunchStatus.removeValue(forKey:key)
        providerLaunchRevision.removeValue(forKey:key)
        providerToggleError.removeValue(forKey:key)
        stateRevision &+= 1
        notice=""
        render()
        request(path,body:[:]) { [weak self] value,error in
            guard let self,!self.terminating,!self.backendExited,self.providerActions[key]?.id==actionID else{return}
            self.stateRevision &+= 1
            self.providerActions.removeValue(forKey:key)
            if let value {self.applyProviderReply(value)}
            if let error {
                self.setProviderToggleError(key,self.toggleFailureLabel(key,error))
                if self.currentView != "connected" {self.notice="Could not restore \(self.providerName(key)) settings. Please try again."}
            }
            self.render()
            if ["idle","token"].contains(self.currentView) {
                self.window.makeFirstResponder(self.controls[self.pendingRecovery.map{$0+"Restore"} ?? "token"])
            }
            self.refresh()
        }
    }

    @objc func retryRestore(_ sender: NativeButton) {
        let key=String(sender.key.dropLast("Restore".count))
        guard ["idle","token"].contains(currentView), providerPhase(key)=="pending_restore" else{return}
        action("/api/toggle-"+key)
    }

    func action(_ path: String, _ body: [String: Any] = [:]) {
        guard !busy, !terminating,startupState == .ready else { return }
        if let key=toggleProvider(path) {providerAction(key);return}
        if path == "/api/token-login" && pendingRecovery != nil {return}
        if path == "/api/disconnect" {disconnectFailed=false}
        let launchProvider=["/api/claude/open":"claude","/api/codex/open":"codex","/api/grok/open":"grok","/api/antigravity/open":"antigravity","/api/workbuddy/open":"workbuddy"][path]
        if let launchProvider, !canLaunch(launchProvider) {return}
        busy = true
        activePath=path
        if path == "/api/token-login" {tokenInvalid=false}
        if let provider=launchProvider {
            providerToggleError.removeValue(forKey:provider)
            controls[provider]?.needsDisplay=true;controls[provider+"Launch"]?.needsDisplay=true
        }
        let launchKey=launchProvider.map{$0+"Launch"}
        if let launchKey {(controls[launchKey] as? NativeButton)?.failed=false}
        if let launchProvider {setProviderLaunchStatus(launchProvider,.opening)}
        stateRevision &+= 1
        actionFocus = window.firstResponder
        if let field = controls.values.first(where: {
            ($0 as? NSTextField)?.currentEditor() === window.firstResponder
        }) { actionFocus = field }
        notice = launchProvider == nil ? "Working...":""
        render()
        request(path, body: body) { [weak self] value, error in
            guard let self else { return }
            guard !self.terminating,!self.backendExited,self.startupState == .ready else{return}
            self.busy = false
            self.activePath=nil
            self.notice = launchProvider == nil ? (error.map {path=="/api/token-login" ? self.activationError($0):$0} ?? "") : ""
            if let value {self.applyProviderReply(value)}
            if let launchKey {(self.controls[launchKey] as? NativeButton)?.failed=error != nil}
            if let launchProvider,error != nil {
                let code = value?["error"] as? String ?? ""
                var failure = ProviderLaunchStatus.failed
                if launchProvider == "grok" && code == "grok_build_unreviewed" {
                    failure = .unsupportedVersion
                } else if launchProvider == "workbuddy",
                          ["workbuddy_install_pending","workbuddy_not_installed","workbuddy_custom_models_unavailable","workbuddy_model_format"].contains(code) {
                    failure = .workBuddyIssue(String(code.dropFirst("workbuddy_".count)))
                }
                self.setProviderLaunchStatus(launchProvider,failure,clearAfter:6)
            }
            if path=="/api/disconnect",error != nil {self.disconnectFailed=true;self.notice=""}
            if path=="/api/token-login", error != nil {self.tokenInvalid=true;self.actionFocus=self.controls["token"]}
            if let value, error == nil {
                switch path {
                case "/api/start":
                    if let code = value["user_code"] as? String, let device = value["device_code"] as? String {
                        self.deviceCode = device
                        self.verificationURL = value["verification_uri"] as? String ?? ""
                        (self.controls["browser"] as? NSButton)?.title = self.verificationURL
                        self.setLabel("code", code)
                        self.currentView = "device"
                        self.pollInterval = max(1, value["interval"] as? Double ?? 5)
                        self.nextPoll = Date().addingTimeInterval(self.pollInterval)
                        self.expires = Date().addingTimeInterval(value["expires_in"] as? Double ?? 900)
                        self.openGitHub()
                        self.actionFocus = self.controls["copy"]
                    } else { self.notice = "GitHub did not return a device code." }
                case "/api/token-login", "/api/poll":
                    if value["ok"] as? Bool == true {
                        self.tokenInvalid=false
                        self.deviceCode = ""
                        (self.controls["token"] as? NSSecureTextField)?.stringValue = ""
                        self.status["connected"] = true
                        self.currentView = "connected"
                        self.actionFocus = self.controls["codex"]
                        self.refresh()
                    } else if value["pending"] as? Bool == true {
                        let reason = value["error"] as? String ?? ""
                        if reason == "slow_down" { self.pollInterval += 5 }
                        else if reason != "authorization_pending", !reason.isEmpty {
                            self.deviceCode = ""
                            self.notice = "GitHub authorization: \(reason)"
                        }
                        self.nextPoll = Date().addingTimeInterval(self.pollInterval)
                    } else {
                        self.notice = self.activationError(value["reason"] as? String ?? value["error"] as? String ?? "verification_unavailable")
                        if path=="/api/token-login" {self.tokenInvalid=true;self.actionFocus=self.controls["token"]}
                    }
                case "/api/settings":
                    self.settings = value
                    self.closeToTray = value["closeToTray"] as? Bool ?? self.closeToTray
                    self.notice = "Settings saved."
                case "/api/codex/open", "/api/claude/open", "/api/grok/open", "/api/antigravity/open", "/api/workbuddy/open":
                    if let launchProvider {self.setProviderLaunchStatus(launchProvider,nil)}
                    self.refresh()
                case "/api/disconnect":
                    self.clearProviderFeedback()
                    self.currentView = "idle"
                    self.actionFocus = self.controls[self.pendingRecovery.map{$0+"Restore"} ?? "token"]
                    self.status["connected"] = false
                    self.inboxMessages=[];self.selectedMessage=nil;self.inboxBefore=nil
                    if self.dialogKind=="inbox" {self.closeDialog()}
                    self.refresh()
                case "/api/appearance": self.status["appearance"] = value["appearance"]
                default: self.refresh()
                }
                if value["restartRequired"] as? Bool == true && value["providers"] == nil {
                    if let provider=launchProvider {self.setProviderLaunchStatus(provider,.restartRequired,clearAfter:10)}
                }
            }
            self.render()
            if let focus = self.actionFocus as? NSView, !focus.isHidden {
                self.window.makeFirstResponder(focus)
            }
            if self.tokenInvalid { (self.controls["token"] as? NSSecureTextField)?.selectText(nil) }
            if error != nil { self.refresh() }
        }
    }

    func setLabel(_ key: String, _ value: String) {
        guard let label = controls[key] as? NativeLabel else { return }
        if label.stringValue != value {
            label.stringValue = value
            label.toolTip = value
            NSAccessibility.post(element: label, notification: .valueChanged)
        }
    }

    var usageValues: (CGFloat, CGFloat)? {
        let quota=status["quota"] as? [String:Any] ?? [:],usage=status["usage"] as? [String:Any] ?? [:]
        let credit=quota["mode"] as? String == "credits"
        guard let used=number(credit ? quota["usedCredits"]:usage["usedSeconds"]),let total=number(credit ? quota["creditLimit"]:usage["limitSeconds"]),total>0 else{return nil}
        return (CGFloat(used),CGFloat(total))
    }

    func textHeight(_ text:String,width:CGFloat,line:CGFloat)->CGFloat {
        let paragraph=NSMutableParagraphStyle();paragraph.minimumLineHeight=line;paragraph.maximumLineHeight=line;paragraph.lineBreakMode = .byWordWrapping
        let height=(text as NSString).boundingRect(with:NSSize(width:width,height:1000),options:[.usesLineFragmentOrigin,.usesFontLeading],attributes:[.font:NSFont.systemFont(ofSize:12),.paragraphStyle:paragraph]).height
        return max(line,ceil(height/line)*line)
    }
    var tokenErrorHeight:CGFloat {pendingRecovery == nil && ["token","idle"].contains(currentView) && tokenInvalid && !notice.isEmpty ? 20+textHeight(notice,width:236,line:18):0}
    var tokenShift:CGFloat {tokenErrorHeight>0 ? (tokenErrorHeight+10)/2:0}
    var tokenErrorFrame:NSRect {NSRect(x:60,y:310.5-tokenShift,width:280,height:tokenErrorHeight)}

    func drawArtwork(_ key: String, in rect: NSRect, tint: NSColor? = nil) {
        guard let image = artwork[key] else { return }
        if let tint {
            let colored = NSImage(size: rect.size, flipped: true) { box in
                image.draw(in: box, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
                tint.setFill()
                box.fill(using: .sourceIn)
                return true
            }
            colored.draw(in: rect, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
        } else {
            image.draw(in: rect, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
        }
    }

    func controlTextDidChange(_ notification: Notification) {
        guard notification.object as? NSSecureTextField === controls["token"], !busy else { return }
        notice = ""
        tokenInvalid = false
        render()
    }

    func controlTextDidBeginEditing(_ notification: Notification) { window.contentView?.needsDisplay = true }
    func controlTextDidEndEditing(_ notification: Notification) { window.contentView?.needsDisplay = true }

    func clearProviderFeedback() {
        providerActions.removeAll()
        providerLaunchStatus.removeAll()
        providerToggleError.removeAll()
        providerLaunchRevision.removeAll()
        providerAccessibilityState.removeAll()
        for case let button as NativeButton in controls.values {button.failed=false}
    }
    func canLaunch(_ name:String)->Bool {
        let field=name=="codex" ? "desktopLaunchSupported":name+"DesktopLaunchSupported"
        return providerActions[name] == nil && serviceActive(name) && status[field] as? Bool == true
    }
    func serviceAllowed(_ name:String)->Bool {
        guard let services=status["services"] as? [String:Any] else{return name=="codex"}
        return services[name] as? Bool == true
    }
    func serviceSelected(_ name:String)->Bool {serviceAllowed(name) && providerActive(name)}
    var exhausted:Bool {
        let q=status["quota"] as? [String:Any] ?? [:],u=status["usage"] as? [String:Any] ?? [:]
        return q["mode"] as? String == "credits" ? q["exhausted"] as? Bool == true || (q["remainingCredits"] as? NSNumber)?.doubleValue == 0 : u["quotaExhausted"] as? Bool == true || status["pauseReason"] as? String == "daily_limit_reached"
    }
    func serviceActive(_ name:String)->Bool {
        guard status["connected"] as? Bool == true else{return false}
        let quota=status["quota"] as? [String:Any] ?? [:]
        let activeField=name=="codex" ? "effectiveActive":name+"EffectiveActive"
        return serviceSelected(name) && status["verified"] as? Bool == true && !exhausted &&
          quota["accountingBlocked"] as? Bool != true && status[activeField] as? Bool == true
    }
    var anyActive:Bool {["codex","claude","grok","antigravity","workbuddy"].contains{serviceActive($0)}}
    func serviceState(_ name:String)->String {
        guard serviceAllowed(name) else{return "Unavailable"}
        guard serviceSelected(name) else{return "Paused"}
        if serviceActive(name){return "Active"}
        let credit=(status["quota"] as? [String:Any])?["mode"] as? String == "credits"
        if exhausted{return credit ? "Credit limit reached":"Daily limit reached"}
        if credit,(status["quota"] as? [String:Any])?["accountingBlocked"] as? Bool == true{return "Usage unavailable"}
        return deviceIssue()?.label ?? "Verification paused"
    }
    func number(_ value:Any?)->Double? {
        guard let value=value as? NSNumber,CFGetTypeID(value) != CFBooleanGetTypeID(),value.doubleValue.isFinite,value.doubleValue>=0 else{return nil}
        return value.doubleValue
    }
    func duration(_ value:Any?)->String {
        guard let seconds=number(value) else{return "—"}
        let minutes=Int(seconds/60),hours=minutes/60
        if hours==0{return seconds>0 && minutes==0 ? "< 1 min":"\(minutes) min"}
        return String(format:"%02d hr",hours)+(minutes%60>0 ? String(format:" %02d min",minutes%60):"")
    }
    func credits(_ value:Any?)->String {
        guard let value=number(value) else{return "—"}
        if value>0 && value<0.01{return "< 0.01"}
        let f=NumberFormatter();f.locale=Locale(identifier:"en_US");f.numberStyle = .decimal;f.maximumFractionDigits=2
        return f.string(from:NSNumber(value:value)) ?? "—"
    }
    func beijingDate(_ value:Any?)->String {
        guard let seconds=number(value),seconds<8640000000000 else{return "—"}
        let formatter=DateFormatter();formatter.timeZone=TimeZone(secondsFromGMT:28800);formatter.locale=Locale(identifier:"en_US_POSIX");formatter.dateFormat="yyyy-MM-dd HH:mm"
        return formatter.string(from:Date(timeIntervalSince1970:seconds))+" · UTC+8"
    }

    func render() {
        let changedView=renderedView != currentView
        renderedView=currentView
        let appearance=status["appearance"] as? String ?? "dark"
        NSApp.appearance=appearance == "light" ? NSAppearance(named:.aqua):appearance == "system" ? nil:NSAppearance(named:.darkAqua)
        let colors=NativeColors.current
        window.backgroundColor=colors.background
        controls["tokenLabel"]?.frame.origin.y=235.5-tokenShift
        controls["token"]?.frame.origin.y=272-tokenShift
        controls["login"]?.frame.origin.y=475
        for (group,views) in groups {
            let visible=group=="all" || group==currentView || group=="idle" && currentView=="token"
            for view in views {
                view.isHidden = !visible
                if let button=view as? NSButton {button.isEnabled = !busy && startupState == .ready && !terminating}
                if let field=view as? NativeLabel {field.textColor=colors.muted}
                view.needsDisplay=true
            }
        }
        let token=controls["token"] as? NSSecureTextField
        token?.isEnabled = !busy && pendingRecovery == nil
        token?.textColor=colors.text
        token?.placeholderAttributedString=NSAttributedString(string:"Paste your TokenX code",attributes:[.font:token?.font ?? .monospacedSystemFont(ofSize:13,weight:.regular),.foregroundColor:colors.muted.withAlphaComponent(0.6)])
        (controls["tokenLabel"] as? NativeLabel)?.textColor=colors.text
        (controls["login"] as? NSButton)?.isEnabled = !busy && pendingRecovery == nil && !(token?.stringValue.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty ?? true)
        (controls["login"] as? NSButton)?.title=busy && activePath=="/api/token-login" ? "Verifying…":"Connect"
        controls["login"]?.alphaValue=(controls["login"] as? NSButton)?.isEnabled == true ? 1:0.45
        var restoreY: CGFloat = 104
        for name in providerKeys {
            if let retry=controls[name+"Restore"] as? NativeButton,pendingRecovery != nil,providerPhase(name)=="pending_restore" {
                retry.isHidden=false
                retry.isEnabled = !busy && !terminating && startupState == .ready && canToggle(name)
                retry.frame.origin.y=restoreY
                restoreY += 24
            }
            let toggle=controls[name] as? NativeButton
            toggle?.confirmState(serviceSelected(name),animated:!changedView)
            toggle?.isEnabled = !busy && !terminating && startupState == .ready && canToggle(name)
            if !serviceAllowed(name) {
                providerLaunchStatus.removeValue(forKey:name)
                providerToggleError.removeValue(forKey:name)
                providerLaunchRevision.removeValue(forKey:name)
                (controls[name+"Launch"] as? NativeButton)?.failed=false
            }
            updateProviderAccessibility(name,announce:!changedView && currentView=="connected")
            let launch=controls[name+"Launch"] as? NativeButton
            launch?.isEnabled = !busy && !terminating && startupState == .ready && canLaunch(name)
            launch?.alphaValue=serviceAllowed(name) ? (busy && activePath=="/api/\(name)/open" ? 0.65:1):0.49
            if launch?.isEnabled != true || !serviceSelected(name){launch?.setHover(false)}
            launch?.failed=providerLaunchStatus[name]?.isFailure == true
        }
        for (key,field) in [("startup","startAtLogin"),("tray","closeToTray")] {
            (controls[key] as? NSButton)?.state=settings[field] as? Bool == true ? .on:.off
        }
        let u=status["usage"] as? [String:Any] ?? [:],q=status["quota"] as? [String:Any] ?? [:]
        let credit=q["mode"] as? String == "credits",limited=usageValues != nil
        setLabel("usageLabel",credit ? "AI credits":"Today’s usage")
        let used=credit ? credits(q["usedCredits"]):u["tracked"] as? Bool == true ? duration(u["usedSeconds"]):"—"
        let limit=credit ? "/ "+credits(q["creditLimit"])+" credits":u["policyPending"] as? Bool == true ? "/ Syncing time allowance":limited ? "/ "+duration(u["limitSeconds"]):u.isEmpty ? "/ Usage unavailable":"/ No daily limit"
        let amount=NSMutableAttributedString(string:used,attributes:[.font:NSFont.monospacedDigitSystemFont(ofSize:21,weight:.medium),.foregroundColor:anyActive ? colors.text:colors.muted,.kern:-0.45])
        amount.append(NSAttributedString(string:"  "+limit,attributes:[.font:NSFont.systemFont(ofSize:12),.foregroundColor:colors.muted]))
        (controls["usageValue"] as? NativeLabel)?.richText=amount
        var remaining:String
        if credit {remaining=q["accountingBlocked"] as? Bool == true || q["syncError"] as? String != nil ? "—":credits(q["remainingCredits"])+" remaining"}
        else {remaining=u["policyPending"] as? Bool == true ? "Verifying time allowance":u["tracked"] as? Bool != true ? "No report yet":limited ? (u["syncError"] as? String != nil && !anyActive ? "—":duration(u["remainingSeconds"])+" remaining"):"No daily cap"}
        setLabel("usageRemaining",remaining)
        (controls["usageRemaining"] as? NativeLabel)?.textColor=anyActive ? colors.accent:colors.muted
        setLabel("usageReset",!credit && limited ? "Resets "+(u["resetTime"] as? String ?? "00:00")+" · UTC+8":"")
        let enabled=["codex","claude","grok","antigravity","workbuddy"].contains{serviceSelected($0)}
        let ago=number((credit ? q:u)["lastSyncedAgoSeconds"])
        let diagnostics=status[credit ? "aiCreditDiagnostics":"usageDiagnostics"] as? [String:Any] ?? [:]
        let syncError=(credit ? q:u)["syncError"] as? String ?? diagnostics["lastError"] as? String
        let sync = !enabled ? (credit ? "Paused":"Paused · not counting") : syncError != nil ? "Sync unavailable":
          credit && (number(diagnostics["pendingRequests"]) ?? 0)>0 ? "Syncing usage" : ago == nil ? "Waiting for report":ago!<60 ? "Synced just now":"Synced \(Int(ago!/60)) min ago"
        let storage=syncError == nil && anyActive ? nil : deviceIssue()
        setLabel("usageSync",storage?.label ?? sync)
        controls["usageSync"]?.toolTip=storage?.detail ?? sync
        setLabel("expiry",status["licenseExpiresAt"] is NSNull ? "No expiration":beijingDate(status["licenseExpiresAt"]))
        (controls["expiry"] as? NativeLabel)?.textColor=anyActive ? colors.text:colors.muted

        var message=notice
        if pendingRecovery != nil {
            controls["notice"]?.frame=NSRect(x:32,y:68,width:336,height:32)
            if message.isEmpty {message=launchMessages["provider_restore_hint"] ?? ""}
        }else if currentView=="connected" {
            message=disconnectFailed ? (launchMessages["disconnect_failed"] ?? "Could not disconnect."):""
            controls["notice"]?.frame=NSRect(x:32,y:526,width:336,height:19)
        }else if ["idle","token"].contains(currentView) {
            controls["notice"]?.frame=NSRect(x:92,y:tokenErrorFrame.minY+10,width:236,height:max(0,tokenErrorHeight-20))
            if !tokenInvalid {message=""}
        }else if currentView=="settings" {
            controls["notice"]?.frame=NSRect(x:32,y:320,width:336,height:36)
        }else {controls["notice"]?.frame=NSRect(x:32,y:335,width:336,height:60)}
        setLabel("notice",message)
        (controls["notice"] as? NativeLabel)?.alignment = pendingRecovery != nil || currentView=="connected" ? .center : .left
        (controls["notice"] as? NativeLabel)?.fixedLineHeight=["idle","token"].contains(currentView) ? 18:16
        (controls["notice"] as? NativeLabel)?.textColor=message.hasPrefix("Opening ") || message.hasSuffix(" opened.") ? colors.accent:colors.danger
        controls["notice"]?.isHidden=message.isEmpty
        updateStatusMenu()
        window.defaultButtonCell = ["idle","token"].contains(currentView) ? (controls["login"] as? NSButton)?.cell as? NSButtonCell:nil
        window.contentView?.needsDisplay=true
        ticker.active=startupState == .ready && !terminating && anyActive
        ticker.isHidden=currentView != "connected"
        ticker.sync()
        if dialogKind=="update" {renderDialog()}
        if changedView && currentView=="connected" && !ticker.frozen && !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
            for view in groups["connected"] ?? [] {
                view.wantsLayer=true
                let animation=CABasicAnimation(keyPath:"opacity");animation.fromValue=0;animation.toValue=1;animation.duration=0.4
                view.layer?.add(animation,forKey:"page-fade-in")
            }
        }
    }

    func deviceIssue() -> (label: String, detail: String)? {
        var codes=[status["authError"]]
        for field in ["usage","quota","usageDiagnostics","aiCreditDiagnostics"] {
            let value=status[field] as? [String:Any]
            codes.append(value?[field.hasSuffix("Diagnostics") ? "lastError":"syncError"])
        }
        for case let code as String in codes where code.hasPrefix("device_") {
            if let label=launchMessages[code+"_short"],let detail=launchMessages[code]{return (label,detail)}
        }
        return nil
    }

    func activationError(_ code:String)->String {
        if code.hasPrefix("device_"),launchMessages[code+"_short"] != nil, let detail=launchMessages[code] {return detail}
        let messages=[
          "invalid_code":"That activation code isn't valid. Check the code you received.",
          "device_mismatch":"This code is already bound to another device. Contact the administrator to change devices.",
          "device_limit_reached":"This code has reached its allowed device count. Contact the administrator.",
          "license_disabled":"This code has been disabled. Contact the administrator.",
          "license_expired":"This code has expired. Contact the administrator.",
          "authorization_changed":"Your activation has changed. Please enter your current code again.",
          "invalid_session":"Please enter your activation code again.",
          "service_not_enabled":"This service is not enabled for your activation code.",
          "retry_later":"Please wait a few seconds and try again.",
          "source_unavailable":"The model service is temporarily unavailable. Please try again later."
        ]
        return messages[code] ?? "Couldn't reach the verification service. Please try again."
    }
    @objc func openInbox() {
        presentDialog("inbox");selectedMessage=nil
        if status["connected"] as? Bool == true {loadInbox()} else {renderDialog()}
    }
    @objc func openUpdates() {presentDialog("update")}
    func presentDialog(_ kind:String) {
        if dialog != nil {closeDialog()}
        dialogKind=kind;communicationError=""
        let panel=NSPanel(contentRect:NSRect(x:0,y:0,width:368,height:440),styleMask:[.titled,.closable],backing:.buffered,defer:false)
        panel.title=kind=="inbox" ? "Messages":"App updates"
        panel.isReleasedWhenClosed=false;panel.appearance=NSAppearance(named:.darkAqua)
        panel.backgroundColor=NativeColors.rgb(0x171c23)
        let root=FlippedDialog(frame:NSRect(x:0,y:0,width:368,height:440));panel.contentView=root
        dialog=panel;dialogContent=root
        window.beginSheet(panel){[weak self] _ in self?.dialog=nil;self?.dialogKind=nil;self?.dialogContent=nil;self?.render()}
        renderDialog();render()
    }
    @objc func closeDialog() {
        if let dialog {window.endSheet(dialog);dialog.orderOut(nil)}
        dialog=nil;dialogKind=nil;dialogContent=nil
    }
    func renderDialog() {
        guard let root=dialogContent,let kind=dialogKind else{return}
        root.subviews.forEach{$0.removeFromSuperview()}
        let colors=NativeColors.current
        func label(_ text:String,_ x:CGFloat,_ y:CGFloat,_ width:CGFloat,_ height:CGFloat,_ size:CGFloat=12,_ bold:Bool=false) {
            let field=NativeLabel(wrappingLabelWithString:text);field.font = .systemFont(ofSize:size,weight:bold ? .semibold:.regular);field.textColor=colors.text
            field.frame=NSRect(x:x,y:y,width:width,height:height);root.addSubview(field)
        }
        func button(_ title:String,_ action:Selector,_ x:CGFloat,_ y:CGFloat,_ width:CGFloat,_ tag:Int=0) {
            let control=NSButton(title:title,target:self,action:action);control.frame=NSRect(x:x,y:y,width:width,height:30);control.bezelStyle = .rounded;control.tag=tag;control.isEnabled = !communicationsBusy;root.addSubview(control)
        }
        button("Close",#selector(closeDialog),286,398,64)
        let scroll=NSScrollView(frame:NSRect(x:18,y:60,width:332,height:318));scroll.hasVerticalScroller=true;scroll.autohidesScrollers=true;scroll.drawsBackground=false
        let document=FlippedDialog(frame:NSRect(x:0,y:0,width:316,height:318));scroll.documentView=document;root.addSubview(scroll)
        var top:CGFloat=0
        func bodyText(_ text:String,size:CGFloat=12,bold:Bool=false,color:NSColor?=nil) {
            let f=NSFont.systemFont(ofSize:size,weight:bold ? .semibold:.regular)
            let height=max(size+6,ceil((text as NSString).boundingRect(with:NSSize(width:310,height:20000),options:[.usesLineFragmentOrigin,.usesFontLeading],attributes:[.font:f]).height)+10)
            let textView=NSTextView(frame:NSRect(x:0,y:top,width:310,height:height));textView.isEditable=false;textView.isSelectable=true;textView.drawsBackground=false;textView.textContainerInset = .zero;textView.textContainer?.lineFragmentPadding=0;textView.font=f;textView.textColor=color ?? colors.text;textView.string=text;document.addSubview(textView);top+=height+8
        }
        if kind=="inbox" {
            label(communicationsBusy ? "Refreshing…":"Messages from TokenX Support",18,20,245,30)
            if let selectedMessage,let item=inboxMessages.first(where:{($0["id"] as? Int)==selectedMessage}) {
                button("← All messages",#selector(inboxBack),18,398,125)
                bodyText(item["title"] as? String ?? "TokenX Support",size:14,bold:true)
                bodyText(beijingDate(item["createdAt"]),size:10,color:colors.muted)
                bodyText(item["body"] as? String ?? "")
                let reply=NSButton(title:"Reply in Support Center ↗",target:self,action:#selector(openSupport));reply.frame=NSRect(x:0,y:top,width:210,height:30);reply.bezelStyle = .rounded;document.addSubview(reply);top+=40
            }else {
                button("Refresh",#selector(refreshInbox),253,15,97)
                if inboxMessages.isEmpty {bodyText(status["connected"] as? Bool == true ? "No messages yet.":"Connect with your activation code to view messages.",color:colors.muted)}
                for item in inboxMessages {
                    let unread=item["readAt"] == nil || item["readAt"] is NSNull
                    let title=(unread ? "● ":"")+(item["title"] as? String ?? "TokenX Support")
                    let row=NSButton(title:title,target:self,action:#selector(readMessage(_:)));row.tag=item["id"] as? Int ?? 0;row.frame=NSRect(x:0,y:top,width:310,height:32);row.bezelStyle = .rounded;row.alignment = .left;document.addSubview(row);top+=35
                    bodyText(beijingDate(item["createdAt"]),size:10,color:colors.muted)
                }
                if inboxBefore != nil {button("Load earlier",#selector(earlierInbox),18,398,120)}
            }
        }else {
            let update=status["update"] as? [String:Any] ?? [:],state=update["state"] as? String ?? "idle"
            label("Installed · "+(update["currentVersion"] as? String ?? status["version"] as? String ?? ""),18,20,300,30)
            bodyText("TokenX "+(update["version"] as? String ?? ""),size:22,bold:true)
            let titles=["idle":"Check for a newer version.","checking":"Checking for updates…","up-to-date":"You’re up to date.","available":"A new version is available.","downloading":"Downloading · \(Int(number(update["progress"]) ?? 0))%","ready":"Ready to install.","installing":"Restarting TokenX…","error":"Update paused."]
            bodyText(titles[state] ?? titles["idle"]!,color:colors.muted)
            if let notes=update["notes"] as? String,!notes.isEmpty {bodyText(notes)}
            if let error=update["error"] as? String,!error.isEmpty {bodyText(communicationErrorText(error),color:colors.danger)}
            if state=="available" {button("Download update",#selector(downloadUpdate),18,398,160)}
            else if state=="ready" {button("Restart and install",#selector(installUpdate),18,398,170)}
            else if !["checking","downloading","installing"].contains(state) {button("Check for updates",#selector(checkUpdates),18,398,170)}
        }
        if !communicationError.isEmpty {bodyText(communicationErrorText(communicationError),color:colors.danger)}
        document.frame.size.height=max(318,top)
    }
    func communicationErrorText(_ code:String)->String {
        let messages=["not_activated":"Connect with your activation code to view messages.","not_packaged":"This development copy cannot install an update.","manual_update_required":"Install the new version in a writable folder.","no_release":"No update has been published yet.","invalid_signature":"The update could not be verified. Please check again later.","update_hash_mismatch":"The download did not pass verification. Download it again.","update_network_error":"Could not reach the update service. Please try again."]
        return messages[code] ?? "Could not complete this request. Please try again."
    }
    @objc func refreshInbox(){loadInbox()}
    @objc func earlierInbox(){loadInbox(before:inboxBefore)}
    @objc func inboxBack(){selectedMessage=nil;renderDialog()}
    func loadInbox(before:Int?=nil) {
        guard !communicationsBusy,status["connected"] as? Bool == true else{return}
        let identity=(status["inbox"] as? [String:Any])?["licenseId"] as? String
        communicationsBusy=true;communicationError="";renderDialog()
        request("/api/inbox/refresh",body:before.map{["before":$0]} ?? [:]){[weak self] value,error in
            guard let self else{return};self.communicationsBusy=false
            guard identity == (self.status["inbox"] as? [String:Any])?["licenseId"] as? String else{return}
            self.communicationError=error ?? value?["error"] as? String ?? ""
            if let value {
                self.inboxMessages=value["messages"] as? [[String:Any]] ?? self.inboxMessages
                self.inboxBefore=value["nextBefore"] as? Int
                self.status["inbox"]=value
            }
            self.renderDialog();self.render()
        }
    }
    @objc func readMessage(_ sender:NSButton) {
        selectedMessage=sender.tag;renderDialog()
        let identity=(status["inbox"] as? [String:Any])?["licenseId"] as? String
        request("/api/inbox/read",body:["ids":[sender.tag]]){[weak self] value,error in
            guard let self,identity == (self.status["inbox"] as? [String:Any])?["licenseId"] as? String else{return}
            self.communicationError=error ?? ""
            if let value {self.status["inbox"]=value;self.inboxMessages=value["messages"] as? [[String:Any]] ?? self.inboxMessages}
            self.renderDialog();self.render()
        }
    }
    @objc func openSupport(){NSWorkspace.shared.open(URL(string:"https://auth.tokenx.dns.army/support")!)}
    @objc func checkUpdates(){updateAction("check")}
    @objc func downloadUpdate(){updateAction("download")}
    @objc func installUpdate() {
        guard let version=(status["update"] as? [String:Any])?["version"] as? String else{return}
        let alert=NSAlert();alert.messageText="Restart and install TokenX \(version)?";alert.informativeText="TokenX will disconnect briefly and restart. Your activation and settings will be kept."
        alert.addButton(withTitle:"Restart now");alert.addButton(withTitle:"Not now")
        alert.beginSheetModal(for:dialog ?? window){[weak self] response in if response == .alertFirstButtonReturn {self?.updateAction("install",fields:["confirm":true,"version":version])}}
    }
    func updateAction(_ action:String,fields:[String:Any]=[:]) {
        guard !communicationsBusy else{return};communicationsBusy=true;communicationError="";renderDialog()
        if action=="install" {installRequested=true}
        request("/api/update/"+action,body:fields){[weak self] value,error in
            guard let self else{return};self.communicationsBusy=false;self.communicationError=error ?? ""
            if action=="install",error != nil {self.installRequested=false}
            if let value {self.status["update"]=value["update"] ?? value}
            if action=="install",error==nil {self.closeDialog();NSApp.terminate(nil)}
            self.renderDialog();self.render()
        }
    }

    func pollDevice() {
        guard !deviceCode.isEmpty, !busy, Date() >= nextPoll else { return }
        if Date() >= expires { deviceCode = ""; notice = "GitHub authorization expired. Connect again."; render(); return }
        action("/api/poll", ["device_code": deviceCode])
    }

    @objc func connect() { login() }
    @objc func tokenView() { currentView = "token"; notice = ""; render(); window.makeFirstResponder(controls["token"]) }
    @objc func login() {
        let token = (controls["token"] as? NSSecureTextField)?.stringValue.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !token.isEmpty { action("/api/token-login", ["token": token]) }
    }
    @objc func toggleCodex() { action("/api/toggle-codex") }
    @objc func toggleClaude() { action("/api/toggle-claude") }
    @objc func toggleGrok() { action("/api/toggle-grok") }
    @objc func toggleAntigravity() { action("/api/toggle-antigravity") }
    @objc func toggleWorkBuddy() { action("/api/toggle-workbuddy") }
    @objc func openClaude() { action("/api/claude/open") }
    @objc func openCodex() { action("/api/codex/open") }
    @objc func openGrok() { action("/api/grok/open") }
    @objc func openAntigravity() { action("/api/antigravity/open") }
    @objc func openWorkBuddy() { action("/api/workbuddy/open") }
    @objc func disconnect() { action("/api/disconnect") }
    @objc func settingsView() { currentView = "settings"; notice = ""; render(); window.makeFirstResponder(controls["startup"]) }
    @objc func saveStartup() { action("/api/settings", ["startAtLogin": (controls["startup"] as? NSButton)?.state == .on]) }
    @objc func saveTray() { action("/api/settings", ["closeToTray": (controls["tray"] as? NSButton)?.state == .on]) }
    @objc func done() { deviceCode = ""; currentView = status["connected"] as? Bool == true ? "connected" : "idle"; notice = ""; render(); window.makeFirstResponder(controls["settings"]) }
    @objc func copyCode() {
        NSPasteboard.general.clearContents()
        if !NSPasteboard.general.setString((controls["code"] as? NativeLabel)?.stringValue ?? "", forType: .string) { notice = "Could not write clipboard." }
        else {showCopiedState()}
        render()
    }
    func showCopiedState() {
        copiedReset?.invalidate();copied=true;render()
        copiedReset=Timer.scheduledTimer(withTimeInterval:2,repeats:false){[weak self] _ in
            guard let self else{return};self.copied=false;self.copiedReset=nil;self.render()
        }
    }
    @objc func openGitHub() {
        guard let url = URL(string: verificationURL), url.scheme == "https" else { notice = "Invalid GitHub verification URL."; render(); return }
        if !NSWorkspace.shared.open(url) { notice = "Could not open GitHub."; render() }
    }
    @objc func openProject() {
        if !NSWorkspace.shared.open(URL(string: "https://github.com/xjin6/tokenx")!) {
            notice = "Could not open the project page."
            render()
        }
    }
    @objc func toggleTheme() {
        let dark = NSApp.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        let systemDark=UserDefaults.standard.string(forKey:"AppleInterfaceStyle")=="Dark"
        action("/api/appearance",["appearance":nextThemeMode(currentDark:dark,systemDark:systemDark)])
    }
    @objc func showWindow() {
        NSApp.setActivationPolicy(.regular)
        if window.isMiniaturized { window.deminiaturize(nil) }
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        ticker.sync()
    }
    func windowShouldClose(_ sender: NSWindow) -> Bool {
        if !closeToTray { return true }
        sender.orderOut(nil)
        syncAnimation()
        return false
    }
    @objc func syncAnimation() {
        ticker.sync()
        if !window.isVisible || window.isMiniaturized || !window.occlusionState.contains(.visible) || NSApp.isHidden || NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
            for view in controls.values {
                (view as? NativeButton)?.stopTransitions()
                (view as? NativeButton)?.setHover(false)
                view.layer?.removeAnimation(forKey:"page-fade-in")
                view.layer?.removeAnimation(forKey:"button-press")
                view.layer?.removeAnimation(forKey:"hover")
                if view is NativeButton {view.layer?.transform=CATransform3DIdentity}
            }
        }
    }
    func windowDidChangeOcclusionState(_ notification: Notification) { syncAnimation() }
    func windowDidMiniaturize(_ notification: Notification) { syncAnimation() }
    func windowDidDeminiaturize(_ notification: Notification) { syncAnimation() }
    func applicationDidHide(_ notification: Notification) { syncAnimation() }
    func applicationDidUnhide(_ notification: Notification) { syncAnimation() }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool { showWindow(); return true }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { !closeToTray }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if terminating { return .terminateLater }
        terminating = true
        stopStartupTimers()
        desktopTimer?.invalidate()
        ticker.timer?.invalidate(); ticker.timer = nil
        guard serverProcess?.isRunning == true else {return .terminateNow}
        notice = "Restoring client configurations..."
        render()
        // EOF requests graceful cleanup from our own native child; never force-kill it.
        serverInput?.fileHandleForWriting.closeFile()
        return .terminateLater
    }
    func applicationWillTerminate(_ notification: Notification) {
        terminating=true
        stopStartupTimers()
        desktopTimer?.invalidate()
        copiedReset?.invalidate();copiedReset=nil
        ticker.timer?.invalidate(); ticker.timer = nil
        NSWorkspace.shared.notificationCenter.removeObserver(self)
        serverInput?.fileHandleForWriting.closeFile()
        localSession.invalidateAndCancel()
        if let item = statusItem { NSStatusBar.system.removeStatusItem(item) }
    }
    func showError(_ message: String) {
        let alert = NSAlert()
        alert.messageText = "TokenX"
        alert.informativeText = message
        alert.alertStyle = .warning
        alert.runModal()
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.run()
