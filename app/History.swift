import SwiftUI

struct Journal: View {
    @EnvironmentObject var model: Office
    var day:Day {model.week.last ?? Day()}
    var peak:Double {max(60,model.week.map{$0.total}.max() ?? 0)}
    func time(_ t:Double)->String{ Date(timeIntervalSince1970:t/1000).formatted(.dateTime.hour(.twoDigits(amPM:.omitted)).minute(.twoDigits)) }
    func key(_ title:String,_ col:Color)->some View{
        HStack(spacing:4){Circle().fill(col).frame(width:8,height:8);Text(title).font(.caption).foregroundStyle(.secondary)}
    }
    var body:some View{
        VStack(spacing:12){
            HStack(spacing:12){
                Button{ model.cmd("day",model.offset+1) } label:{Image(systemName:"chevron.left")}.accessibilityLabel("前一天")
                Text(day.day).font(.headline).monospacedDigit()
                Button{ model.cmd("day",model.offset-1) } label:{Image(systemName:"chevron.right")}.disabled(model.offset==0).accessibilityLabel("后一天")
                Button("今天"){model.cmd("day")}
                Spacer()
                Button{model.cmd("export")}label:{Label("导出全部 CSV",systemImage:"square.and.arrow.up")}
            }
            VStack(spacing:8){
                HStack{
                    Text("七日时长").font(.headline)
                    Text("分钟").font(.caption).foregroundStyle(.secondary)
                    Spacer();key("坐姿",.blue);key("走步",.green);key("休息",.orange)
                }
                HStack(alignment:.bottom,spacing:3){
                    ForEach(Array(model.week.enumerated()),id:\.element.day){ i,d in
                        Button { model.cmd("day",model.offset+6-i) } label:{
                            VStack(spacing:5){
                                Spacer(minLength:1)
                                Text(minutes(d.total)).font(.caption.monospacedDigit())
                                VStack(spacing:0){
                                    Color.orange.frame(height:80*d.break/peak)
                                    Color.green.frame(height:80*d.walk/peak)
                                    Color.blue.frame(height:80*d.seat/peak)
                                }.frame(width:39).clipShape(RoundedRectangle(cornerRadius:4))
                                if d.total==0 { Capsule().fill(.quaternary).frame(width:39,height:3) }
                                Text(String(d.day.suffix(5)).replacingOccurrences(of:"-",with:"/")).font(.caption).foregroundStyle(i==6 ? Color.blue:.secondary)
                            }.frame(maxWidth:.infinity).contentShape(Rectangle())
                        }.buttonStyle(.plain)
                    }
                }.frame(height:120)
            }.padding(.horizontal,20).padding(.vertical,15).card()
            Totals(day:day,home:false)
            VStack(spacing:8){
                HStack {
                    Text("当天明细").font(.headline)
                    Spacer()
                    Text("估算走步 "+String(format:"%.2f",day.km)+" 公里   ·   暂离 "+minutes(day.away)+" 分钟").font(.callout).foregroundStyle(.secondary)
                }
                if day.rows.isEmpty{
                    Spacer()
                    Text("这一天还没有活动记录").foregroundStyle(.secondary)
                    Spacer()
                }else{
                    ScrollView{
                        LazyVStack(spacing:0){
                            ForEach(Array(day.rows.enumerated()),id:\.offset){_,row in
                                Divider()
                                HStack(spacing:12){
                                    Text(time(row.start)+(row.start==row.end ? "":" – "+time(row.end))).monospacedDigit().foregroundStyle(.secondary).frame(width:122,alignment:.leading)
                                    Text(row.label)
                                    Spacer()
                                    if row.end>row.start{Text(clock(Int((row.end-row.start)/1000))).monospacedDigit()}
                                }.frame(height:33)
                            }
                        }
                    }.id(day.day)
                }
            }.frame(maxWidth:.infinity,maxHeight:.infinity).padding(18).card()
        }
    }
}
struct Preferences:View {
    @EnvironmentObject var model:Office
    func setting(_ title:String,_ detail:String,_ key:String,_ val:Int,_ values:[Int])->some View{
        HStack {
            VStack(alignment:.leading,spacing:3){Text(title).font(.headline); Text(detail).font(.callout).foregroundStyle(.secondary)}
            Spacer()
            Picker(title,selection:Binding(get:{val},set:{model.cmd(key,$0)})){
                ForEach(values,id:\.self){v in Text(v==0 ? "关闭":"\(v) 分钟").tag(v)}
            }.labelsHidden().frame(width:125)
        }.frame(height:49)
    }
    func toggle(_ key:String,_ value:Bool)->some View{
        Toggle(key=="sound" ? "提示音":"自动停机",isOn:Binding(get:{value},set:{model.cmd(key,$0)})).toggleStyle(.switch).labelsHidden()
    }
    var body:some View{
        let p=model.state.prefs
        VStack(spacing:14){
            VStack(spacing:0){
                setting("坐姿专注","从下一轮开始生效","focus",p.focus,[15,20,25,30,35,40,45,50]);Divider()
                setting("短休息","放松肩颈，看看远处，轻轻完整眨眼几次","rest",p.rest,[3,5,8,10]);Divider()
                setting("长休息","每天每完成 4 轮后","long",p.long,[10,15,20,25]);Divider()
                setting("喝水提醒","只计算专注和走步时间，按需饮用","drink",p.drink,[0,30,45,60,90]);Divider()
                setting("无操作时暂离","仅坐姿专注时检测，回来后手动继续","idle",p.idle,[0,3,5,10,15]);Divider()
                setting("未开始时提醒","在电脑前但没有计时，最多提醒 3 次","nudge",p.nudge,[0,5,10,15,30]);Divider()
                HStack{
                    Text("提示音").font(.headline);Spacer()
                    Button("试听"){model.cmd("test")};toggle("sound",p.sound)
                }.frame(height:48)
            }.padding(.horizontal,20).padding(.vertical,5).card()
            HStack {
                VStack(alignment:.leading,spacing:6){
                    Text("30 分钟自动停机").font(.headline)
                    Text("仅限新开始、达到 2.5 km/h 的定速运动。中途改速仍计时。").foregroundStyle(.secondary)
                };Spacer()
                toggle("stop",p.stop)
            }.padding(18).card()
            HStack(alignment:.center){
                VStack(alignment:.leading,spacing:4){
                    Text("记录仅存于本机。关闭窗口后，步间仍在菜单栏运行。")
                    Text("合盖、断网或退出后请自行确认停机。")
                }.font(.callout).foregroundStyle(.secondary)
                Spacer()
                Button("退出步间"){model.cmd("quit")}
            }.padding(.horizontal,6)
            Spacer(minLength:0)
        }
    }
}
