import { readSteps, recordSteps, type StepLog } from './steps.ts'
import { newTimer } from './timer.ts'
import { parseStats } from './status.ts'

export const defaults = {
  focus: 25,
  rest: 5,
  long: 15,
  drink: 30,
  idle: 5,
  nudge: 10,
  sound: true,
  stop: true,
}
export const ranges = {
  focus: [15, 20, 25, 30, 35, 40, 45, 50],
  rest: [3, 5, 8, 10],
  long: [10, 15, 20, 25],
  drink: [0, 30, 45, 60, 90],
  idle: [0, 3, 5, 10, 15],
  nudge: [0, 5, 10, 15, 30],
}
export type Phase = 'ready' | 'seat' | 'walk' | 'break' | 'away'
export interface Entry {
  start: number
  end: number
  kind: string
  label: string
  speed?: number
}
const drinkIntervalMs = 20 * 60 * 1000
// 停止请求发出后，最多等待这么久来重连并确认停稳。
const stopCheckSeconds = 120
// 失联或退出后，最多间隔这么久仍可凭设备计时认出同一轮走步。
const restoreSeconds = 90
// 暂停后离开电脑这么久再回来，视为重新开始办公。
const muteResetMs = 4 * 60 * 60 * 1000

// 旧版本的连点保留在原始日志中。统计、导出和下次允许记录的时间只看有效点击。
export function countedEntries(entries: Entry[]) {
  let nextDrinkAt = -Infinity
  return entries.filter((entry) => {
    if (entry.kind !== 'water') return true
    if (entry.start < nextDrinkAt) return false
    nextDrinkAt = entry.start + drinkIntervalMs
    return true
  })
}

interface WalkHold {
  at: number
  total: number
  device: number
  plan: 'walk' | 'flow'
}
export interface Saved {
  launchDiagnostics?: { at: number; detail: string }[]
  steps?: StepLog
  selection?: 'seat' | 'walk' | 'flow'
  activeWalk?: WalkHold & { baseline: number; flowStarted: boolean }
  hold?: WalkHold
  prefs: typeof defaults
  entries: Entry[]
  hydration: number
  rounds: number
  day: string
}
export function dateKey(ms: number) {
  const d = new Date(ms)
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0'),
  ].join('-')
}
export function initial(): Saved {
  return {
    prefs: { ...defaults },
    entries: [],
    hydration: 0,
    rounds: 0,
    day: '',
  }
}
export function createRhythm(
  saved: Saved,
  now: number,
  // urgent 表示锁屏时也要送达，用于与走步带安全有关的提醒。
  alert: (title: string, body: string, urgent?: boolean) => void,
) {
  // 旧记录里没有后来新增的设置，用默认值补齐。
  const prefs = (saved.prefs = { ...defaults, ...saved.prefs })
  const lastDrink = countedEntries(saved.entries).findLast(
    (entry) => entry.kind === 'water',
  )
  let nextDrinkAt = lastDrink ? lastDrink.start + drinkIntervalMs : 0
  const stepLog = (saved.steps ??= { days: {} })
  let deviceSteps: number | undefined
  let plan: 'seat' | 'walk' | 'flow' = saved.selection ?? 'flow'
  let interruptedWalk = false
  let flowStarted = false
  let continueSeated = false
  let phase: Phase = 'ready',
    next = plan === 'seat' ? 'seat' : 'walk',
    start = now,
    duration = prefs.focus * 60
  let last = now,
    lastReading = 0,
    speed = 0,
    elapsed = 0,
    reconnecting = false,
    ramping = false,
    online = false,
    auto = false
  let hint = '正在连接走步机',
    check = newTimer(),
    awaiting = false,
    stopUnread = false,
    canArm = false,
    notified = false
  // 空档：在电脑前但没有计时的连续秒数。另记本段已提醒的次数和上次提醒时的空档。
  let gap = 0,
    nudges = 0,
    nudgedAt = 0,
    nudgeStart = now
  // 不办公但仍在用电脑时，暂停空档计时和开始提醒。
  let muted = false,
    presentAt = now
  let remindedAt = 0,
    warning = 0,
    awayKind = '暂离',
    savedSeat = 0,
    pauseAt = 0
  // 机器可能清零或保留上一段秒数。本轮时长 = 机器秒数 + 上段已走时长 − 起步前机器秒数。
  let pausedWalk = false,
    offset = 0,
    baseline = 0,
    stoppedAt = 0
  let oldWalk = 0,
    sampleTime = 0
  const add = (kind: string, label: string, a = now, b = now, v?: number) => {
    saved.entries.push({ kind, label, start: a, end: b, speed: v })
  }
  function close(end = now) {
    if (end <= start || phase === 'ready') return
    add(
      phase,
      phase === 'seat'
        ? '坐姿专注'
        : phase === 'break'
          ? '离屏休息'
          : phase === 'away'
            ? awayKind
            : '走步办公',
      start,
      end,
      phase === 'walk' ? speed : undefined,
    )
  }
  function change(to: Phase, seconds = 0, at = now) {
    close(at)
    phase = to
    start = at
    duration = seconds
  }
  function away(reason: string, at = now) {
    if (phase === 'walk' || phase === 'away') return
    continueSeated = false
    savedSeat =
      phase === 'seat' ? Math.max(0, duration - (at - start) / 1000) : 0
    change('away', 0, at)
    awayKind = reason
    pauseAt = at
  }
  function waterReminderDue(grace = 0) {
    return (
      prefs.drink > 0 &&
      saved.hydration + grace >= prefs.drink * 60 &&
      (!notified || saved.hydration - remindedAt >= 900)
    )
  }
  function markReminder() {
    remindedAt = saved.hydration
    notified = true
    add('reminder', '饮水提醒')
  }
  function finish(done: boolean) {
    if (done) {
      saved.rounds++
      add('round', phase === 'walk' ? '完成走步' : '完成坐姿')
    }
    continueSeated =
      plan === 'flow' &&
      phase === 'walk' &&
      done &&
      flowStarted &&
      (awaiting || elapsed >= 1800)
    flowStarted = false
    next = plan === 'seat' || continueSeated ? 'seat' : 'walk'
    const long = done && saved.rounds % 4 === 0
    const minutes = long ? prefs.long : prefs.rest
    // 停机预警优先，停稳后把到点的饮水提示合并到休息通知。
    if (waterReminderDue(phase === 'walk' && done ? 10 : 0)) markReminder()
    change('break', minutes * 60)
    alert(
      (long ? '长休息' : '离屏休息') + (notified ? ' · 记得喝水' : ''),
      minutes +
        ' 分钟 · 看看远处，轻轻完整眨眼几次' +
        (continueSeated ? '，随后自动开始坐姿专注' : ''),
    )
  }
  function finishBreak(locked: boolean) {
    const seated = continueSeated && !locked && !awaiting
    continueSeated = false
    if (seated) {
      change('seat', prefs.focus * 60)
      alert(
        '坐姿专注已开始',
        prefs.focus + ' 分钟 · 请坐下办公，离开时可点暂停。',
      )
    } else {
      change('ready', prefs.focus * 60)
      if (!locked)
        alert(
          '休息结束',
          plan === 'flow'
            ? '站稳后再点击开始走步。'
            : '本轮已结束，可自由选择下一轮。',
        )
    }
  }
  // 已读到起步运动后允许短暂丢包，发令和停机确认仍单独处理。
  function maxGap() {
    if (awaiting || stopUnread) return stopCheckSeconds
    return reconnecting && phase === 'walk' && elapsed < 1695 ? 45 : 15
  }
  function readFailed(time: number) {
    now = time
    if (!online || phase !== 'walk') {
      disconnect(now, '重连超时')
      return
    }
    // 停止请求已发出但没读到结果。立即提示并保留本轮，重连后只读确认，不补发指令。
    if (awaiting) {
      awaiting = false
      stopUnread = true
      warnStop()
    }
    reconnecting = true
    if (time < lastReading || time - lastReading > maxGap() * 1000)
      disconnect(lastReading, '重连超时')
  }
  function nudge() {
    if (phase === 'ready')
      alert(
        next === 'walk' ? '还没开始走步' : '还没开始专注',
        next === 'walk'
          ? '打开步间，站稳后点击开始。'
          : '打开步间，点击开始坐姿专注。',
      )
    else
      alert(
        pausedWalk ? '走步还在暂停' : '计时还在暂停',
        pausedWalk
          ? '站稳后点「继续走步」，不走了可点「结束本轮」。'
          : '打开步间，点「我回来了」继续。',
      )
  }
  // 忘记开始、忘记续走或回来后忘记恢复时提醒。离开过或开始计时后，空档清零。
  function updateGap(idle: number, left: boolean, launching: boolean) {
    const present = !left && idle < 300
    const returned = present && now - presentAt >= muteResetMs
    if (phase !== 'ready' || launching || returned) muted = false
    if (present) presentAt = now
    if ((phase !== 'ready' && phase !== 'away') || !present || muted) {
      gap = nudges = nudgedAt = 0
      return
    }
    gap += (now - last) / 1000
    if (launching || start !== nudgeStart) {
      nudges = 0
      nudgedAt = gap
      nudgeStart = start
      return
    }
    if (
      !prefs.nudge ||
      nudges >= 3 ||
      idle >= 60 ||
      gap - nudgedAt < prefs.nudge * 60
    )
      return
    nudgedAt = gap
    nudges++
    nudge()
  }
  function tick(
    time: number,
    idle: number,
    locked = false,
    launching = false,
  ) {
    now = time
    const delta = (now - last) / 1000
    const jumped = delta > 15 || delta < 0
    if (jumped) {
      if (phase === 'walk') disconnect(lastReading, '电脑休眠或时钟跳变')
      if (phase === 'seat' || phase === 'break') away('电脑休眠', last)
      if (phase === 'ready') start = now
      last = now
    }
    if (saved.day !== dateKey(now)) {
      saved.day = dateKey(now)
      saved.hydration = 0
      saved.rounds = 0
      if (phase === 'ready') next = plan === 'seat' ? 'seat' : 'walk'
      notified = false
    }
    if (online && now - lastReading > maxGap() * 1000)
      disconnect(lastReading, '重连超时')
    if (
      phase === 'seat' &&
      (locked ||
        (prefs.idle > 0 &&
          Math.min(idle, (now - start) / 1000) >= prefs.idle * 60))
    )
      away(locked ? '锁屏暂离' : '无操作暂离')
    if ((phase === 'seat' || phase === 'walk') && prefs.drink) {
      saved.hydration += Math.max(0, (now - last) / 1000)
      if (
        waterReminderDue() &&
        !(phase === 'seat' && now - start >= duration * 1000) &&
        !(phase === 'walk' && elapsed >= 1730)
      ) {
        markReminder()
        alert(
          '喝水时间',
          phase === 'walk'
            ? '喝过水后可以直接登记，无需暂停计时。'
            : '放下手头的事，按需喝几口水。',
        )
      }
    }
    updateGap(idle, locked || jumped, launching)
    last = now
    if (phase === 'seat' && now - start >= duration * 1000) finish(true)
    else if (phase === 'break' && now - start >= duration * 1000)
      finishBreak(locked)
  }
  let pending = saved.hold
  function hold(): WalkHold {
    return {
      at: now,
      total: elapsed,
      device: elapsed - offset,
      plan: plan === 'flow' ? 'flow' : 'walk',
    }
  }
  function pauseWalk(quiet = false) {
    change('away', 1800)
    awayKind = '走步暂停'
    pausedWalk = true
    stoppedAt = elapsed - offset
    next = 'walk'
    savedSeat = 0
    saved.hold = hold()
    if (!quiet && !reconnecting)
      alert(
        '走步已暂停',
        '本轮进度已保留。回来站稳后点「继续走步」。',
        true,
      )
  }
  function warnStop() {
    add('warn', '停机未确认')
    alert('停机未确认', '未能确认走步带已停止，请检查设备。', true)
  }
  function warnAutoLost() {
    alert(
      '自动停机已失效',
      '无法确认本轮走步状态，不会自动停机，请手动停机。',
      true,
    )
  }
  function disconnect(end = now, reason = '未能核实本次启动') {
    const active = phase === 'walk' || awaiting
    if (active) interruptedWalk = true
    // 只是太久没读到时保留进度，重连后凭设备计时核对是否同一轮。
    if (reason !== '重连超时') delete saved.activeWalk
    const stopping = awaiting
    const lostAuto = phase === 'walk' && !stopping && (auto || ramping)
    reconnecting = false
    stopUnread = false
    if (phase === 'walk') {
      if ((auto || ramping) && !awaiting && elapsed > 0 && elapsed < 1790) {
        pending = hold()
        saved.hold = pending
      }
      change('ready', prefs.focus * 60, Math.min(end, lastReading))
      next = 'walk'
    }
    speed = 0
    online = false
    auto = false
    awaiting = false
    ramping = false
    check = newTimer()
    hint = '设备离线 · 正在重连'
    if (active) diagnose('运动中断 · ' + reason)
    if (stopping) warnStop()
    else if (active) add('warn', '运动读数中断')
    if (lostAuto) warnAutoLost()
  }
  function sample(
    raw: unknown,
    time: number,
    fromApp = false,
    verifiedBaseline?: number,
  ) {
    now = time
    const s = parseStats(raw)
    if (!s) {
      disconnect(now, '读数无效')
      return false
    }
    if (online && (now - lastReading > maxGap() * 1000 || time < lastReading))
      disconnect(lastReading, '重连超时')
    const gap = maxGap()
    if (reconnecting && s.speed > 0) {
      const actual = s.elapsed - (oldWalk - offset)
      const expected = (time - lastReading) / 1000
      if (
        s.mode !== 1 ||
        actual < 0 ||
        Math.abs(actual - expected) > 3 ||
        (expected > 15 && actual < 1)
      )
        disconnect(
          lastReading,
          '重连后计时不连续 · 设备增加 ' +
            actual +
            ' 秒 · 实际 ' +
            Math.round(expected) +
            ' 秒 · 档位 ' +
            s.mode,
        )
    }
    if (pending) {
      const h = pending
      pending = undefined
      delete saved.hold
      const extra = s.elapsed - h.device
      const matching = s.elapsed > 0 && Math.abs(extra) <= 15
      if (
        phase === 'ready' &&
        !s.speed &&
        now >= h.at &&
        now - h.at <= 1800000 &&
        (matching || s.elapsed === 0)
      ) {
        const total = h.total + (matching ? extra : 0)
        if (
          Number.isSafeInteger(total) &&
          total > 0 &&
          total < 1790 &&
          Number.isSafeInteger(h.device) &&
          h.device >= 0
        ) {
          plan = saved.selection ?? h.plan
          elapsed = total
          offset = h.total - h.device
          pauseWalk(true)
        }
      }
    }
    // 只有上次确实在执行定时停机，且设备增量与失联或退出时长吻合，才恢复同一轮。
    const h = saved.activeWalk
    const reopened = lastReading === 0
    delete saved.activeWalk
    const secondsAway = h ? (now - h.at) / 1000 : 0
    const delta = h ? s.elapsed - h.device : 0
    const restore =
      h &&
      phase === 'ready' &&
      prefs.stop &&
      s.mode === 1 &&
      s.speed > 0 &&
      secondsAway >= 0 &&
      secondsAway <= restoreSeconds &&
      delta >= 0 &&
      Math.abs(delta - secondsAway) <= 3 &&
      [h.device, h.total, h.baseline].every(Number.isSafeInteger) &&
      h.baseline >= 0 &&
      h.device >= h.baseline &&
      h.total >= h.device - h.baseline &&
      h.total + delta < 1740 &&
      (h.plan === 'flow' || h.plan === 'walk')
    const rejoined =
      interruptedWalk || (lastReading === 0 && plan === 'flow' && s.speed > 0)
    interruptedWalk = false
    const was = phase === 'walk'
    const wasAuto = auto
    const resuming = pausedWalk && s.speed > 0 && fromApp
    if (
      !was &&
      fromApp &&
      verifiedBaseline !== undefined &&
      s.mode === 1 &&
      s.speed > 0
    ) {
      baseline = verifiedBaseline
      offset = (resuming ? elapsed : 0) - baseline
      check = newTimer(undefined, now / 1000)
      add('timer', '重连已核实本次启动')
    } else if (restore && h) {
      check = newTimer(h)
      plan = saved.selection ?? h.plan
      flowStarted = h.flowStarted
      baseline = h.baseline
      offset = h.total - h.device
    } else if (
      was &&
      fromApp &&
      !auto &&
      s.speed > 0 &&
      s.elapsed < baseline &&
      s.elapsed <= 20
    ) {
      // 起步加速中才清零时，保留上段已走时长。
      offset += baseline
      baseline = 0
    } else if (!was && s.speed > 0) {
      // A1 停稳后可能保留累计值。只有刚观察到静止才允许扣除旧秒数。
      const fresh = online && speed === 0 && now - lastReading <= 15000
      const retained = s.elapsed >= stoppedAt && s.elapsed - stoppedAt <= 20
      baseline =
        fresh && retained
          ? stoppedAt
          : fresh && fromApp && s.elapsed > 20
            ? s.elapsed
            : 0
      offset = (resuming ? elapsed : 0) - baseline
    }
    let signal
    try {
      signal = check(
        now / 1000,
        raw,
        1800 - offset,
        baseline,
        restore ? restoreSeconds : gap,
        // 只对断线前已确认起步、重连后秒数连续的同一段延长速度确认窗口。
        (verifiedBaseline !== undefined || (ramping && reconnecting)) &&
          fromApp &&
          s.speed === 2.5,
      )
    } catch {
      disconnect(lastReading, '读数间隔异常')
      return false
    }
    canArm = signal === 'waiting'
    deviceSteps = readSteps(raw)
    if (deviceSteps !== undefined)
      recordSteps(stepLog, dateKey(now), deviceSteps, s.elapsed, s.speed > 0)
    online = true
    lastReading = now
    if (s.speed === 0) {
      stoppedAt = s.elapsed
      if (was) {
        const finalSeconds = s.elapsed + offset
        elapsed =
          finalSeconds >= oldWalk && finalSeconds - oldWalk <= 15
            ? finalSeconds
            : oldWalk
        if (elapsed > 0 && elapsed < 1790 && !awaiting && (auto || ramping)) {
          pauseWalk()
        } else {
          finish(elapsed >= 1795 || awaiting)
          if (stopUnread) add('confirmed', '重连后确认已停稳')
        }
      }
      auto = false
      ramping = false
      stopUnread = false
      speed = 0
      warning = 0
      reconnecting = false
      hint = s.mode === 2 ? '待机' : '已停稳'
      return false
    }
    reconnecting = false
    if (was && s.elapsed + offset < oldWalk) {
      offset = 0
      baseline = 0
    }
    elapsed = s.elapsed + offset
    if (!was || elapsed < oldWalk || (was && now - sampleTime > gap * 1000)) {
      if (was) close(sampleTime)
      else close()
      // 运动来源决定后续流程，设备读数不能改写用户选中的办公模式。
      if (!restore && (!rejoined || fromApp))
        flowStarted = fromApp && plan === 'flow'
      pausedWalk = false
      delete saved.hold
      continueSeated = false
      phase = 'walk'
      start = now
      duration = 1800
      warning = 0
      auto = false
      savedSeat = 0
    } else if (s.speed !== speed) {
      close()
      start = now
    }
    ramping = signal === 'waiting' && fromApp && prefs.stop && s.speed < 2.5
    speed = s.speed
    oldWalk = elapsed
    sampleTime = now
    if (
      (signal === 'start' || (restore && signal === 'walking')) &&
      prefs.stop
    ) {
      auto = true
      add(
        'timer',
        (restore ? '恢复' : '启用') +
          '自动停机 · 设备目标 ' +
          (1800 - offset) +
          ' 秒',
      )
      // 失联时已请用户手动停机，恢复后要更正。
      if (restore && !reopened)
        alert(
          '自动停机已恢复',
          '已重新连上走步机，累计走满 30 分钟会自动停机。',
          true,
        )
    } else if (!was && signal === 'ignore' && prefs.stop) {
      add('timer', '未确认新起步 · 仅记录走步时间')
      diagnose(
        '仅记录 · 模式 ' +
          plan +
          ' · 设备秒数 ' +
          s.elapsed +
          ' · 速度 ' +
          s.speed,
      )
    }
    if (signal === 'cancel' || signal === 'ignore' || !prefs.stop) {
      if (wasAuto) {
        add('warn', '运动计时不连续')
        diagnose(
          '计时不连续 · 档位 ' + s.mode + ' · 设备秒数 ' + s.elapsed,
        )
        warnAutoLost()
      }
      auto = false
    }
    if (auto && signal !== 'due')
      saved.activeWalk = { ...hold(), baseline, flowStarted }
    hint = awaiting
      ? '正在核实停机'
      : auto
        ? '累计走满 30 分钟自动停机'
        : signal === 'waiting' && prefs.stop
          ? '正在确认起步速度'
          : '正在记录走步时间'
    if (auto && elapsed >= 1740 && elapsed < 1790 && warning < 1) {
      alert('还有 1 分钟', '走步带即将减速，请留意脚下。', true)
      warning = 1
    }
    if (auto && elapsed >= 1790 && elapsed < 1800 && warning < 2) {
      alert('即将满 30 分钟', '即将自动停机，请保持步态。', true)
      warning = 2
    }
    if (elapsed >= 1800 && !awaiting && warning < 3) {
      warning = 3
      if (signal === 'due' && auto && prefs.stop) {
        auto = false
        awaiting = true
        hint = '正在核实停机'
        add('command', '发送停止请求')
        return true
      }
      // 本轮没有自动停机时到点提醒。刚失效的已在上面提醒过。
      if (prefs.stop && !wasAuto)
        alert(
          '已走满 30 分钟',
          '本轮不会自动停机，请手动停机。',
          true,
        )
    }
    return false
  }
  function confirm(ok: boolean) {
    awaiting = false
    if (!ok) {
      continueSeated = false
      next = 'walk'
    }
    add(ok ? 'confirmed' : 'warn', ok ? '已确认自动停机' : '停机未确认')
    if (!ok) {
      hint = '停机未确认'
      alert('停机未确认', '请立即检查走步带是否已停稳。', true)
    }
  }
  function action(key: string, v?: number | boolean, clickedAt = now) {
    if (key === 'finishBreak') {
      if (phase !== 'break' || plan !== 'flow' || awaiting) return
      now = last = Math.max(now, clickedAt)
      finishBreak(false)
      return
    }
    if (key === 'water' || key === 'later') {
      if (key === 'water') {
        if (clickedAt < nextDrinkAt) return
        nextDrinkAt = clickedAt + drinkIntervalMs
        add('water', '已喝水', clickedAt, clickedAt)
        saved.hydration = 0
      } else {
        add('snooze', '饮水稍后提醒')
        saved.hydration = Math.max(0, prefs.drink * 60 - 600)
      }
      notified = false
      return
    }
    if (key === 'sound' || key === 'stop') {
      const reopened = key === 'stop' && v === true && !prefs.stop
      if (typeof v === 'boolean') prefs[key] = v
      if (reopened && phase === 'walk' && !awaiting && !canArm)
        alert(
          '本轮不会自动停机',
          '自动停机从下一轮走步开始生效，本轮请手动停机。',
        )
      if (!prefs.stop) delete saved.activeWalk
      if (!prefs.stop && auto) {
        auto = false
        hint = '正在记录走步时间'
      }
      return
    }
    if (typeof v === 'number' && Object.hasOwn(ranges, key)) {
      const name = key as keyof typeof ranges
      if (ranges[name].includes(v)) prefs[name] = v
      if (name === 'nudge') nudgedAt = gap
      if (name === 'drink') {
        notified = false
        saved.hydration = 0
      }
      return
    }
    if (key === 'mute') {
      muted = v === true && phase === 'ready'
      gap = nudges = nudgedAt = 0
      return
    }
    if (phase === 'walk') return
    if (pausedWalk) {
      if (key === 'end') {
        pausedWalk = false
        delete saved.hold
        offset = baseline = stoppedAt = elapsed = 0
        change('ready', 1800)
      }
      return
    }
    if (
      pending &&
      ['planSeat', 'planWalk', 'planFlow', 'seat', 'away', 'end'].includes(key)
    ) {
      pending = undefined
      delete saved.hold
    }
    if (key === 'planSeat' || key === 'planWalk' || key === 'planFlow') {
      if (phase !== 'ready' && phase !== 'break') return
      plan = key === 'planSeat' ? 'seat' : key === 'planWalk' ? 'walk' : 'flow'
      saved.selection = plan
      flowStarted = false
      interruptedWalk = false
      next = plan === 'seat' ? 'seat' : 'walk'
      continueSeated = false
      change('ready', prefs.focus * 60)
      return
    }
    if (key === 'away') away('外出')
    if (key === 'pause') away('手动暂停')
    if (key === 'resume' && phase === 'away') {
      if (savedSeat > 0 && now - pauseAt < 3600000) change('seat', savedSeat)
      else change('ready', prefs.focus * 60)
      savedSeat = 0
    }
    if (key === 'seat') {
      if (plan !== 'flow' || next !== 'seat') plan = 'seat'
      next = 'seat'
      continueSeated = false
      change('seat', prefs.focus * 60)
      savedSeat = 0
    }
    if (key === 'rest') {
      if (phase === 'seat') next = plan === 'seat' ? 'seat' : 'walk'
      change('break', prefs.rest * 60)
      alert('离屏休息', '看看远处，轻轻完整眨眼几次。')
    }
    if (key === 'end') {
      continueSeated = false
      next = plan === 'seat' ? 'seat' : 'walk'
      change('ready', prefs.focus * 60)
    }
  }
  function snapshot() {
    const planned = next === 'walk' ? 1800 : prefs.focus * 60
    const left =
      phase === 'walk' || pausedWalk
        ? 1800 - elapsed
        : phase === 'ready'
          ? planned
          : phase === 'away'
            ? (now - start) / 1000
            : duration - (now - start) / 1000
    return {
      phase,
      pausedWalk,
      segmentSeconds: phase === 'walk' ? elapsed - offset - baseline : 0,
      stopAt: 1800 - offset,
      stopCommand: baseline
        ? 'stop:' + baseline + ':' + (1800 - offset - baseline)
        : offset
          ? 'stop:' + (1800 - offset)
          : 'stop',
      plan,
      continueSeated: phase === 'break' && continueSeated,
      next,
      start,
      now,
      duration: phase === 'ready' ? planned : duration,
      remaining: Math.max(0, Math.ceil(left)),
      online: online && !reconnecting,
      deviceSteps: online && !reconnecting ? deviceSteps : undefined,
      todaySteps: stepLog.days[dateKey(now)],
      speed,
      elapsed,
      hint: reconnecting ? '正在重连' : hint,
      auto,
      awaiting,
      awayKind,
      gap: Math.floor(gap),
      muted: muted && phase === 'ready',
      waterDue: notified,
      waterCooldown: Math.max(0, Math.ceil((nextDrinkAt - now) / 1000)),
      waterLeft: notified
        ? 0
        : Math.max(0, Math.ceil(prefs.drink * 60 - saved.hydration)),
      prefs,
      rounds: saved.rounds,
    }
  }
  // 收到有效读数但还需复核时，恢复停止按钮，不提前开始计时。
  function launchReading(time: number) {
    lastReading = time
    online = true
  }
  // 走步中失联，或失联不久仍可能接上同一轮。
  function isRecovering() {
    return (
      phase === 'walk' ||
      (saved.activeWalk !== undefined &&
        now - saved.activeWalk.at <= restoreSeconds * 1000)
    )
  }
  function diagnose(detail: string, at = now) {
    const log = (saved.launchDiagnostics ??= [])
    log.push({ at, detail })
    if (log.length > 300) log.splice(0, log.length - 300)
  }
  function checkpoint() {
    if (phase !== 'ready' && now > start) {
      return {
        start,
        end: now,
        kind: phase,
        label:
          phase === 'walk'
            ? '走步办公'
            : phase === 'seat'
              ? '坐姿专注'
              : phase === 'break'
                ? '离屏休息'
                : awayKind,
        speed: phase === 'walk' ? speed : undefined,
      }
    }
  }
  return {
    tick,
    action,
    sample,
    snapshot,
    confirm,
    disconnect,
    readFailed,
    diagnose,
    launchReading,
    isRamping: () => ramping,
    isRecovering,
    checkpoint,
  }
}
