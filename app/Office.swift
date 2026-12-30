import SwiftUI

struct Settings: Decodable {
    var focus=25, rest=5, long=15, drink=30, idle=5, nudge=10
    var sound=true, stop=true
}
struct Moment: Decodable {
    var plan="flow", continueSeated=false
    var phase="ready", next="walk", hint="正在连接走步机", awayKind="暂离"
    var duration=1800.0, remaining=1800, elapsed=0, waterLeft=1800
    var pausedWalk=false, muted=false, segmentSeconds=0, waterCooldown=0, gap=0
    var waterButtonTitle:String {
        if waterCooldown>0 {return "已喝水 · 还需 \((waterCooldown+59)/60) 分钟"}
        return "喝过了"
    }
    var online=false, inStandby=false, waterDue=false, auto=false, awaiting=false
    var deviceSteps:Int?, todaySteps:Int?
    var speed=0.0, rounds=0
    var control:String?=nil, target:Double?=nil, problem:String?=nil
    var recordingOnly:Bool {phase=="walk" && !auto && !awaiting && control != "starting"}
    var clockSeconds:Int {recordingOnly ? elapsed : remaining}
    var preparing:Bool {control=="prepare"}
    // 菜单栏显示没有计时的空档，超过提醒时间后变色。
    var gapVisible:Bool {!preparing && control != "starting" && (pausedWalk || phase=="ready" && gap>0)}
    var gapLate:Bool {gapVisible && prefs.nudge>0 && gap>=prefs.nudge*60}
    var busy:Bool {(control ?? "idle") != "idle" || awaiting}
    var deviceTitle:String{
        if !online{return problem ?? "等待设备连接"}
        switch control{
        case "standby":return "正在切换待机"
        case "prepare":return "正在核对 M 档和起步速度"
        case "starting":return "正在启动 · 2.5 km/h"
        case "stopping":return "正在确认停机"
        case "adjust":return String(format:"%.1f → %.1f km/h",speed,target ?? speed)
        default:return phase=="walk" ? String(format:"%.1f km/h",speed) : hint
        }
    }
    var prefs=Settings()
    var walkNext:Bool { phase=="ready" && next=="walk" }
    var color:Color {
        if muted {return .indigo}
        if walkNext || pausedWalk {return .green}
        switch phase {
        case "walk": return .green
        case "break": return .orange
        case "away": return .indigo
        default: return .blue
        }
    }
    var title:String {
        if muted {return "已暂停"}
        switch phase {
        case "seat":return "坐姿专注"
        case "walk":return recordingOnly ? "已走时长" : "走步办公"
        case "break":return "离屏休息"
        case "away":return pausedWalk ? "走步已暂停" : awayKind
        default:return walkNext ? "准备走步" : "准备坐姿专注"
        }
    }
    var symbol:String {
        if muted {return "pause.fill"}
        switch phase {
        case "seat":return "desktopcomputer"
        case "walk":return "figure.walk"
        case "break":return "cup.and.saucer.fill"
        case "away":return pausedWalk ? "pause.fill" : "door.left.hand.open"
        default:return walkNext ? "figure.walk" : "desktopcomputer"
        }
    }
    var tip:String {
        if muted {return "不再提醒开始，也不计未开始时间"}
        switch phase {
        case "seat":return "下一步 · 放松肩颈，离开屏幕"
        case "walk":return hint
        case "break":return continueSeated ? "看看远处，完整眨眼。休息后自动开始坐姿专注" : "放松肩颈，看看远处，轻轻完整眨眼几次"
        case "away":return pausedWalk ? "已走 "+clock(elapsed)+" · 站稳后继续，暂离不计时" : "专注计时和饮水提醒已暂停"
        default:
            if plan=="seat" {return "坐姿专注一轮，结束后离屏休息"}
            if plan=="walk" {return "走步办公一轮，停稳后休息"}
            if !walkNext {return "准备好后继续坐姿专注"}
            return "走步 30 分钟 → 休息 → 坐姿专注 \(prefs.focus) 分钟"
        }
    }
}
struct Record:Decodable {
    let start:Double,end:Double,kind:String,label:String
}
struct Day:Decodable {
    var day=""
    var seat=0.0, walk=0.0, away=0.0, km=0.0, `break`=0.0
    var steps:Int?
    var round=0, water=0
    var rows=[Record]()
    var total:Double {seat+walk+self.break}
}
struct Event:Decodable{
    var state:Moment, week:[Day]?, dayOffset:Int?
}
final class Office:ObservableObject {
    @Published var state=Moment()
    @Published var today=Day()
    @Published var week=[Day]()
    @Published var offset=0
    @Published var failed=false
    @Published var tab=0
    var send:([String:Any])->Void={_ in}
    func cmd(_ name:String,_ value:Any=0){ send(["key":name,"value":value]) }
    func receive(_ data:Data){
        do {
            let event=try JSONDecoder().decode(Event.self,from:data)
            state=event.state
            if let days=event.week {
                week=days;offset=event.dayOffset ?? 0
                if offset==0,let current=days.last {today=current}
            }
        }catch{failed=true}
    }
    func preview(){state.hint="已停稳";state.online=true}
}
func clock(_ seconds:Int)->String{String(format:"%02d:%02d",seconds/60,seconds%60)}
func minutes(_ n:Double)->String{ n>0 && n<60 ? "<1" : String(Int(n/60)) }
extension View {
    func card()->some View{
        self.background(Color(nsColor:.init(name:nil) { appearance in appearance.bestMatch(from:[.darkAqua,.aqua]) == .darkAqua ? NSColor(white:0.235,alpha:1) : .white }),in:RoundedRectangle(cornerRadius:18,style:.continuous))
            .overlay(RoundedRectangle(cornerRadius:18,style:.continuous).stroke(.primary.opacity(0.065)))
            .shadow(color:.black.opacity(0.035),radius:3,y:2)
    }
}
struct Dashboard:View {
    @EnvironmentObject var model:Office
    var body:some View{
        VStack(spacing:16){
            ZStack {
                HStack {
                    Text("步间").font(.system(size:18,weight:.bold))
                    Spacer()
                    Text(Date(),format:.dateTime.month().day().weekday().locale(Locale(identifier:"zh_CN"))).foregroundStyle(.secondary)
                }
                Picker("切换页面",selection:$model.tab){
                    Text("此刻").tag(0)
                    Text("活动记录").tag(1)
                    Text("设置").tag(2)
                }.pickerStyle(.segmented).labelsHidden().frame(width:285)
                .onChange(of:model.tab){ _,page in if page != 0 && model.state.preparing {model.cmd("cancel")}; if page==0 && model.offset != 0 {model.cmd("day")} }
            }.frame(height:32)
            if model.failed {
                Label("监控已断开，请手动确认走步机状态并重启步间",systemImage:"exclamationmark.triangle.fill").foregroundStyle(.orange)
                Button("退出步间"){model.cmd("quit")};Spacer()
            } else {
                switch model.tab {
                case 1: Journal()
                case 2: Preferences()
                default: Today()
                }
            }
        }
        .padding(.horizontal,24).padding(.top,12).padding(.bottom,22)
        .frame(width:748,height:600)
        .background(Color(nsColor:.windowBackgroundColor).ignoresSafeArea())
        .environment(\.locale,Locale(identifier:"zh_CN"))
    }
}
struct Today:View {
    @EnvironmentObject var model:Office
    var s:Moment { model.state }
    var body:some View{
        VStack(spacing:14){
            HStack{
                VStack(alignment:.leading,spacing:7){
                    Picker("办公模式",selection:Binding(get:{s.plan},set:{name in
                        model.cmd(name=="seat" ? "planSeat" : name=="walk" ? "planWalk" : "planFlow")
                    })){
                        Text("坐姿专注").tag("seat")
                        Text("走步办公").tag("walk")
                        Text("自动流程").tag("flow")
                    }.pickerStyle(.segmented).labelsHidden().frame(width:332)
                    .disabled(s.busy || (s.phase != "ready" && s.phase != "break"))
                    Text(clock(s.clockSeconds)).font(.system(size:74,weight:.medium,design:.rounded)).monospacedDigit().tracking(-2)
                    Text(s.tip).foregroundStyle(.secondary).font(.system(size:14))
                    Spacer()
                    Controls()
                }
                Spacer()
                Dial().frame(width:194,height:194).padding(.trailing,10)
            }.padding(.horizontal,31).padding(.vertical,24).frame(height:245).card()
            HStack(spacing:14){
                VStack(alignment:.leading,spacing:10){
                    Label("喝水提醒",systemImage:"drop.fill").foregroundStyle(.blue).font(.headline)
                    Text(water).font(.system(size:19,weight:.semibold))
                    Spacer(minLength:0)
                    HStack {
                        Button {model.cmd("water")} label:{
                            Label(s.waterButtonTitle,systemImage:"checkmark")
                        }.disabled(s.waterCooldown>0)
                        if s.waterDue && s.phase != "away" && !s.muted{Button("稍后 10 分钟"){model.cmd("later")}}
                        Spacer()
                        Text("今天 \(model.today.water) 次").foregroundStyle(.secondary)
                    }
                }.frame(maxWidth:.infinity,alignment:.leading).padding(19).card()
                VStack(alignment:.leading,spacing:10){
                    HStack{
                        Label("WalkingPad A1",systemImage:"figure.walk").font(.headline)
                        Spacer()
                        Circle().fill(s.online ? Color.green:Color.secondary).frame(width:7,height:7)
                        Text(s.online ? "在线":s.problem==nil ? "连接中":"未连接").foregroundStyle(.secondary)
                        Button {model.cmd("standby")} label:{
                            Image(systemName:"power").frame(width:22,height:22)
                        }
                        .buttonStyle(.borderless)
                        .disabled(!s.online || s.busy || s.inStandby || s.speed>0 || s.phase=="walk")
                        .accessibilityLabel(s.inStandby ? "已待机" : "进入待机")
                        .help(s.inStandby ? "已待机" : "停稳后进入待机")
                    }
                    HStack(alignment:.firstTextBaseline) {
                        Text(s.deviceTitle)
                        if s.online && !s.preparing && s.control != "starting" && s.control != "stopping", let steps=s.deviceSteps {
                            Spacer()
                            Label(steps.formatted()+" 步",systemImage:"shoeprints.fill")
                                .foregroundStyle(.green).font(.system(size:16,weight:.semibold))
                                .help("走步机当前返回的累计步数")
                        }
                    }.font(.system(size:19,weight:.semibold)).monospacedDigit().lineLimit(1).minimumScaleFactor(0.8)
                    Spacer(minLength:0)
                    HStack{
                        if s.preparing {
                            Text("可切换窗口，站稳等待启动").foregroundStyle(.secondary)
                        } else if s.pausedWalk {
                            Text("续走速度 2.5 km/h · 累计 30 分钟").foregroundStyle(.secondary)
                        } else if s.phase=="walk" {
                            Text("已走 "+clock(s.elapsed)).foregroundStyle(.secondary)
                        } else {
                            Text(s.prefs.stop ? "2.5 km/h · 30 分钟自动停机" : "自动停机已关闭").foregroundStyle(.secondary)
                        }
                        Spacer()
                        Button("设置"){model.tab=2}
                    }
                }.frame(maxWidth:.infinity,alignment:.leading).padding(19).card()
            }.frame(height:134)
            Totals(day:model.today,home:true)
        }
    }
    var water:String{
        if s.prefs.drink==0{return "已关闭"}
        if s.phase=="away" || s.muted{return "已暂停"}
        if s.waterDue{return s.phase=="walk" ? "喝水时间到了":"按需喝几口水"}
        return "再专注 \((s.waterLeft+59)/60) 分钟后提醒"
    }
}
struct StopButton:View{
    @EnvironmentObject var model:Office
    var body:some View{
        Button{model.cmd("halt")} label:{Label("停止",systemImage:"stop.fill").padding(.horizontal,6)}
            .buttonStyle(.borderedProminent).tint(.red)
            .disabled(!model.state.online || model.state.control=="stopping" || model.state.awaiting)
    }
}
struct Controls:View{
    @EnvironmentObject var model:Office
    func action(_ name:String,_ symbol:String,_ key:String,_ value:Any=0)->some View{
        Button {model.cmd(key,value)} label:{Label(name,systemImage:symbol).padding(.horizontal,4)}
    }
    var body:some View{
        HStack(spacing:10){
            switch model.state.phase {
            case "seat":
                action("暂停","pause.fill","pause").buttonStyle(.borderedProminent)
                action("休息","cup.and.saucer","rest")
                Button("结束"){model.cmd("end")}
                action("外出","arrow.up.right","away")
            case "away":
                if model.state.pausedWalk {
                    if model.state.preparing {
                        action("取消启动","xmark","cancel")
                    } else if model.state.control=="standby" {
                        ProgressView().controlSize(.small).accessibilityLabel("切换待机")
                    } else if model.state.busy {
                        StopButton()
                    } else {
                        if model.state.prefs.stop {
                            action("继续走步","figure.walk","startWalk").buttonStyle(.borderedProminent).tint(.green).disabled(!model.state.online)
                        } else {
                            Button("开启自动停机"){model.tab=2}
                        }
                        Button("结束本轮"){model.cmd("end")}
                    }
                } else {
                    action("我回来了","play.fill","resume").buttonStyle(.borderedProminent)
                    Button("结束本轮"){model.cmd("end")}
                }
            case "break":
                if model.state.plan=="flow" {
                    action(model.state.continueSeated ? "结束休息，开始坐姿专注" : "结束休息，准备走步","checkmark","finishBreak")
                        .buttonStyle(.borderedProminent).disabled(model.state.awaiting)
                    if model.state.continueSeated {
                        Button("结束流程"){model.cmd("end")}
                    }
                } else {
                    action("结束休息","checkmark","end").buttonStyle(.borderedProminent)
                }
                action("外出","arrow.up.right","away")
            case "walk":
                let s=model.state
                StopButton()
                HStack(spacing:8){
                    Button{model.cmd("down",s.speed)}label:{Image(systemName:"minus")}.disabled(s.speed<=0.5).accessibilityLabel("减速 0.1")
                    Text(String(format:"%.1f km/h",s.speed)).monospacedDigit()
                    Button{model.cmd("up",s.speed)}label:{Image(systemName:"plus")}.disabled(s.speed>=6).accessibilityLabel("加速 0.1")
                }.disabled(!s.online || s.busy || s.segmentSeconds<10 || s.elapsed>=1790)
            default:
                if model.state.walkNext {
                    if model.state.preparing {
                        action("取消启动","xmark","cancel")
                    } else if model.state.control=="standby" {
                        ProgressView().controlSize(.small).accessibilityLabel("切换待机")
                    } else if model.state.busy {
                        StopButton()
                    } else {
                        if model.state.prefs.stop {
                            action(model.state.plan=="flow" ? "开始流程 · 走步" : "开始走步","figure.walk","startWalk").buttonStyle(.borderedProminent).tint(.green).disabled(!model.state.online)
                        } else {
                            Button("开启自动停机"){model.tab=2}
                        }
                    }
                } else {
                    action("开始坐姿专注","play.fill","seat").buttonStyle(.borderedProminent)
                }
                if model.state.muted {
                    action("取消暂停","bell","mute",false)
                } else {
                    if !model.state.preparing && !model.state.busy {action("暂停","pause.fill","mute",true)}
                    action("外出","arrow.up.right","away")
                }
            }
        }.controlSize(.large).buttonBorderShape(.capsule)
    }
}
struct Dial:View{
    @EnvironmentObject var model:Office
    var s:Moment {model.state}
    var body:some View{
        let fraction=s.phase=="away" && !s.pausedWalk ? 1.0:min(1.0,Double(s.clockSeconds)/max(1,s.duration))
        ZStack{
            Circle().fill(s.color.opacity(0.055))
            Circle().stroke(s.color.opacity(0.11),lineWidth:15)
            Circle().trim(from:0,to:fraction)
                .stroke(AngularGradient(colors:[s.color.opacity(0.65),s.color,s.phase=="walk" ? .mint:.cyan,s.color.opacity(0.65)],center:.center),style:StrokeStyle(lineWidth:15,lineCap:.round))
                .rotationEffect(.degrees(-90))
            ForEach(0..<60,id:\.self){i in
                Capsule().fill(s.color.opacity(i%5==0 ? 0.6:0.24)).frame(width:i%5==0 ? 2:1.2,height:i%5==0 ? 7:3)
                    .offset(y:-76).rotationEffect(.degrees(Double(i)*6))
            }
            VStack(spacing:9){
                Image(systemName:s.symbol).font(.system(size:34,weight:.medium)).foregroundStyle(s.color)
                Text(s.title).font(.system(size:13,weight:.medium)).foregroundStyle(.secondary)
            }
        }.padding(8).accessibilityHidden(true)
    }
}
struct Totals:View {
    @EnvironmentObject var model:Office
    let day:Day,home:Bool
    func metric(_ icon:String,_ label:String,_ value:String,_ unit:String,_ color:Color)->some View{
        VStack(alignment:.leading,spacing:6){
            HStack(spacing:5){Image(systemName:icon).foregroundStyle(color);Text(label).foregroundStyle(.secondary)}
            HStack(alignment:.firstTextBaseline,spacing:4){
                Text(value).font(.system(size:24,weight:.semibold,design:.rounded)).lineLimit(1).minimumScaleFactor(0.7)
                Text(unit).font(.caption).foregroundStyle(.secondary)
            }
        }.frame(maxWidth:.infinity,alignment:.leading)
    }
    var body:some View{
        VStack(spacing:14){
            if home{
                HStack{Text("今日累计").font(.headline);Spacer();Button("查看记录  ›"){model.tab=1}.buttonStyle(.link)}
            }
            HStack(spacing:9){
                metric("desktopcomputer","坐姿专注",minutes(day.seat),"分",.blue)
                metric("figure.walk","走步办公",minutes(day.walk),"分",.green)
                metric("shoeprints.fill","步数",(home ? model.state.todaySteps : day.steps)?.formatted() ?? "—","步",.mint)
                metric("cup.and.saucer.fill","休息",minutes(day.break),"分",.orange)
                metric("checkmark.circle.fill","完成",String(day.round),"轮",.indigo)
                metric("drop.fill","喝水",String(day.water),"次",.cyan)
            }
        }.padding(.horizontal,21).padding(.vertical,home ? 18:14).frame(maxHeight:home ? .infinity:nil).card()
    }
}
