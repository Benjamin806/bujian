import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { dateKey, initial } from './rhythm.ts'

interface Message {
  title?: string
  state?: {
    control: string
    online: boolean
    problem?: string
    auto: boolean
    pausedWalk: boolean
    muted: boolean
    speed: number
    hint: string
  }
}
const office = join(
  import.meta.dirname,
  'office' + extname(import.meta.filename),
)
// 假设备只在内存里应答，不联网，不读取钥匙串。
const device = `
import { createInterface } from 'node:readline'
const replies = { all: ['mode:1', 'time:0', 'sp:0'], state: ['stop'], start_speed: ['2.5'] }
for await (const op of createInterface({ input: process.stdin })) {
  await new Promise((resolve) => setTimeout(resolve, 60))
  if (op === 'run') process.stderr.write('run')
  console.log(JSON.stringify(replies[op] ?? ['sent']))
}`

// 已走 430 秒的走步机。收到 lostAfter 指令后，下一次读取不应答并断开一次。
const walking = (lostAfter: string, applied: boolean) => `
import { createInterface } from 'node:readline'
import { appendFileSync, existsSync, writeFileSync } from 'node:fs'
if (!existsSync('begin')) writeFileSync('begin', String(Date.now() - 430000))
const { readFileSync } = await import('node:fs')
const begin = Number(readFileSync('begin', 'utf8'))
const sent = () => existsSync('ops') && readFileSync('ops', 'utf8').includes('${lostAfter}')
for await (const op of createInterface({ input: process.stdin })) {
  await new Promise((resolve) => setTimeout(resolve, 60))
  if (!['all', 'state', 'start_speed'].includes(op)) {
    appendFileSync('ops', op + '\\n')
    console.log('["sent"]')
    continue
  }
  if (sent() && !existsSync('lost')) {
    writeFileSync('lost', '')
    console.error('通信中断（DeviceException）')
    process.exit(1)
  }
  const changed = sent() && ${applied}
  const speed = !changed ? 2.5 : '${lostAfter}' === 'halt' ? 0 : 2.6
  const time = Math.floor((Date.now() - begin) / 1000)
  console.log(JSON.stringify(op === 'state' ? [speed ? 'run' : 'stop'] : ['mode:1', 'time:' + time, 'sp:' + speed]))
}`

function launch(script?: string, journal?: object) {
  const root = mkdtempSync(join(tmpdir(), 'bujian-test-'))
  const folder = join(root, 'Library/Application Support/步间')
  mkdirSync(folder, { recursive: true })
  mkdirSync(join(root, '.venv/bin'), { recursive: true })
  writeFileSync(join(root, 'package.json'), '{"type":"module"}')
  if (script)
    writeFileSync(
      join(root, '.venv/bin/python'),
      '#!' + process.execPath + '\n' + script,
      { mode: 0o755 },
    )
  if (journal)
    writeFileSync(join(folder, 'journal.json'), JSON.stringify(journal))
  const app = spawn(process.execPath, [office], {
    cwd: root,
    env: { ...process.env, HOME: root },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const closed = new Promise((resolve) => app.once('close', resolve))
  app.stdin.on('error', () => {})
  const messages: Message[] = []
  createInterface({ input: app.stdout }).on('line', (line) =>
    messages.push(JSON.parse(line)),
  )
  const send = (data: object) => app.stdin.write(JSON.stringify(data) + '\n')
  const beat = () => send({ idle: 0, locked: false, sleeping: false })
  const timer = setInterval(beat, 500)
  beat()
  async function until(check: () => boolean, message: string) {
    const deadline = Date.now() + 10000
    while (!check()) {
      if (Date.now() > deadline) assert.fail(message)
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }
  async function close() {
    clearInterval(timer)
    app.stdin.end()
    await closed
    chmodSync(folder, 0o700)
    rmSync(root, { recursive: true })
  }
  const last = () => messages.findLast((m) => m.state)?.state
  return { root, folder, messages, send, until, last, close }
}

test('准备启动时登记喝水不取消启动', { concurrency: true }, async () => {
  const a = launch(device)
  try {
    await a.until(() => a.last()?.online === true, '未连接')
    a.send({ key: 'startWalk' })
    await a.until(() => a.last()?.control === 'prepare', '未进入准备')
    a.send({ key: 'water' })
    await a.until(() => a.last()?.control !== 'prepare', '准备没有结束')
    assert.equal(a.last()?.control, 'starting')
  } finally {
    await a.close()
  }
})
test('未开始时可以暂停和取消暂停，点开始走步后自动恢复', async () => {
  const a = launch(device)
  try {
    await a.until(() => a.last()?.online === true, '未连接')
    a.send({ key: 'mute', value: true })
    await a.until(() => a.last()?.muted === true, '没有暂停')
    a.send({ key: 'mute', value: false })
    await a.until(() => a.last()?.muted === false, '没有取消暂停')
    a.send({ key: 'mute', value: true })
    await a.until(() => a.last()?.muted === true, '没有再次暂停')
    a.send({ key: 'startWalk' })
    await a.until(() => a.last()?.control === 'starting', '没有启动')
    assert.equal(a.last()?.muted, false)
  } finally {
    await a.close()
  }
})
test('停稳确认过期时自动重新核对，不打扰用户，启动只发一次', async () => {
  const a = launch(
    device.replace(
      "if (op === 'run') process.stderr.write('run')",
      `if (op === 'run' && !globalThis.blocked) {
    globalThis.blocked = true
    console.log('["blocked"]')
    continue
  }`,
    ),
  )
  try {
    await a.until(() => a.last()?.online === true, '未连接')
    a.send({ key: 'startWalk' })
    const log = () =>
      JSON.parse(
        readFileSync(join(a.folder, 'journal.json'), 'utf8'),
      ).launchDiagnostics.map((entry: { detail: string }) => entry.detail)
    await a.until(
      () => a.last()?.control === 'starting' && log().includes('启动已应答'),
      '没有重新启动',
    )
    assert.equal(
      log().filter((x: string) => x === '停稳确认已过期，未发送，重新核对')
        .length,
      1,
    )
    assert.equal(a.messages.filter((m) => m.title).length, 0)
  } finally {
    await a.close()
  }
})
test('需要用户处理的连接问题显示具体原因，普通断线不显示', async () => {
  for (const [code, expected] of [
    [3, '尚未配对，请先运行重新授权'],
    [1, undefined],
  ] as const) {
    const a = launch(
      `console.error('尚未配对，请先运行重新授权'); process.exit(${code})`,
    )
    try {
      await a.until(
        () => a.messages.filter((m) => m.state).length >= 4,
        '没有状态更新',
      )
      assert.equal(a.last()?.online, false)
      assert.equal(a.last()?.problem, expected)
      assert.equal(a.messages.filter((m) => m.title).length, 0)
    } finally {
      await a.close()
    }
  }
})
test('找不到运行环境时显示原因并继续重试，不退出', async () => {
  const a = launch()
  try {
    await a.until(() => a.last()?.problem !== undefined, '没有显示原因')
    assert.equal(a.last()?.problem, '运行环境缺失，请重新安装')
    const count = a.messages.length
    await a.until(() => a.messages.length > count + 3, '程序已退出')
  } finally {
    await a.close()
  }
})
test('存储故障期间只提示一次，恢复后继续保存', async () => {
  const a = launch(device)
  try {
    await a.until(() => a.last()?.online === true, '未连接')
    chmodSync(a.folder, 0o500)
    for (let i = 0; i < 4; i++) a.send({ key: 'day', value: 0 })
    a.send({ key: 'away' })
    const count = a.messages.length
    await a.until(() => a.messages.length > count + 8, '没有状态更新')
    assert.equal(a.messages.filter((m) => m.title).length, 1)
    chmodSync(a.folder, 0o700)
    rmSync(join(a.folder, 'journal.json'))
    a.send({ key: 'day', value: 0 })
    await a.until(() => existsSync(join(a.folder, 'journal.json')), '未恢复')
    assert.equal(a.messages.filter((m) => m.title).length, 1)
  } finally {
    await a.close()
  }
})
test('操作后丢包保留本轮自动停机，不补发指令，并记录点击和断线原因', async () => {
  for (const [key, command, applied] of [
    ['up', 'up:2.5', true],
    ['up', 'up:2.5', false],
    ['halt', 'halt', true],
    ['halt', 'halt', false],
  ] as const) {
    const now = Date.now()
    const a = launch(walking(command, applied), {
      ...initial(),
      day: dateKey(now),
      activeWalk: {
        at: now,
        total: 430,
        device: 430,
        baseline: 0,
        plan: 'flow',
        flowStarted: true,
      },
    })
    try {
      await a.until(() => a.last()?.auto === true, '未接续自动停机')
      a.send({ key, value: 2.5 })
      await a.until(() => a.last()?.online === false, '没有断线')
      await a.until(() => a.last()?.online === true, '没有重连')
      assert.deepEqual(
        a.messages.filter((m) => m.title).map((m) => m.title),
        ['操作未确认'],
      )
      const stopped = key === 'halt' && applied
      assert.equal(a.last()?.pausedWalk, stopped)
      assert.equal(a.last()?.auto, !stopped)
      assert.equal(a.last()?.speed, stopped ? 0 : applied ? 2.6 : 2.5)
      const sent = readFileSync(join(a.root, 'ops'), 'utf8').trim().split('\n')
      assert.deepEqual(sent, [command])
      const saved = JSON.parse(
        readFileSync(join(a.folder, 'journal.json'), 'utf8'),
      )
      const log = saved.launchDiagnostics
        .map((entry: { detail: string }) => entry.detail)
        .join('\n')
      assert.match(log, key === 'up' ? /点击加速 · 2\.5/ : /点击停止 · 2\.5/)
      assert.match(log, /连接中断 · \S+ · all · 通信中断（DeviceException）/)
      assert.match(log, /已重连 · 中断 \d+ 秒/)
    } finally {
      await a.close()
    }
  }
})
