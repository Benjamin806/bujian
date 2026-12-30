import test from 'node:test'
import assert from 'node:assert/strict'
import { countedEntries, createRhythm, initial } from './rhythm.ts'

function setup() {
  let time = new Date(2026, 11, 17, 10).getTime()
  const saved = initial(),
    notices: string[] = [],
    urgent: string[] = []
  const app = createRhythm(saved, time, (title, _body, isUrgent) => {
    notices.push(title)
    if (isUrgent) urgent.push(title)
  })
  const advance = (seconds: number, idle = 0, locked = false) => {
    while (seconds > 0) {
      const step = Math.min(10, seconds)
      time += step * 1000
      seconds -= step
      app.tick(time, idle, locked)
    }
  }
  advance(1)
  const read = (sec: number, speed = 2.5, fromApp = true) =>
    app.sample(['mode:1', 'time:' + sec, 'sp:' + speed], time, fromApp)
  return { ...app, saved, notices, urgent, advance, read }
}

test('走满 30 分钟只请求一次，读回停稳后进入休息', () => {
  const a = setup()
  assert.equal(a.snapshot().next, 'walk')
  assert.equal(a.snapshot().remaining, 1800)
  assert.equal(a.snapshot().prefs.drink, 30)
  a.read(0, 0)
  for (let i = 10; i <= 1800; i += 10) {
    a.advance(10)
    assert.equal(a.read(i), i === 1800)
  }
  assert.equal(a.snapshot().awaiting, true)
  assert.equal(a.snapshot().waterDue, false)
  assert.ok(a.notices.includes('还有 1 分钟'))
  assert.ok(a.notices.includes('即将满 30 分钟'))
  a.advance(2)
  assert.equal(a.read(1802, 0), false)
  a.confirm(true)
  assert.equal(a.snapshot().phase, 'break')
  assert.equal(a.snapshot().rounds, 1)
  assert.equal(a.snapshot().next, 'seat')
  assert.ok(a.notices.at(-1)?.includes('记得喝水'))
  assert.equal(a.snapshot().waterDue, true)
  assert.equal(a.snapshot().continueSeated, true)
  a.advance(300, 300)
  assert.equal(a.snapshot().phase, 'seat')
  assert.equal(a.snapshot().remaining, 1500)
  a.advance(1, 301)
  assert.equal(a.snapshot().phase, 'seat')
  a.advance(1500)
  a.advance(300)
  assert.equal(a.snapshot().next, 'walk')
  assert.equal(a.snapshot().remaining, 1800)
  assert.equal(a.saved.entries.filter((e) => e.kind === 'command').length, 1)
})
test('中途接入、关闭开关或断线重连均不会接管本轮', () => {
  for (const mode of ['existing', 'off', 'lost']) {
    const a = setup()
    if (mode !== 'existing') a.read(0, 0)
    for (let i = 10; i <= 1810; i += 10) {
      a.advance(10)
      if (i === 50 && mode === 'off') a.action('stop', false)
      if (i === 60 && mode === 'off') a.action('stop', true)
      if (i === 50 && mode === 'lost') a.disconnect()
      assert.equal(a.read(i), false)
    }
    assert.equal(a.snapshot().auto, false)
  }
})
test('走步优先，提前停机不算完成一轮', () => {
  const a = setup()
  a.action('seat')
  a.advance(200)
  a.read(0, 0)
  a.advance(5)
  a.read(5)
  a.action('away')
  assert.equal(a.snapshot().phase, 'walk')
  a.advance(5)
  a.read(10, 0)
  assert.equal(a.snapshot().rounds, 0)
  assert.equal(a.snapshot().pausedWalk, true)
})
test('外出、无操作和锁屏暂停，回来后继续剩余时间', () => {
  for (const mode of ['idle', 'away', 'lock']) {
    const a = setup()
    a.action('seat')
    a.advance(300)
    if (mode === 'away') a.action('away')
    else a.tick(a.snapshot().now, mode === 'idle' ? 300 : 0, mode === 'lock')
    assert.equal(a.snapshot().phase, 'away')
    a.advance(900)
    a.action('resume')
    assert.equal(a.snapshot().remaining, 1200)
    assert.equal(a.snapshot().waterLeft, 1500)
    a.advance(1200)
    assert.equal(a.snapshot().phase, 'break')
  }
})
test('四轮后长休，休息结束等待手动开始', () => {
  const a = setup()
  for (let i = 1; i <= 4; i++) {
    a.action('seat')
    a.advance(1500)
    const rest = i === 4 ? 900 : 300
    assert.equal(a.snapshot().remaining, rest)
    a.advance(rest)
    assert.equal(a.snapshot().phase, 'ready')
  }
  assert.equal(a.snapshot().rounds, 4)
})
test('补水按累计办公时间提醒，可推迟和记一次', () => {
  const a = setup()
  a.action('seat')
  a.advance(1500)
  a.advance(300)
  a.action('seat')
  a.advance(290)
  assert.equal(a.snapshot().waterDue, false)
  a.advance(10)
  assert.ok(a.snapshot().waterDue)
  a.action('later')
  a.advance(300)
  assert.equal(a.snapshot().waterLeft, 300)
  a.advance(300)
  assert.ok(a.snapshot().waterDue)
  a.action('water')
  assert.equal(a.snapshot().waterLeft, 1800)
  assert.equal(a.saved.entries.filter((e) => e.kind === 'water').length, 1)
})

test('短休提示完整眨眼，走步带运行时不提醒眨眼', () => {
  const notices: string[] = []
  const a = createRhythm(initial(), 10000, (_, body) => notices.push(body))
  a.sample(['mode:1', 'sp:2.5', 'time:20'], 11000)
  a.action('rest')
  assert.equal(notices.length, 0)
  a.sample(['mode:1', 'sp:0.0', 'time:0'], 14000)
  assert.match(notices[0], /完整眨眼/)
})

test('三种模式固定可选，切换本身不启动计时或走步机', () => {
  const a = setup()
  for (const [key, plan, remaining] of [
    ['planWalk', 'walk', 1800],
    ['planSeat', 'seat', 1500],
    ['planFlow', 'flow', 1800],
  ] as const) {
    a.action(key)
    const s = a.snapshot()
    assert.equal(s.phase, 'ready')
    assert.equal(s.plan, plan)
    assert.equal(s.remaining, remaining)
    assert.equal(s.auto, false)
  }
  a.action('planSeat')
  a.action('seat')
  a.advance(1800)
  assert.equal(a.snapshot().phase, 'ready')
  assert.equal(a.snapshot().plan, 'seat')
  assert.equal(a.snapshot().remaining, 1500)
  a.action('planWalk')
  assert.equal(a.snapshot().next, 'walk')
})
test('单次走步和遥控器启动均保留到时停机，休息后不自动坐姿计时', () => {
  for (const fromApp of [true, false]) {
    const a = setup()
    if (fromApp) a.action('planWalk')
    a.read(0, 0)
    for (let i = 10; i <= 1800; i += 10) {
      a.advance(10)
      assert.equal(a.read(i, 2.5, fromApp), i === 1800)
    }
    a.read(1800, 0)
    a.confirm(true)
    assert.equal(a.snapshot().continueSeated, false)
    a.advance(300)
    assert.equal(a.snapshot().plan, fromApp ? 'walk' : 'flow')
    assert.equal(a.snapshot().phase, 'ready')
  }
})
test('自动流程在提前停机、锁屏、外出、停机未确认或切换模式后不自动计时', () => {
  for (const reason of ['early', 'lock', 'away', 'failure', 'switch']) {
    const a = setup()
    a.read(0, 0)
    const until = reason === 'early' ? 20 : 1800
    for (let i = 10; i <= until; i += 10) {
      a.advance(10)
      a.read(i)
    }
    a.read(until, 0)
    if (reason !== 'early') a.confirm(reason !== 'failure')
    if (reason === 'away') {
      a.action('away')
      a.action('resume')
    }
    if (reason === 'switch') a.action('planSeat')
    a.advance(300, 0, reason === 'lock')
    assert.equal(a.snapshot().phase, reason === 'early' ? 'away' : 'ready')
  }
})
test('已走12分钟，离开3分钟，继续18分钟，机器清零或保留时钟均只停一次', () => {
  for (const keep of [true, false]) {
    const a = setup()
    a.read(0, 0)
    for (let t = 10; t <= 720; t += 10) {
      a.advance(10)
      assert.equal(a.read(t), false)
    }
    a.read(keep ? 720 : 0, 0)
    const water = a.snapshot().waterLeft
    for (let i = 0; i < 18; i++) {
      a.advance(10)
      a.read(keep ? 720 : 0, 0)
      assert.equal(a.snapshot().remaining, 1080)
      assert.ok(a.snapshot().pausedWalk)
      assert.equal(a.snapshot().waterLeft, water)
    }
    const base = keep ? 720 : 0
    for (let t = 10; t <= 1080; t += 10) {
      a.advance(10)
      assert.equal(a.read(t + base), t === 1080)
      assert.equal(a.snapshot().elapsed, 720 + t)
      assert.equal(a.snapshot().segmentSeconds, t)
      assert.equal(a.snapshot().stopAt, 1080 + base)
    }
    a.read(0, 0)
    a.confirm(true)
    assert.ok(a.snapshot().continueSeated)
    assert.equal(a.snapshot().rounds, 1)
    assert.equal(a.saved.entries.filter((e) => e.kind === 'command').length, 1)
    const pause = a.saved.entries.find((e) => e.kind === 'away')
    assert.equal(pause?.label, '走步暂停')
    a.advance(300)
    assert.equal(a.snapshot().phase, 'seat')
  }
})
test('多次临时停止与取消续走都保留进度，结束后下次从零开始', () => {
  const a = setup()
  a.action('planWalk')
  a.read(0, 0)
  for (let i = 1; i <= 3; i++) {
    for (let t = 5; t <= 30; t += 5) {
      a.advance(5)
      a.read(t)
    }
    a.read(30, 0)
    a.advance(10)
    a.read(0, 0)
    a.action('resume')
    assert.ok(a.snapshot().pausedWalk)
    assert.equal(a.snapshot().remaining, 1800 - i * 30)
    assert.equal(a.snapshot().plan, 'walk')
  }
  a.action('end')
  assert.equal(a.snapshot().remaining, 1800)
  assert.equal(a.snapshot().pausedWalk, false)
  a.advance(5)
  a.read(5)
  assert.equal(a.snapshot().elapsed, 5)
  assert.equal(a.snapshot().stopAt, 1800)
})
test('走步时掉线不能当作正常暂停，不能续接旧停机命令', () => {
  const a = setup()
  a.read(0, 0)
  a.advance(5)
  a.read(5)
  a.disconnect()
  assert.equal(a.snapshot().pausedWalk, false)
  a.advance(5)
  a.read(10)
  assert.equal(a.snapshot().auto, false)
})
test('减速时网络中断，重连看到停稳且设备保留了 8:52 时恢复为 21:08', () => {
  const a = setup()
  a.read(0, 0)
  for (let i = 10; i <= 530; i += 10) {
    a.advance(10)
    a.read(i)
  }
  a.disconnect()
  assert.equal(a.snapshot().pausedWalk, false)
  a.advance(80)
  assert.equal(a.read(532, 0), false)
  assert.equal(a.snapshot().remaining, 1268)
  assert.ok(a.snapshot().pausedWalk)
  assert.equal(a.snapshot().auto, false)
  const b = createRhythm(a.saved, a.snapshot().now, () => {})
  b.sample(['sp:0', 'time:532', 'mode:1'], a.snapshot().now + 1000)
  assert.ok(b.snapshot().pausedWalk)
  b.action('end')
  assert.equal(a.saved.hold, undefined)
})
test('暂停后用遥控器重新开始按新一轮算', () => {
  const a = setup()
  a.read(0, 0)
  a.advance(10)
  a.read(10)
  a.read(10, 0)
  a.advance(5)
  a.read(5, 2.5, false)
  assert.equal(a.snapshot().remaining, 1795)
  assert.equal(a.snapshot().plan, 'flow')
  assert.equal(a.snapshot().stopAt, 1800)
})

test('连续丢包 23 秒后机器计时吻合，静默恢复且仍按原定时停机', () => {
  const a = setup()
  a.read(0, 0)
  for (let t = 5; t <= 120; t += 5) {
    a.advance(5)
    a.read(t)
  }
  const fail = () => a.readFailed(a.snapshot().now)
  a.advance(4)
  fail()
  a.advance(8)
  fail()
  a.advance(11)
  assert.equal(a.snapshot().online, false)
  assert.equal(a.snapshot().phase, 'walk')
  assert.equal(a.read(143), false)
  assert.equal(a.snapshot().remaining, 1657)
  assert.equal(a.snapshot().online, true)
  assert.equal(a.snapshot().auto, true)
  assert.deepEqual(a.notices, [])
  assert.equal(
    a.saved.entries.some((e) => e.kind === 'warn'),
    false,
  )
  for (let t = 150; t <= 1800; t += 10) {
    a.advance(t === 150 ? 7 : 10)
    assert.equal(a.read(t), t === 1800)
  }
})
test('持续失联只提醒一次自动停机失效，恢复时不补发指令且保留自动流程', () => {
  const a = setup()
  a.read(0, 0)
  a.advance(10)
  a.read(10)
  a.readFailed(a.snapshot().now)
  a.advance(45)
  assert.deepEqual(a.notices, [])
  a.advance(1)
  a.readFailed(a.snapshot().now)
  a.advance(50)
  assert.equal(a.read(106), false)
  assert.equal(a.snapshot().auto, false)
  a.readFailed(a.snapshot().now)
  a.advance(60)
  assert.deepEqual(a.notices, ['自动停机已失效'])
  assert.deepEqual(a.urgent, ['自动停机已失效'])
  assert.equal(a.snapshot().plan, 'flow')
})
test('失联 66 秒后设备计时接得上，恢复自动停机，满 30 分钟只停一次', () => {
  const a = setup()
  a.read(109, 0)
  for (let t = 1; t <= 373; t++) {
    a.advance(1)
    a.read(109 + t)
  }
  a.advance(1)
  a.readFailed(a.snapshot().now)
  a.advance(50)
  assert.deepEqual(a.notices, ['自动停机已失效'])
  assert.equal(a.snapshot().phase, 'ready')
  assert.ok(a.isRecovering())
  a.advance(16)
  assert.equal(a.read(109 + 441, 2.5, false), false)
  assert.equal(a.snapshot().auto, true)
  assert.equal(a.snapshot().elapsed, 441)
  assert.deepEqual(a.notices, ['自动停机已失效', '自动停机已恢复'])
  assert.deepEqual(a.urgent, a.notices)
  for (let t = 442; t <= 1800; t++) {
    a.advance(1)
    assert.equal(a.read(109 + t, 2.5, false), t === 1800)
  }
  assert.equal(a.saved.entries.filter((e) => e.kind === 'command').length, 1)
  assert.equal(a.notices.includes('已走满 30 分钟'), false)
  a.read(1910, 0, false)
  a.confirm(true)
  assert.equal(a.snapshot().continueSeated, true)
})
test('失联后无法确认是同一轮时不恢复自动停机', () => {
  for (const kind of [
    'late',
    'cleared',
    'jump',
    'mode',
    'off',
    'sleep',
    'ending',
  ]) {
    const a = setup()
    const before = kind === 'ending' ? 1690 : 100
    a.read(0, 0)
    for (let t = 10; t <= before; t += 10) {
      a.advance(10)
      a.read(t)
    }
    const now = a.snapshot().now
    const away = kind === 'late' ? 91 : 60
    if (kind === 'sleep') a.tick(now + away * 1000, 0)
    else {
      a.readFailed(now)
      a.advance(away)
    }
    if (kind === 'off') {
      a.action('stop', false)
      a.action('stop', true)
    }
    const seconds =
      kind === 'cleared' ? 5 : before + away + (kind === 'jump' ? 4 : 0)
    a.sample(
      ['mode:' + (kind === 'mode' ? 0 : 1), 'time:' + seconds, 'sp:2.5'],
      a.snapshot().now,
    )
    assert.equal(a.snapshot().auto, false, kind)
    assert.deepEqual(a.notices.filter((n) => n.startsWith('自动停机')), [
      '自动停机已失效',
    ])
  }
})
test('没有自动停机的走步满 30 分钟提醒一次，关闭自动停机时不提醒', () => {
  for (const stop of [true, false]) {
    const a = setup()
    a.action('drink', 0)
    a.action('stop', stop)
    a.read(600, 2.5, false)
    for (let t = 610; t <= 2400; t += 10) {
      a.advance(10)
      assert.equal(a.read(t, t > 2000 ? 3 : 2.5, false), false)
      assert.equal(a.notices.length, stop && t >= 1800 ? 1 : 0)
    }
    assert.deepEqual(a.urgent, stop ? ['已走满 30 分钟'] : [])
  }
})
test('走步中失联时加快重连，超过 90 秒或没在走步时照常', () => {
  const a = setup()
  assert.equal(a.isRecovering(), false)
  a.read(0, 0)
  assert.equal(a.isRecovering(), false)
  a.advance(10)
  a.read(10)
  a.readFailed(a.snapshot().now)
  a.advance(90)
  assert.equal(a.isRecovering(), true)
  a.readFailed(a.snapshot().now)
  a.advance(1)
  assert.equal(a.isRecovering(), false)
})
test('丢包期间计时回退或跳变时撤销托管，不能接管另一轮', () => {
  for (const time of [2, 100, 300]) {
    const a = setup()
    a.read(0, 0)
    for (let t = 10; t <= 100; t += 10) {
      a.advance(10)
      a.read(t)
    }
    a.readFailed(a.snapshot().now)
    a.advance(23)
    assert.equal(a.read(time), false)
    assert.equal(a.snapshot().auto, false)
    a.advance(5)
    a.read(time + 5)
    assert.deepEqual(a.notices, ['自动停机已失效'])
    assert.equal(a.snapshot().plan, 'flow')
  }
})
test('停机前缩短等待，停机指令结果未知立即提示', () => {
  for (const confirm of [false, true]) {
    const a = setup()
    a.read(0, 0)
    for (let t = 10; t <= (confirm ? 1800 : 1780); t += 10) {
      a.advance(10)
      a.read(t)
    }
    a.readFailed(a.snapshot().now)
    if (!confirm) a.advance(16)
    assert.equal(a.notices.at(-1), confirm ? '停机未确认' : '自动停机已失效')
  }
})
test('短暂掉线后读到已停稳只保留暂停进度，不弹窗', () => {
  const a = setup()
  a.read(0, 0)
  a.advance(10)
  a.read(10)
  a.readFailed(a.snapshot().now)
  a.advance(23)
  a.read(12, 0)
  assert.ok(a.snapshot().pausedWalk)
  assert.deepEqual(a.notices, [])
})
test('自动流程掉线过久使停机计时失效后，仍保留模式，满 30 分钟提醒手动停机', () => {
  const a = setup()
  a.action('planFlow')
  a.read(0, 0)
  for (let t = 10; t <= 120; t += 10) {
    a.advance(10)
    a.read(t)
  }
  a.readFailed(a.snapshot().now)
  a.advance(100)
  for (let t = 220; t <= 1800; t += 10) {
    if (t > 220) a.advance(10)
    assert.equal(a.read(t, 2.5, false), false)
    assert.equal(a.snapshot().plan, 'flow')
    assert.equal(a.snapshot().auto, false)
    assert.doesNotMatch(a.snapshot().hint, /手动|遥控器/)
  }
  assert.deepEqual(a.notices, ['自动停机已失效', '已走满 30 分钟'])
  assert.deepEqual(a.urgent, a.notices)
  a.read(1800, 0, false)
  assert.equal(a.snapshot().continueSeated, true)
  a.advance(300)
  assert.equal(a.snapshot().phase, 'seat')
})
test('连续重连不改变选择，重启后仍记住用户选择', () => {
  for (const key of ['planFlow', 'planWalk']) {
    const a = setup()
    a.action(key)
    const chosen = a.snapshot().plan
    a.read(0, 0)
    a.advance(5)
    a.read(5)
    for (let t = 10; t <= 25; t += 5) {
      a.disconnect()
      a.advance(5)
      a.read(t, 2.5, false)
      assert.equal(a.snapshot().plan, chosen)
    }
    const b = createRhythm(a.saved, a.snapshot().now, () => {})
    assert.equal(b.snapshot().plan, chosen)
  }
})

test('A1 保留 109 秒，启动与重开间隔 49 秒后仍按本轮 1800 秒停一次', () => {
  const a = setup()
  a.read(109, 0)
  for (let t = 1; t <= 687; t++) {
    a.advance(1)
    assert.equal(a.read(109 + t, t < 4 ? 0.5 : 2.5), false)
  }
  assert.equal(a.snapshot().elapsed, 687)
  assert.equal(a.snapshot().auto, true)
  const saved = structuredClone(a.saved)
  const start = a.snapshot().now - 687000
  const b = createRhythm(saved, start + 736000, () => {})
  for (let t = 736; t <= 1801; t++) {
    const now = start + t * 1000
    b.tick(now, 0)
    assert.equal(
      b.sample(['mode:1', 'time:' + (109 + t), 'sp:2.5'], now),
      t === 1800,
    )
    assert.equal(b.snapshot().elapsed, t)
    assert.equal(b.snapshot().stopAt, 1909)
  }
  assert.equal(saved.entries.filter((e) => e.kind === 'command').length, 1)
  b.sample(['mode:1', 'time:1911', 'sp:0'], start + 1802000)
  b.confirm(true)
  assert.equal(b.snapshot().continueSeated, true)
})

test('起步才读到旧秒数，暂停后机器清零或保留，目标均为本轮累计 30 分钟', () => {
  for (const base of [0, 829]) {
    const a = setup()
    a.read(0, 0)
    a.advance(1)
    a.read(109, 0.5)
    for (let t = 10; t <= 720; t += 10) {
      a.advance(10)
      a.read(109 + t)
    }
    assert.equal(a.snapshot().auto, true)
    a.read(829, 0)
    assert.equal(a.snapshot().remaining, 1080)
    a.advance(5)
    a.read(base, 0)
    for (let t = 10; t <= 1080; t += 10) {
      a.advance(10)
      assert.equal(a.read(base + t), t === 1080)
    }
    assert.equal(a.snapshot().stopCommand, base ? 'stop:829:1080' : 'stop:1080')
    assert.equal(a.saved.activeWalk, undefined)
  }
})

test('重开时拒绝过期、临近终点、时间不符、模式改变或取消的定时', () => {
  const a = setup()
  a.read(109, 0)
  for (let t = 10; t <= 1680; t += 10) {
    a.advance(10)
    a.read(109 + t)
  }
  for (const [gap, delta, mode] of [
    [91, 91, 1],
    [60, 60, 1],
    [10, 0, 1],
    [5, 5, 0],
    [1, -1, 1],
  ]) {
    const now = a.snapshot().now + gap * 1000
    const b = createRhythm(structuredClone(a.saved), now, () => {})
    assert.equal(
      b.sample(['mode:' + mode, 'sp:2.5', 'time:' + (1789 + delta)], now),
      false,
    )
    assert.equal(b.snapshot().auto, false)
  }
  a.action('stop', false)
  assert.equal(a.saved.activeWalk, undefined)
})

test('续走加速中才清零，保留前一段时间', () => {
  const a = setup()
  a.read(109, 0)
  for (let t = 10; t <= 60; t += 10) {
    a.advance(10)
    a.read(109 + t)
  }
  a.read(169, 0)
  a.advance(1)
  a.read(169, 0.5)
  a.advance(2)
  a.read(2)
  assert.equal(a.snapshot().elapsed, 62)
  assert.equal(a.snapshot().stopCommand, 'stop:1740')
  assert.ok(a.snapshot().auto)
})

test('喝过了只记首次，误触不重置 30 分钟提醒，满 20 分钟可再记', () => {
  const a = setup()
  a.action('seat')
  a.action('water')
  for (let i = 0; i < 10; i++) a.action('water')
  a.advance(1199)
  a.action('water')
  assert.equal(a.snapshot().waterLeft, 601)
  assert.equal(a.saved.entries.filter((e) => e.kind === 'water').length, 1)
  a.advance(1)
  a.action('water')
  assert.equal(a.snapshot().waterLeft, 1800)
  assert.equal(a.saved.entries.filter((e) => e.kind === 'water').length, 2)
})

test('旧版 15 秒内 11 次只统计一次，跨午夜和重开沿用首次有效点击', () => {
  const saved = initial()
  const first = new Date(2026, 11, 17, 23, 55).getTime()
  for (const sec of [0, 2, 4, 5, 9, 10, 11, 11, 12, 13, 15]) {
    const start = first + sec * 1000
    saved.entries.push({ kind: 'water', label: '已喝水', start, end: start })
  }
  saved.entries.push({
    kind: 'reminder',
    label: '饮水提醒',
    start: first + 16000,
    end: first + 16000,
  })
  const b = createRhythm(saved, first + 600000, () => {})
  b.tick(first + 600000, 0)
  b.action('water', undefined, first + 1199999)
  assert.deepEqual(
    countedEntries(saved.entries).map((e) => e.kind),
    ['water', 'reminder'],
  )
  assert.equal(saved.entries.length, 12)
  b.action('water', undefined, first + 1200000)
  assert.deepEqual(
    countedEntries(saved.entries).map((e) => e.start),
    [first, first + 16000, first + 1200000],
  )
})

test('自动流程提前结束休息仅记录实际时长，先专注再等待手动启动', () => {
  const a = setup()
  a.read(0, 0)
  for (let i = 10; i <= 1800; i += 10) {
    a.advance(10)
    a.read(i)
  }
  a.read(1800, 0)
  a.action('finishBreak')
  assert.equal(a.snapshot().phase, 'break')
  a.confirm(true)
  a.advance(42)
  a.action('finishBreak')
  assert.equal(a.snapshot().phase, 'seat')
  assert.equal(a.snapshot().remaining, 1500)
  a.advance(5)
  a.action('finishBreak')
  assert.equal(a.snapshot().remaining, 1495)
  a.advance(1495)
  assert.equal(a.snapshot().phase, 'break')
  a.advance(17)
  a.action('finishBreak')
  assert.equal(a.snapshot().phase, 'ready')
  assert.equal(a.snapshot().next, 'walk')
  assert.equal(a.snapshot().plan, 'flow')
  assert.deepEqual(
    a.saved.entries
      .filter((e) => e.kind === 'break')
      .map((e) => e.end - e.start),
    [42000, 17000],
  )
  assert.equal(a.saved.entries.filter((e) => e.kind === 'command').length, 1)
})

test('走步中可登记，暂停或重开不重置喝水间隔和走步进度', () => {
  const a = setup()
  a.read(0, 0)
  a.advance(10)
  a.read(10)
  a.action('water')
  assert.equal(a.saved.entries.filter((e) => e.kind === 'water').length, 1)
  assert.equal(a.snapshot().waterCooldown, 1200)
  a.read(10, 0)
  a.action('water')
  assert.equal(a.snapshot().waterCooldown, 1200)
  a.advance(120)
  assert.equal(a.snapshot().waterCooldown, 1080)
  const now = a.snapshot().now
  const saved = structuredClone(a.saved)
  const b = createRhythm(saved, now, () => {})
  b.sample(['sp:0', 'mode:1', 'time:10'], now)
  assert.equal(b.snapshot().pausedWalk, true)
  assert.equal(b.snapshot().remaining, 1790)
  assert.equal(b.snapshot().waterCooldown, 1080)
  b.tick(now + 1079999, 0)
  assert.equal(b.snapshot().waterCooldown, 1)
  b.action('water')
  assert.equal(saved.entries.filter((e) => e.kind === 'water').length, 1)
  b.tick(now + 1080000, 0)
  assert.equal(b.snapshot().waterCooldown, 0)
  b.action('water')
  assert.equal(saved.entries.filter((e) => e.kind === 'water').length, 2)
  assert.equal(b.snapshot().remaining, 1790)
})

test('剩余5分21秒续走加速时丢包，验证同一轮后累计到时只停一次并进入坐姿', () => {
  for (const gap of [8, 25, 45]) {
    const a = setup()
    a.read(0, 0)
    for (let i = 1; i <= 1479; i++) {
      a.advance(1)
      a.read(i)
    }
    a.read(1479, 0)
    a.advance(3)
    a.read(700, 0)
    a.advance(1)
    a.read(701, 0.7)
    a.advance(2)
    a.read(703, 1.4)
    assert.ok(a.isRamping())
    const notices = a.notices.length
    a.advance(5)
    a.readFailed(a.snapshot().now)
    a.advance(gap - 5)
    a.read(703 + gap, 2.5)
    assert.equal(a.snapshot().remaining, 318 - gap)
    assert.equal(a.snapshot().stopAt, 1021)
    assert.ok(a.snapshot().auto)
    assert.equal(a.notices.length, notices)
    for (let i = 704 + gap; i <= 1022; i++) {
      a.advance(1)
      assert.equal(a.read(i, 2.5, false), i === 1021)
    }
    assert.equal(a.snapshot().stopCommand, 'stop:700:321')
    a.read(1023, 0)
    a.confirm(true)
    assert.ok(a.snapshot().continueSeated)
    a.advance(300)
    assert.equal(a.snapshot().phase, 'seat')
  }
})

test('加速中重连读到停稳保留暂停，超时、模式变化、计时跳变不接管', () => {
  for (const kind of ['stop', 'late', 'mode', 'jump', 'reset']) {
    const a = setup()
    a.read(0, 0)
    a.advance(10)
    a.read(10)
    a.read(10, 0)
    a.advance(2)
    a.read(12, 1.4)
    a.readFailed(a.snapshot().now)
    a.advance(kind === 'late' ? 46 : 8)
    const seconds =
      kind === 'reset' ? 1 : kind === 'jump' ? 300 : kind === 'late' ? 58 : 20
    assert.equal(
      a.sample(
        [
          'mode:' + (kind === 'mode' ? 0 : 1),
          'time:' + seconds,
          'sp:' + (kind === 'stop' ? 0 : 2.5),
        ],
        a.snapshot().now,
        true,
      ),
      false,
    )
    assert.equal(a.snapshot().auto, false)
    assert.equal(a.isRamping(), false)
    if (kind === 'stop') assert.equal(a.snapshot().pausedWalk, true)
    assert.equal(
      a.notices.filter((title) => title === '自动停机已失效').length,
      kind === 'stop' ? 0 : 1,
    )
  }
})

test('走步时登记仅重置饮水提醒，原速度、自动停机和后续坐姿不变', () => {
  const a = setup()
  a.saved.hydration = 1790
  a.read(0, 0)
  for (let t = 10; t <= 1800; t += 10) {
    a.advance(10)
    assert.equal(a.read(t, t < 20 ? 2.5 : 2.3), t === 1800)
    if (t === 30 || t === 1230) {
      if (t === 30) assert.equal(a.snapshot().waterDue, true)
      const before = a.snapshot()
      a.action('water')
      a.action('water')
      const after = a.snapshot()
      assert.equal(after.waterLeft, 1800)
      assert.equal(after.waterDue, false)
      assert.equal(after.waterCooldown, 1200)
      assert.equal(after.speed, 2.3)
      assert.equal(after.remaining, before.remaining)
      assert.equal(after.stopCommand, before.stopCommand)
      assert.ok(after.auto)
    }
  }
  a.read(1801, 0)
  a.confirm(true)
  assert.equal(a.saved.entries.filter((e) => e.kind === 'water').length, 2)
  assert.equal(a.saved.entries.filter((e) => e.kind === 'command').length, 1)
  assert.ok(a.snapshot().continueSeated)
})

test('未确认起步只计时，运动读数不改写用户所选办公模式', () => {
  for (const key of ['planFlow', 'planSeat', 'planWalk']) {
    const a = setup()
    a.action(key)
    const selected = a.snapshot().plan
    a.read(0, 0)
    a.advance(25)
    a.read(25, 2.5, false)
    assert.equal(a.snapshot().plan, selected)
    assert.equal(a.snapshot().auto, false)
    assert.match(a.saved.launchDiagnostics!.at(-1)!.detail, /仅记录/)
    a.read(26, 0, false)
    assert.equal(a.snapshot().plan, selected)
    assert.equal(a.snapshot().continueSeated, false)
  }
})

test('只读核实超过 20 秒后按本轮真实进度停机，并恢复自动流程', () => {
  const a = setup()
  a.action('planFlow')
  a.read(109, 0)
  a.disconnect()
  a.advance(26)
  a.sample(['mode:1', 'sp:2.5', 'time:132'], a.snapshot().now, true, 109)
  assert.equal(a.snapshot().remaining, 1777)
  assert.ok(a.snapshot().auto)
  for (let t = 24; t <= 1800; t++) {
    a.advance(1)
    assert.equal(a.read(109 + t, 2.5, false), t === 1800)
  }
  a.read(1910, 0, false)
  a.confirm(true)
  assert.equal(a.snapshot().plan, 'flow')
  assert.ok(a.snapshot().continueSeated)
  a.advance(300)
  assert.equal(a.snapshot().phase, 'seat')
})

test('停止请求发出后丢包立即提示，重连读到停稳仍算完成并进入休息', () => {
  for (const kind of ['stopped', 'slowing', 'cleared', 'late']) {
    const a = setup()
    a.read(0, 0)
    for (let t = 10; t <= 1800; t += 10) {
      a.advance(10)
      a.read(t)
    }
    assert.equal(a.snapshot().awaiting, true)
    a.advance(4)
    a.readFailed(a.snapshot().now)
    assert.equal(a.notices.at(-1), '停机未确认')
    assert.ok(a.urgent.includes('停机未确认'))
    a.advance(kind === 'late' ? 121 : 30)
    a.readFailed(a.snapshot().now)
    if (kind === 'slowing') {
      assert.equal(a.read(1834, 0.3), false)
      a.advance(2)
    }
    assert.equal(a.read(kind === 'cleared' ? 0 : 1802, 0), false)
    const done = kind !== 'late'
    assert.equal(a.snapshot().phase, done ? 'break' : 'ready')
    assert.equal(a.snapshot().rounds, done ? 1 : 0)
    assert.equal(a.snapshot().continueSeated, done)
    assert.equal(a.notices.filter((n) => n === '停机未确认').length, 1)
    assert.equal(a.notices.includes('自动停机已失效'), false)
    assert.equal(a.saved.entries.filter((e) => e.kind === 'command').length, 1)
    assert.equal(
      a.saved.entries.filter((e) => e.kind === 'confirmed').length,
      done ? 1 : 0,
    )
  }
})
test('走步中重新开启自动停机时说明本轮不生效，起步确认前切换不提示', () => {
  for (const early of [false, true]) {
    const a = setup()
    a.read(0, 0)
    a.advance(2)
    a.read(2, 1.4)
    if (!early) {
      a.advance(3)
      a.read(5)
    }
    a.action('stop', false)
    a.action('stop', true)
    a.action('stop', true)
    assert.deepEqual(a.notices, early ? [] : ['本轮不会自动停机'])
    a.advance(5)
    a.read(10)
    assert.equal(a.snapshot().auto, early)
  }
})
test('运动中改档或计时回退使自动停机失效时提醒一次', () => {
  for (const [mode, seconds] of [
    [0, 110],
    [1, 3],
  ]) {
    const a = setup()
    a.read(0, 0)
    for (let t = 10; t <= 100; t += 10) {
      a.advance(10)
      a.read(t)
    }
    for (let i = 0; i < 3; i++) {
      a.advance(10)
      a.sample(
        ['mode:' + mode, 'time:' + (seconds + i * 10), 'sp:2.5'],
        a.snapshot().now,
      )
    }
    assert.equal(a.snapshot().auto, false)
    assert.deepEqual(a.notices, ['自动停机已失效'])
  }
})
test('自动停机失效时记录具体原因', () => {
  for (const [kind, expected] of [
    ['timeout', /重连超时/],
    ['jump', /重连后计时不连续 · 设备增加 200 秒 · 实际 23 秒 · 档位 1/],
    ['mode', /计时不连续 · 档位 0 · 设备秒数 110/],
    ['sleep', /休眠或时钟跳变/],
  ] as const) {
    const a = setup()
    a.read(0, 0)
    for (let t = 10; t <= 100; t += 10) {
      a.advance(10)
      a.read(t)
    }
    const now = a.snapshot().now
    if (kind === 'sleep') a.tick(now + 60000, 0)
    else if (kind === 'mode') {
      a.advance(10)
      a.sample(['mode:0', 'time:110', 'sp:2.5'], now + 10000)
    } else {
      a.readFailed(now)
      a.advance(kind === 'timeout' ? 60 : 23)
      if (kind === 'jump') a.read(300)
    }
    assert.equal(a.snapshot().auto, false)
    const log = a.saved.launchDiagnostics ?? []
    assert.ok(log.some((entry) => expected.test(entry.detail)))
  }
})
test('在电脑前但没开始计时，满 10 分钟提醒一次，最多三次', () => {
  const a = setup()
  const count = () => a.notices.length
  a.advance(590)
  assert.equal(count(), 0)
  a.advance(20)
  assert.deepEqual(a.notices, ['还没开始走步'])
  a.advance(7200)
  assert.equal(count(), 3)
  // 离开过再回来重新计算。
  a.advance(10, 300)
  a.advance(590)
  assert.equal(count(), 3)
  a.advance(20)
  assert.equal(count(), 4)
  assert.deepEqual(a.urgent, [])
})
test('走步暂停、暂离和准备坐姿时提醒对应的操作', () => {
  const paused = setup()
  paused.read(0, 0)
  for (let i = 10; i <= 60; i += 10) {
    paused.advance(10)
    paused.read(i)
  }
  paused.advance(5)
  paused.read(62, 0)
  assert.equal(paused.snapshot().pausedWalk, true)
  paused.advance(610)
  assert.equal(paused.notices.at(-1), '走步还在暂停')

  const away = setup()
  away.action('seat')
  away.advance(60)
  away.action('pause')
  away.advance(610)
  assert.equal(away.notices.at(-1), '计时还在暂停')

  const seat = setup()
  seat.action('planSeat')
  seat.advance(610)
  assert.equal(seat.notices.at(-1), '还没开始专注')
})
test('未开始时暂停后不计空档也不提醒，取消暂停或开始后恢复', () => {
  const a = setup()
  a.advance(300)
  a.action('mute', true)
  assert.equal(a.snapshot().muted, true)
  assert.equal(a.snapshot().gap, 0)
  a.advance(3 * 3600)
  // 离开不到 4 小时，例如看电影或吃饭，回来仍是暂停。
  for (let i = 0; i < 3 * 360; i++) a.advance(10, 300 + i * 10)
  a.advance(3600)
  assert.equal(a.snapshot().muted, true)
  assert.equal(a.snapshot().gap, 0)
  assert.deepEqual(a.notices, [])
  a.action('mute', false)
  a.advance(610)
  assert.deepEqual(a.notices, ['还没开始走步'])

  for (const kind of ['seat', 'walk', 'launch', 'away']) {
    const b = setup()
    b.read(0, 0)
    b.action('mute', true)
    if (kind === 'walk') {
      b.advance(10)
      b.read(10)
    } else if (kind === 'launch')
      b.tick(b.snapshot().now + 1000, 0, false, true)
    else b.action(kind)
    assert.equal(b.snapshot().muted, false)
    b.advance(1)
    if (kind !== 'launch') b.action(kind === 'away' ? 'resume' : 'end')
    assert.equal(b.snapshot().muted, false)
  }
})
test('暂停后离开电脑满 4 小时再回来自动恢复提醒，计时中不能暂停', () => {
  for (const kind of ['idle', 'lock', 'sleep']) {
    const a = setup()
    a.action('mute', true)
    let now = a.snapshot().now
    if (kind === 'sleep') a.tick((now += 5 * 3600000), 0)
    else
      for (let i = 0; i < 5 * 360; i++)
        a.tick(
          (now += 10000),
          kind === 'idle' ? 300 + i * 10 : 0,
          kind === 'lock',
        )
    assert.equal(a.snapshot().muted, true)
    for (let i = 0; i < 61; i++) a.tick((now += 10000), 0)
    assert.equal(a.snapshot().muted, false)
    assert.deepEqual(a.notices, ['还没开始走步'])
  }
  const seat = setup()
  seat.action('seat')
  seat.action('mute', true)
  seat.action('end')
  assert.equal(seat.snapshot().muted, false)
})
test('计时、休息、锁屏、离开电脑、正在启动或关闭提醒时不提醒开始', () => {
  const a = setup()
  a.advance(1200, 60)
  assert.equal(a.notices.length, 0)
  a.advance(1200, 0, true)
  assert.equal(a.notices.length, 0)
  a.advance(590)
  a.tick(a.snapshot().now + 10000, 0, false, true)
  a.advance(590)
  assert.equal(a.notices.length, 0)
  a.action('nudge', 0)
  a.advance(3600)
  assert.equal(a.notices.length, 0)
  a.action('nudge', 5)
  a.advance(290)
  assert.equal(a.notices.length, 0)
  a.action('seat')
  a.advance(1500)
  a.advance(300)
  assert.equal(a.snapshot().phase, 'ready')
  assert.equal(a.notices.includes('还没开始专注'), false)
  a.advance(310)
  assert.equal(a.notices.at(-1), '还没开始专注')
})
test('旧记录没有新设置时使用默认值，其他设置不变', () => {
  const saved = initial()
  saved.prefs.focus = 40
  delete (saved.prefs as Partial<typeof saved.prefs>).nudge
  const app = createRhythm(saved, Date.now(), () => {})
  assert.equal(app.snapshot().prefs.nudge, 10)
  assert.equal(app.snapshot().prefs.focus, 40)
  assert.equal(saved.prefs.nudge, 10)
})
test('空档时间从停止计时起累加，提醒和切换模式不清零，离开或开始后清零', () => {
  const a = setup()
  const gap = () => a.snapshot().gap
  a.advance(599)
  assert.equal(gap(), 600)
  assert.equal(a.notices.length, 1)
  a.advance(60)
  a.action('planWalk')
  a.advance(10)
  assert.equal(gap(), 670)
  // 正在启动时照常累加，只推迟提醒。
  a.tick(a.snapshot().now + 10000, 0, false, true)
  assert.equal(gap(), 680)
  a.advance(590)
  assert.equal(a.notices.length, 1)
  a.advance(10, 0, true)
  assert.equal(gap(), 0)
  a.advance(30)
  assert.equal(gap(), 30)
  a.advance(10, 300)
  assert.equal(gap(), 0)
  a.advance(30)
  a.tick(a.snapshot().now + 3600000, 0)
  assert.equal(gap(), 0)
  a.advance(30)
  a.action('seat')
  a.advance(10)
  assert.equal(gap(), 0)
  a.action('pause')
  a.advance(20)
  assert.equal(gap(), 20)
})
test('改提醒时间后从当前重新等待，不立即弹出', () => {
  const a = setup()
  a.advance(500)
  a.action('nudge', 5)
  a.advance(290)
  assert.equal(a.notices.length, 0)
  a.advance(10)
  assert.equal(a.notices.length, 1)
  assert.equal(a.snapshot().gap, 801)
})
