import { parseStats } from './status.ts'

type Stage = 'idle' | 'prepare' | 'starting' | 'adjust' | 'stopping' | 'standby'
type Query = (op: string) => Promise<unknown>
const expired = '停稳确认已过期，未发送，重新核对'
export function controls(
  notify: (text: string) => void,
  clock = Date.now,
  diagnose: (detail: string) => void = () => {},
) {
  let stage: Stage = 'idle',
    deadline = 0,
    command = '',
    expected = 0,
    attempts = 0
  let lastHeartbeat = 0,
    sessionActive = false,
    epoch = 0
  let launch:
    | {
        at: number
        device: number
        verify: boolean
        last?: number
        window: number
      }
    | undefined
  let inStandby = false
  let stopped:
    { since: number; last: number; mode: number; seconds: number } | undefined
  function reset(message = '') {
    if (stage === 'starting' || stage === 'prepare')
      diagnose(message || (stage === 'prepare' ? '准备已取消' : '结束启动检查'))
    stopped = undefined
    launch = undefined
    epoch++
    stage = 'idle'
    deadline = 0
    command = ''
    expected = 0
    attempts = 0
    if (message) notify(message)
  }
  function view() {
    return {
      control: stage,
      inStandby,
      target: expected,
    }
  }
  function preparing() {
    return stage === 'prepare'
  }
  // 切换前台应用不会撤销用户的点击。锁屏、休眠或失去心跳会撤销待发指令。
  function heartbeat(session: { locked: boolean; sleeping?: boolean }) {
    const now = clock()
    const stale =
      sessionActive && (now < lastHeartbeat || now - lastHeartbeat > 2400)
    lastHeartbeat = now
    sessionActive = session.locked === false && !session.sleeping
    if (preparing() && (!sessionActive || stale)) reset()
  }
  function request(
    key: string,
    s: {
      speed: number
      online: boolean
      awaiting: boolean
      elapsed: number
      segmentSeconds?: number
      prefs: { stop: boolean }
    },
    shown: number,
  ) {
    if (key === 'cancel') {
      if (preparing()) reset()
      return
    }
    if (!s.online || s.awaiting) return
    if (key === 'halt') {
      if (stage !== 'stopping') {
        reset()
        stage = 'stopping'
        deadline = clock() + 6000
      }
      return
    }
    if (stage !== 'idle') return
    if (key === 'standby' && !s.speed && !inStandby) {
      stage = 'standby'
      deadline = clock() + 10000
    } else if (key === 'startWalk' && !s.speed && s.prefs.stop) {
      stage = 'prepare'
      deadline = clock() + 24000
    } else if (
      (key === 'up' || key === 'down') &&
      s.speed === shown &&
      s.speed >= 0.5 &&
      (s.segmentSeconds ?? s.elapsed) >= 10 &&
      s.elapsed < 1790
    ) {
      const value = Math.round(shown * 10) + (key === 'up' ? 1 : -1)
      if (value < 5 || value > 60) return
      command = key + ':' + shown.toFixed(1)
      expected = value / 10
      stage = 'adjust'
      deadline = clock() + 6000
    }
  }
  function isFresh() {
    if (!preparing()) return false
    const t = clock()
    if (
      !sessionActive ||
      t - lastHeartbeat > 2400 ||
      t < lastHeartbeat ||
      t > deadline
    ) {
      reset('未能及时确认，启动已取消。')
      return false
    }
    return true
  }
  const first = (data: unknown) => (Array.isArray(data) ? data[0] : undefined)
  // 读取重试会让停稳确认过期，适配层此时返回 blocked，指令没有发出，不计入次数。
  async function sendOnce(op: string, q: Query, count: number) {
    const token = epoch,
      before = attempts
    attempts = count
    if (first(await q(op)) !== 'blocked' || epoch !== token) return
    attempts = before
    diagnose(expired)
  }
  async function step(
    raw: unknown,
    q: Query,
    walkSeconds?: number,
    pausedWalk = false,
  ) {
    const token = epoch
    const valid = () => token === epoch && isFresh()
    const s = parseStats(raw)
    if (!s) throw Error('无效读数')
    const now = clock()
    inStandby = s.mode === 2 && s.speed === 0
    // 只累计可连续核实的静止时间。续走暂停、失联、模式变化均重新计时。
    if (stage !== 'idle' || pausedWalk || s.speed || inStandby) {
      stopped = undefined
    } else {
      if (
        !stopped ||
        now < stopped.last ||
        now - stopped.last > 15000 ||
        stopped.mode !== s.mode ||
        stopped.seconds !== s.elapsed
      ) {
        stopped = { since: now, last: now, mode: s.mode, seconds: s.elapsed }
      }
      stopped.last = now
      if (now - stopped.since >= 600000) {
        stage = 'standby'
        deadline = now + 10000
        stopped = undefined
      }
    }
    if (stage === 'standby') {
      const message = '待机未确认，请查看走步机状态。'
      if (s.speed || now > deadline) {
        reset(attempts ? message : '')
        return
      }
      if (inStandby) {
        const ok = first(await q('state')) === 'stop'
        if (epoch === token) reset(ok ? '' : message)
        return
      }
      if (attempts) return
      const state = first(await q('state'))
      if (epoch !== token) return
      if (state !== 'stop') {
        reset()
        return
      }
      const current = parseStats(await q('all'))
      if (epoch !== token) return
      if (
        !current ||
        current.speed ||
        current.mode !== s.mode ||
        current.elapsed !== s.elapsed ||
        clock() > deadline
      ) {
        reset()
        return
      }
      attempts++
      const reply = first(await q('standby'))
      if (epoch === token && reply === 'blocked') reset(message)
      return
    }
    if (stage === 'stopping') {
      if (clock() > deadline) {
        reset('停止未确认，请检查走步带是否已停稳。')
        return
      }
      if (!attempts++) {
        await q('halt')
        return
      }
      if (!s.speed && first(await q('state')) === 'stop') reset()
      return
    }
    if (stage === 'adjust') {
      if (!s.speed || s.mode !== 1 || (walkSeconds ?? s.elapsed) >= 1790) {
        reset()
        return
      }
      if (!command && s.speed === expected) {
        reset()
        return
      }
      if (clock() > deadline) {
        reset('调速未确认，请查看实际速度。')
        return
      }
      if (command) {
        const op = command
        command = ''
        const result = first(await q(op))
        if (result === 'blocked' && view().control === 'adjust')
          reset('速度已变化，请重新调节。')
      }
      return
    }
    if (stage === 'starting') {
      if (launch?.verify) return
      if (s.speed === 2.5 && s.mode === 1) {
        reset()
        return
      }
      if (clock() > deadline || s.speed > 2.5 || s.mode !== 1) {
        reset('未确认以 2.5 km/h 启动，正在请求停止，请检查走步带。')
        stage = 'stopping'
        deadline = clock() + 6000
        attempts = 1
        await q('halt')
      }
      return
    }
    if (!valid()) return
    if (s.speed) {
      reset('已检测到运动，取消启动指令。')
      return
    }
    // 先核对起步速度，再用最新的静止读数直接发指令。改变设置后重新读回。
    const speed =
      s.mode === 1 ? Number(first(await q('start_speed'))) : undefined
    if (!valid()) return
    if (first(await q('state')) !== 'stop') {
      if (valid()) reset('尚未停稳。')
      return
    }
    if (!valid()) return
    const current = parseStats(await q('all'))
    if (!valid()) return
    if (
      !current ||
      current.speed ||
      current.mode !== s.mode ||
      current.elapsed !== s.elapsed
    ) {
      reset('起步条件已变化，启动已取消。')
      return
    }
    if (current.mode !== 1) {
      if (attempts) {
        reset('未能切换至 M 档。')
        return
      }
      await sendOnce('manual', q, 1)
      return
    }
    if (speed !== 2.5) {
      if (attempts >= 2 || !Number.isFinite(speed)) {
        reset('起步速度未确认。')
        return
      }
      await sendOnce('preset', q, 2)
      return
    }
    const limit = deadline
    stage = 'starting'
    launch = {
      at: clock(),
      device: current.elapsed,
      verify: false,
      window: pausedWalk && (walkSeconds ?? 0) >= 1695 ? 15000 : 45000,
    }
    diagnose('发送启动 · 设备起点 ' + current.elapsed)
    deadline = launch.at + 14000
    const reply = first(await q('run'))
    if (epoch !== token) return
    if (reply === 'blocked') {
      // 启动没有发出，回到准备阶段，在原点击期限内重新核对。
      stage = 'prepare'
      launch = undefined
      deadline = limit
      diagnose(expired)
      return
    }
    diagnose(reply === 'sent' ? '启动已应答' : '启动应答不确定')
    if (reply !== 'sent') launch.verify = true
  }
  // 未发 run 时只重做检查，仍受原点击期限、锁屏、取消和心跳保护。
  function recoverConnection() {
    if (preparing()) {
      if (!isFresh()) return
      deadline = Math.min(deadline, clock() + 9000)
      return
    }
    if (stage !== 'starting' || !launch) return
    launch.verify = true
    expireLaunch()
  }
  function expireLaunch() {
    if (!launch?.verify) return false
    const age = clock() - launch.at
    if (age >= 0 && age <= launch.window) return false
    reset('未能确认本次启动，请查看走步带状态。')
    return true
  }
  // 发令后只读核对。设备可能保留前一段计时，也可能从零起算。
  async function verifyLaunch(raw: unknown, q: Query) {
    const pending = launch
    const a = parseStats(raw)
    if (!pending || !a) return
    if (clock() - pending.at > 10000) pending.verify = true
    if (!pending.verify) return
    if (expireLaunch()) return { raw, baseline: undefined }
    if (!a.speed && pending.last === undefined) return
    if (!a.speed || (pending.last !== undefined && a.elapsed < pending.last)) {
      reset('启动核实时运动已停止或计时回退。')
      return { raw, baseline: undefined }
    }
    pending.last = a.elapsed
    const at = clock()
    const state = first(await q('state'))
    if (launch !== pending) return
    const latest = await q('all')
    const b = parseStats(latest)
    if (!b) throw Error('启动读数不完整')
    if (launch !== pending || expireLaunch())
      return { raw: latest, baseline: undefined }
    const age = (at - pending.at) / 1000
    const baseline = [pending.device, 0].find((base) => {
      const seconds = a.elapsed - base
      return seconds >= 0 && seconds <= age + 2 && seconds >= age - 6
    })
    const delta = b.elapsed - a.elapsed
    const span = (clock() - at) / 1000
    const detail =
      '发令后 ' +
      Math.round(age) +
      ' 秒 · 档位 ' +
      a.mode +
      '→' +
      b.mode +
      ' · 起点 ' +
      pending.device +
      ' · 设备 ' +
      a.elapsed +
      '→' +
      b.elapsed +
      ' · 速度 ' +
      a.speed +
      '→' +
      b.speed
    if (
      a.mode !== 1 ||
      b.mode !== 1 ||
      !b.speed ||
      a.speed > 2.5 ||
      b.speed > 2.5 ||
      delta < 0 ||
      baseline === undefined ||
      delta > span + 3
    ) {
      diagnose('档位、速度或起点不符 · ' + detail)
      reset('未能确认是本次启动，请查看走步带状态。')
      return { raw: latest, baseline: undefined }
    }
    pending.last = b.elapsed
    // 瞬时读数滞后时只继续读，不重复触发设备控制。
    if (state !== 'run' || b.speed !== 2.5 || delta === 0 || span - delta > 3) {
      const reason =
        state !== 'run'
          ? '运行状态未同步'
          : b.speed !== 2.5
            ? '尚未达到目标速度'
            : '计时未同步'
      diagnose('继续核实 · ' + reason + ' · ' + detail)
      return { retry: true, raw: latest, baseline: undefined }
    }
    diagnose('核实成功 · ' + detail)
    pending.verify = false
    return { raw: latest, baseline }
  }
  return {
    request,
    step,
    view,
    heartbeat,
    reset,
    preparing,
    recoverConnection,
    verifyLaunch,
    expireLaunch,
  }
}
