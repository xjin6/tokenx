let application=NSApplication.shared;application.setActivationPolicy(.accessory)
let subject=AppDelegate();subject.setUpMainMenu();subject.setUpStatusItem()
guard subject.createWindow(),subject.window.contentView?.bounds.size==NSSize(width:400,height:668),subject.controls["login"] != nil,subject.controls["inbox"] != nil,subject.controls["update"] != nil,subject.controls["antigravity"] != nil,subject.controls["workbuddy"] != nil else{exit(1)}
subject.startupState = .ready;subject.currentView="idle";subject.render()
guard subject.controls["token"]?.isHidden==false,subject.controls["login"]?.frame==subject.controls["disconnect"]?.frame else{exit(1)}
print("PASS: native Cocoa activation dashboard smoke")
subject.applicationWillTerminate(Notification(name:NSApplication.willTerminateNotification))
