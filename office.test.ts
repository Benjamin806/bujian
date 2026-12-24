import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { createInterface } from 'node:readline'

interface Message {
  title?: string
  state?: { control: string; online: boolean; problem?: string }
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

function launch(script: string) {
  const root = mkdtempSync(join(tmpdir(), 'bujian-test-'))
  const folder = join(root, 'Library/Application Support/步间')
  mkdirSync(folder, { recursive: true })
  mkdirSync(join(root, '.venv/bin'), { recursive: true })
  writeFileSync(join(root, 'package.json'), '{"type":"module"}')
  writeFileSync(
    join(root, '.venv/bin/python'),
    '#!' + process.execPath + '\n' + script,
    { mode: 0o755 },
  )
  const app = spawn(process.execPath, [office], {
    cwd: root,
    env: { ...process.env, HOME: root },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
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
    const closed = new Promise((resolve) => app.once('close', resolve))
    app.stdin.end()
    await closed
    chmodSync(folder, 0o700)
    rmSync(root, { recursive: true })
  }
  const last = () => messages.findLast((m) => m.state)?.state
  return { folder, messages, send, until, last, close }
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
