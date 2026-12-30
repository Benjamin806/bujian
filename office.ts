import { controls } from './controls.ts'
import {
  countedEntries,
  createRhythm,
  dateKey,
  initial,
  type Entry,
  type Saved,
} from './rhythm.ts'
import { createInterface } from 'node:readline'
import { spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseStats } from './status.ts'

const root = process.cwd()
const folder = join(homedir(), 'Library/Application Support/步间')
mkdirSync(folder, { recursive: true, mode: 0o700 })
const path = join(folder, 'journal.json')
const saved: Saved = existsSync(path)
  ? JSON.parse(readFileSync(path, 'utf8'))
  : initial()
const send = (data: object) => process.stdout.write(JSON.stringify(data) + '\n')
const app = createRhythm(
  saved,
  Date.now(),
  (title, body, urgent = false) =>
    send({ title, body, sound: saved.prefs.sound, urgent }),
)
const pad = controls(
  (body) => send({ title: '走步机', body, sound: true, urgent: true }),
  Date.now,
  (detail) => app.diagnose(detail, Date.now()),
)
let locked = false,
  idle = 0,
  dayOffset = 0,
  bridge: ReturnType<typeof spawn> | undefined
let savedDiagnostic = saved.launchDiagnostics?.at(-1)
let lastSave = 0,
  count = -1
function records() {
  const entry = app.checkpoint()
  return entry ? [...saved.entries, entry] : saved.entries
}
// 存储故障期间只提示一次。全部恢复后再次出错才重新提示。
const storageErrors = new Set<string>()
function store(title: string, write: () => void) {
  try {
    write()
    storageErrors.delete(title)
  } catch {
    if (!storageErrors.size)
      send({ title, body: '请检查本机存储空间与文件权限。', sound: false })
    storageErrors.add(title)
  }
}
function persist() {
  store('记录保存失败', () => {
    writeFileSync(
      path + '.new',
      JSON.stringify({ ...saved, entries: records() }),
      { mode: 0o600 },
    )
    renameSync(path + '.new', path)
    lastSave = Date.now()
    savedDiagnostic = saved.launchDiagnostics?.at(-1)
    count = saved.entries.length
  })
}
function local(ms: number) {
  return dateKey(ms) + ' ' + new Date(ms).toTimeString().slice(0, 8)
}
function exportCsv() {
  const rows = countedEntries(records()).map((e) =>
    [
      local(e.start),
      local(e.end),
      e.label,
      Math.round((e.end - e.start) / 1000),
      e.speed ?? '',
      '',
    ].join(','),
  )
  for (const [day, steps] of Object.entries(saved.steps?.days ?? {})) {
    rows.push([day, day, '当日走步机步数', '', '', steps].join(','))
  }
  const name = join(folder, '步间-' + Date.now() + '.csv')
  try {
    writeFileSync(
      name,
      '\ufeff开始时间,结束时间,记录,秒数,速度(km/h),步数\r\n' +
        rows.join('\r\n'),
      { mode: 0o600, flag: 'wx' },
    )
    send({ file: name })
  } catch {
    send({ title: '导出失败', body: '请检查本机存储空间。', sound: false })
  }
}
function history() {
  const all = countedEntries(records())
  const week = Array.from({ length: 7 }, (_, i) => {
    const d = new Date()
    d.setHours(0, 0, 0, 0)
    d.setDate(d.getDate() - dayOffset - 6 + i)
    const a = d.getTime(),
      day = dateKey(a)
    d.setDate(d.getDate() + 1)
    const b = d.getTime()
    const totals = {
      seat: 0,
      walk: 0,
      break: 0,
      away: 0,
      water: 0,
      round: 0,
      km: 0,
    }
    const rows: Entry[] = []
    for (const e of all) {
      if (e.end < a || e.start >= b) continue
      const start = Math.max(a, e.start),
        end = Math.min(b, e.end)
      const s = (end - start) / 1000
      const k = e.kind
      if (k === 'water' || k === 'round') totals[k]++
      if (k === 'seat' || k === 'walk' || k === 'break' || k === 'away') {
        if (s <= 0) continue
        totals[k] += s
        if (k === 'walk') totals.km += (s * (e.speed ?? 0)) / 3600
      }
      if (i === 6) {
        const prev = rows.at(-1)
        if (k === 'walk' && prev?.kind === 'walk' && prev.end === start)
          prev.end = end
        else rows.push({ ...e, start, end })
      }
    }
    return {
      day,
      steps: saved.steps?.days[day],
      ...totals,
      rows: rows.reverse().slice(0, 100),
    }
  })
  return { week, dayOffset }
}
// 需要用户处理的连接问题，如尚未配对。普通断线只静默重连。
let problem: string | undefined
let frame = 0,
  previousStatus = ''
function publish(force = false) {
  const snap = app.snapshot()
  frame++
  const changed = count !== saved.entries.length
  if (
    force ||
    savedDiagnostic !== saved.launchDiagnostics?.at(-1) ||
    changed ||
    (snap.phase !== 'ready' && Date.now() - lastSave > 15000)
  )
    persist()
  const status = JSON.stringify({
    online: snap.online,
    phase: snap.phase,
    auto: snap.auto,
    pausedRemaining: snap.pausedWalk ? snap.remaining : undefined,
  })
  if (previousStatus !== status)
    store('无法写入连接状态', () => {
      writeFileSync(join(folder, 'status.json'), status, { mode: 0o600 })
      previousStatus = status
    })
  send({
    state: { ...snap, ...pad.view(), problem },
    ...(force || changed || frame % 5 === 0 ? history() : {}),
  })
}
function tick() {
  if (pad.expireLaunch()) app.disconnect()
  // 静止时自动待机不算启动，不影响未开始提醒。
  const launching = ['prepare', 'starting'].includes(pad.view().control)
  app.tick(Date.now(), idle, locked, launching)
  publish()
}
function quit() {
  persist()
  bridge?.kill()
  process.exit()
}
const operations: Record<string, string> = {
  startWalk: '启动',
  up: '加速',
  down: '减速',
  halt: '停止',
  cancel: '取消启动',
  standby: '待机',
}
function request(key: string, value: number) {
  const { speed } = app.snapshot()
  const before = pad.view().control
  pad.request(key, app.snapshot(), value)
  const accepted = pad.view().control !== before
  app.diagnose(
    '点击' +
      operations[key] +
      ' · ' +
      speed +
      ' km/h' +
      (accepted ? '' : ' · 未受理'),
    Date.now(),
  )
}
process.once('SIGTERM', quit)
process.once('SIGINT', quit)
const input = createInterface({ input: process.stdin })
input.on('close', quit)
input.on('line', (line) => {
  const cmd = JSON.parse(line)
  if (typeof cmd.idle === 'number') {
    idle = cmd.idle
    locked = cmd.locked !== false || cmd.sleeping === true
    pad.heartbeat(cmd)
    return
  }
  if (cmd.key === 'quit') quit()
  if (
    ['startWalk', 'up', 'down', 'halt', 'cancel', 'standby'].includes(cmd.key)
  ) {
    if (!locked || cmd.key === 'halt' || cmd.key === 'cancel')
      if (
        cmd.key !== 'startWalk' ||
        (app.snapshot().phase === 'ready' && app.snapshot().next === 'walk') ||
        app.snapshot().pausedWalk
      )
        request(cmd.key, cmd.value)
  } else if (cmd.key === 'finishBreak' && locked) return
  else if (cmd.key === 'export') exportCsv()
  else if (cmd.key === 'day')
    dayOffset = Math.min(3650, Math.max(0, Math.round(Number(cmd.value) || 0)))
  else if (cmd.key === 'test')
    send({ title: '步间', body: '这是提示音试听。', sound: true })
  else if (typeof cmd.key === 'string') {
    // 登记喝水不影响走步机，其他操作会改变流程，撤销待发的启动。
    if (pad.preparing() && cmd.key !== 'water' && cmd.key !== 'later')
      pad.reset()
    app.action(cmd.key, cmd.value, Date.now())
  }
  publish(true)
})
tick()
setInterval(tick, 1000)
let failures = 0,
  failedAt = 0
let recoveringStart = false
let lastOperation = ''
async function monitor() {
  const proc = spawn(
    join(root, '.venv/bin/python'),
    ['-E', '-s', join(root, 'monitor.py'), '--office'],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  )
  bridge = proc
  const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]()
  proc.stdin.on('error', () => proc.kill())
  let errors = ''
  proc.stderr.setEncoding('utf8').on('data', (text) => {
    errors = (errors + text).slice(-2000)
  })
  proc.on('error', () => {
    problem = '运行环境缺失，请重新安装'
    proc.kill()
  })
  // 退出码 3 与 read.py 的 need_setup 对应。
  const closed = new Promise<void>((resolve) => {
    proc.on('close', (code) => {
      if (code === 3) problem = errors.trim().split('\n').at(-1)
      resolve()
    })
  })
  async function query(op: string) {
    lastOperation = op
    proc.stdin.write(op + '\n')
    const timeout = setTimeout(() => proc.kill(), 14000)
    try {
      const msg = await lines.next()
      if (msg.done) throw Error('连接断开')
      return JSON.parse(msg.value)
    } finally {
      clearTimeout(timeout)
    }
  }
  try {
    while (true) {
      let raw = await query('all')
      if (!parseStats(raw)) throw Error('读数无效')
      const verified = app.isRamping()
        ? undefined
        : await pad.verifyLaunch(raw, query)
      if (verified?.retry) {
        app.launchReading(Date.now())
        publish()
        continue
      }
      if (verified) {
        raw = verified.raw
        if (verified.baseline === undefined) app.disconnect()
      }
      if (failures)
        app.diagnose(
          '已重连 · 中断 ' + Math.round((Date.now() - failedAt) / 1000) + ' 秒',
          Date.now(),
        )
      failures = 0
      problem = undefined
      const checkingRamp = recoveringStart && pad.view().control === 'starting'
      recoveringStart = false
      if (checkingRamp && !app.isRamping()) pad.reset()
      if (
        app.sample(
          raw,
          Date.now(),
          pad.view().control === 'starting',
          verified?.baseline,
        )
      ) {
        pad.reset()
        persist()
        await query(app.snapshot().stopCommand)
        let ok = false
        for (let i = 0; i < 2 && !ok; i++) {
          const state = await query('state')
          const check = await query('all')
          const stats = parseStats(check)
          if (!stats) throw Error('缺少确认')
          ok = state[0] === 'stop' && stats.speed === 0
          if (ok || i === 1) app.sample(check, Date.now())
        }
        app.confirm(ok)
      } else {
        // 停稳或无法匹配同一轮时，撤销旧启动检查，避免重连后补发控制指令。
        if (
          checkingRamp &&
          pad.view().control === 'starting' &&
          !app.isRamping()
        )
          pad.reset()
        else {
          const current = app.snapshot()
          await pad.step(raw, query, current.elapsed, current.pausedWalk)
        }
      }
      publish()
      if (app.snapshot().speed === 0 && pad.view().control === 'idle')
        await sleep(1400)
    }
  } catch (error) {
    // 等进程退出，取得它给出的断线原因。
    proc.kill()
    await Promise.race([closed, sleep(500)])
    throw Error(
      errors.trim().split('\n').at(-1) ||
        (error instanceof Error ? error.message : '原因未知'),
    )
  }
}
async function loop() {
  while (true) {
    try {
      await monitor()
    } catch (error) {
      const stage = pad.view().control
      // 持续离线时只记第一次，避免挤掉有用的记录。
      if (!failures || stage === 'starting' || stage === 'prepare')
        app.diagnose(
          '连接中断 · ' +
            stage +
            ' · ' +
            lastOperation +
            ' · ' +
            (error as Error).message,
          Date.now(),
        )
      if (!failures) failedAt = Date.now()
      // 已经看到加速则按原运动计时重连；尚无运动读数则只保留发令凭据。
      if (stage === 'starting' && app.isRamping()) {
        recoveringStart = true
        app.readFailed(Date.now())
        if (!app.isRamping()) pad.reset()
      } else if (stage === 'prepare' || stage === 'starting') {
        pad.recoverConnection()
        app.readFailed(Date.now())
      } else {
        // 操作结果不明时提示用户，不补发指令。本轮照常等待重连，核对后继续计时。
        pad.reset()
        if (stage !== 'idle' && !app.snapshot().awaiting)
          send({
            title: '操作未确认',
            body: '请检查走步带的实际状态。',
            sound: true,
            urgent: true,
          })
        app.readFailed(Date.now())
      }
      failures++
      publish()
    }
    // 走步时加快重连，赶在还能接上同一轮之前。
    const delay = [300, 800, 1600, 3000, 5000, 10000, 20000][
      Math.min(6, Math.max(0, failures - 1))
    ]
    await sleep(app.isRecovering() ? Math.min(delay, 2000) : delay)
  }
}
void loop()
