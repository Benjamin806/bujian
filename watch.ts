import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { newTimer } from './timer.ts'
import { describe, parseStats } from './status.ts'

const root = existsSync(join(import.meta.dirname, 'monitor.py')) ? import.meta.dirname : join(import.meta.dirname, '..')
const armed = process.argv.length === 3 && process.argv[2] === '--armed'
const bridge = spawn(join(root, '.venv/bin/python'), ['-E', '-s', join(root, 'monitor.py'), ...(armed ? ['--armed'] : [])], {
  stdio: ['pipe', 'pipe', 'inherit']
})
const lines = createInterface({input: bridge.stdout})[Symbol.asyncIterator]()
async function ask(op: 'state' | 'all' | 'start_speed' | 'stop') {
  if (op === 'stop' && !armed) throw Error('只读模式')
  bridge.stdin.write(op + '\n')
  const {done, value} = await lines.next()
  if (done) throw Error('无法取得设备响应')
  return JSON.parse(value) as unknown
}

async function main() {
  const sample = newTimer()
  console.log(armed ? '自动停机已启用，只接受新开始的定速运动。' : '只读演练，不会控制机器。')
  console.log('按 Ctrl+C 退出，退出后请手动停止运动。')
  const initial = await ask('start_speed')
  if (!Array.isArray(initial) || Number(initial[0]) !== 2.5)
    throw Error('请先在米家确认启动速度为 2.5 km/h')
  let last = ''
  while (true) {
    const raw = await ask('all')
    const event = sample(Date.now()/1000, raw)
    if (event !== last) {
      if (event === 'idle') console.log('等待下一次启动。')
      if (event === 'ignore') console.log('未接管已有运动，请自行停机。')
      if (event === 'waiting') console.log('等待速度达到 2.5 km/h。')
      if (event === 'cancel') console.log('运动已结束或状态改变，本轮计时已取消。')
      if (event === 'start') console.log('开始跟踪本轮运动，以机器显示的 30 分钟为准。')
    }
    last = event
    if (event === 'walking' || event === 'start') console.log(describe('all', raw))
    if (event !== 'due') continue
    if (!armed) {
      console.log('演练到时，未发指令。请手动停机。')
      continue
    }
    console.log('已到 30 分钟，发送一次停止指令。')
    await ask('stop')
    for (let i = 0; i < 2; i++) {
      const state = await ask('state')
      const stats = parseStats(await ask('all'))
      if (Array.isArray(state) && state[0] === 'stop' && stats?.speed === 0) {
        console.log('已确认机器停止。')
        break
      }
      if (i === 1) throw Error('无法确认机器已停止')
    }
  }
}
try {
  await main()
} catch (e) {
  console.error('\x07', e instanceof Error ? e.message : '读取失败', '监控已退出，请自行确认走步机停机。')
  process.exitCode = 1
} finally {
  bridge.stdin.end()
  bridge.kill()
}
