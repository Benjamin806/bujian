import AppKit
import SwiftUI

// 只负责 macOS 菜单栏、提醒和本机进程通信。计时逻辑由 TypeScript 处理。
final class Window: NSWindow {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }
}

final class Host: NSObject, NSApplicationDelegate {
    let root = Bundle.main.bundleURL.deletingLastPathComponent()
    let bar = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    let task = Process(), input = Pipe(), output = Pipe()
    var panel: Window!
    let model = Office()
    var banner: NSPanel?
    var buffer = Data()
    var locked = false, sleeping = false, ending = false
    var menu = NSMenu()
    var activity: NSObjectProtocol?
    let preview = CommandLine.arguments.contains("--preview")
    var heart = Date()
    func applicationDidFinishLaunching(_ notification: Notification) {
        if let id=Bundle.main.bundleIdentifier, !preview,
           let old=NSRunningApplication.runningApplications(withBundleIdentifier:id).first(where:{$0.processIdentifier != ProcessInfo.processInfo.processIdentifier}) {
            old.activate(options:[.activateAllWindows]); NSApp.terminate(nil);return
        }
        guard let btn = bar.button else { return }
        btn.title = " 步间"
        btn.target=self;btn.action = #selector(toggle)
        btn.font = .monospacedDigitSystemFont(ofSize: 12,weight:.medium)
        btn.sendAction(on:[.leftMouseUp,.rightMouseUp])
        menu.addItem(withTitle:"打开步间",action:#selector(show),keyEquivalent:"").target=self
        menu.addItem(withTitle:"停止走步",action:#selector(stopWalk),keyEquivalent:"").target=self
        menu.addItem(withTitle:"退出步间",action:#selector(quit),keyEquivalent:"q").target=self
        model.send = { [weak self] data in
            if data["key"] as? String == "startWalk" {self?.idle()}
            if data["key"] as? String == "quit" {self?.quit()} else {self?.send(data)}
        }
        panel=Window(contentRect:NSMakeRect(0,0,748,600),styleMask:[.titled,.closable,.miniaturizable,.fullSizeContentView],backing:.buffered,defer:false)
        panel.title="步间";panel.titleVisibility = .hidden;panel.titlebarAppearsTransparent=true
        panel.isMovableByWindowBackground=true
        panel.contentView=NSHostingView(rootView:Dashboard().environmentObject(model));panel.isReleasedWhenClosed=false;panel.center()
        panel.setFrameAutosaveName("BujianNative")
        if !CommandLine.arguments.contains("--background"){show()}
        if preview {
            model.preview()
            return
        }
        task.executableURL=root.appendingPathComponent(".runtime/node")
        task.currentDirectoryURL=root
        task.arguments=["dist/office.js"]
        task.standardInput=input;task.standardOutput=output
        task.standardError=FileHandle.nullDevice
        output.fileHandleForReading.readabilityHandler = { [weak self] fh in
            let bytes=fh.availableData
            if bytes.isEmpty {fh.readabilityHandler=nil;return}
            DispatchQueue.main.async { self?.receive(bytes) }
        }
        task.terminationHandler = { [weak self] _ in DispatchQueue.main.async {self?.lost()} }
        do {try task.run()} catch {lost();return}
        let dc=DistributedNotificationCenter.default()
        for name in ["com.apple.screenIsLocked","com.apple.screenIsUnlocked"] {
            dc.addObserver(forName:NSNotification.Name(name),object:nil,queue:.main){ [weak self] _ in
                self?.locked = name.hasSuffix("Locked")
                self?.idle()
            }
        }
        let workspace = NSWorkspace.shared.notificationCenter
        for name in [NSWorkspace.willSleepNotification, NSWorkspace.didWakeNotification] {
            workspace.addObserver(forName:name,object:nil,queue:.main) { [weak self] _ in
                self?.sleeping = name == NSWorkspace.willSleepNotification
                self?.idle()
            }
        }
        let pulse = Timer(timeInterval:1,repeats:true){ [weak self] _ in
            self?.idle()
            if let self, self.task.isRunning && Date().timeIntervalSince(self.heart)>12 { self.bar.button?.title=" 步间 · 检查连接" }
        }
        RunLoop.main.add(pulse,forMode:.common)
    }
    func idle(){
        let idle = [CGEventType.keyDown,.leftMouseDown,.rightMouseDown,.mouseMoved,.scrollWheel,.leftMouseDragged,.flagsChanged].map {CGEventSource.secondsSinceLastEventType(.combinedSessionState,eventType:$0)}.min() ?? 0
        send(["idle":idle.isFinite ? min(idle,86400) : 0,"locked":locked,"sleeping":sleeping])
    }
    func send(_ dict:[String:Any]){
        guard task.isRunning, var msg=try? JSONSerialization.data(withJSONObject:dict) else {return}
        msg.append(10);try? input.fileHandleForWriting.write(contentsOf:msg)
    }
    func receive(_ bytes:Data) {
        buffer.append(bytes)
        while let i=buffer.firstIndex(of:10){
            let row=buffer.subdata(in:buffer.startIndex..<i)
            buffer.removeSubrange(...i)
            guard let data=try? JSONSerialization.jsonObject(with:row) as? [String:Any] else {continue}
            if let s=data["state"] as? [String:Any]{
                heart=Date()
                model.receive(row)
                let phase=s["phase"] as? String ?? ""
                let secs=model.state.gapVisible ? model.state.gap : model.state.clockSeconds
                let label=model.state.pausedWalk ? "走步暂停" : model.state.muted ? "已暂停" : ["seat":"专注","walk":model.state.recordingOnly ? "已走":"走步","break":"休息","away":"暂离","ready":model.state.gapVisible ? "未开始":"步间"][phase] ?? "步间"
                let glyph=model.state.pausedWalk || model.state.muted ? "pause.fill" : ["seat":"desktopcomputer","walk":"figure.walk","break":"cup.and.saucer","away":"door.left.hand.open","ready":"leaf"][phase] ?? "leaf"
                let preparing=model.state.preparing
                let inUse=phase=="walk" || preparing || model.state.control=="starting"
                menu.items[1].title=preparing ? "取消启动" : "停止走步"
                if inUse && activity==nil {
                    activity=ProcessInfo.processInfo.beginActivity(options:[.idleSystemSleepDisabled,.userInitiated],reason:"走步机运动计时")
                } else if !inUse,let a=activity {
                    ProcessInfo.processInfo.endActivity(a);activity=nil
                }
                let late=model.state.gapLate
                let icon=NSImage(systemSymbolName:glyph,accessibilityDescription:label)
                // 菜单栏里 contentTintColor 会显示成黑色，图标和文字分别着色。
                bar.button?.image=late ? icon?.withSymbolConfiguration(.init(paletteColors:[.systemOrange])) : icon
                let due = s["waterDue"] as? Bool == true && phase != "away" && !model.state.muted
                let time=phase=="ready" && !model.state.gapVisible ? "" : String(format:" %02d:%02d",secs/60,secs%60)
                let ramping = model.state.control=="starting"
                let offline = phase=="walk" && s["online"] as? Bool != true
                let title=preparing ? " 准备启动" : " "+label+time+(offline ? " · 重连中" : ramping ? " · 启动中" : "")+(due ? " · 水" : "")
                bar.button?.title=title
                if late,let font=bar.button?.font {
                    bar.button?.attributedTitle=NSAttributedString(string:title,attributes:[.font:font,.foregroundColor:NSColor.systemOrange])
                }
                bar.button?.toolTip=s["hint"] as? String

            } else if let file=data["file"] as? String {
                NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath:file)])
            } else if let title=data["title"] as? String, let body=data["body"] as? String {
                notify(title,body,data["sound"] as? Bool ?? false,urgent:data["urgent"] as? Bool ?? false)
            }
        }
    }
    func lost(){
        if ending{return}
        bar.button?.title=" 步间 · 已断开"
        if let a=activity{ProcessInfo.processInfo.endActivity(a);activity=nil}
        notify("监控已退出","请自行确认走步机状态，退出并重新打开步间。",true,urgent:true)
        model.failed=true
    }
    // 锁屏时只送达与走步带安全有关的提醒。
    func notify(_ title:String,_ body:String,_ sound:Bool,urgent:Bool){
        if locked && !urgent {return}
        if sound {NSSound(named:title.contains("水") ? "Glass":"Ping")?.play()}
        banner?.orderOut(nil)
        guard let screen=NSScreen.main?.visibleFrame else {return}
        let p=NSPanel(contentRect:NSMakeRect(screen.maxX-390,screen.maxY-110,372,92),styleMask:[.nonactivatingPanel,.borderless],backing:.buffered,defer:false)
        p.level = .statusBar;p.isOpaque=false;p.backgroundColor = .clear;p.hasShadow=true
        p.collectionBehavior=[.canJoinAllSpaces,.fullScreenAuxiliary,.transient]
        let bg=NSView(frame:p.contentView!.bounds)
        bg.wantsLayer=true;bg.layer?.backgroundColor=NSColor(calibratedRed:0.12,green:0.13,blue:0.17,alpha:0.96).cgColor
        bg.layer?.cornerRadius=17;p.contentView=bg
        for (i,text) in [title,body].enumerated(){
            let field=NSTextField(wrappingLabelWithString:text)
            field.textColor = .white;field.font = .systemFont(ofSize:i==0 ? 16:13,weight:i==0 ? .semibold:.regular)
            field.frame=NSMakeRect(20,i==0 ? 54:10,332,i==0 ? 24:40)
            bg.addSubview(field)
        }
        p.ignoresMouseEvents=true;p.orderFrontRegardless();banner=p
        DispatchQueue.main.asyncAfter(deadline:.now()+7){[weak p] in p?.orderOut(nil)}
    }
    @objc func show(){
        NSApp.activate(ignoringOtherApps:true);panel.makeKeyAndOrderFront(nil)

    }
    @objc func toggle(){
        if NSApp.currentEvent?.type == .rightMouseUp{bar.menu=menu;bar.button?.performClick(nil);bar.menu=nil}
        else if panel.isVisible && panel.isKeyWindow {panel.orderOut(nil)}
        else {show()}
    }
    @objc func stopWalk(){model.cmd(model.state.preparing ? "cancel" : "halt")}
    @objc func quit(){ NSApp.terminate(nil) }
    func applicationShouldHandleReopen(_ application:NSApplication,hasVisibleWindows:Bool)->Bool{show();return true}
    func applicationWillTerminate(_ notification:Notification) {
        ending=true;send(["key":"quit"]);try? input.fileHandleForWriting.close()
    }
}
// 更新前只核对程序文件访问权限，不启动第二个监控进程或中断正在走步的旧版。
if CommandLine.arguments.contains("--check-access") {
    let root = Bundle.main.bundleURL.deletingLastPathComponent()
    for file in ["dist/office.js", "dist/rhythm.js", "monitor.py"] {
        guard let handle = try? FileHandle(forReadingFrom: root.appendingPathComponent(file)) else { exit(1) }
        try? handle.close()
    }
    print("ready")
    exit(0)
}
let app=NSApplication.shared
let host=Host()
app.setActivationPolicy(.accessory)
app.delegate=host
app.run()
