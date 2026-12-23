import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { describe } from './status.ts'

const root = existsSync(join(import.meta.dirname, 'read.py')) ? import.meta.dirname : join(import.meta.dirname, '..')
const client = spawn(join(root, '.venv/bin/python'), ['-I', join(root, 'read.py')], {
  stdio: ['ignore', 'pipe', 'inherit'], timeout: 75000
})
let hasStats = false
let hasState = false
client.on('error', () => {
  console.error('无法启动本地读取工具，请检查 Python 运行环境。')
  process.exitCode = 1
})
client.on('close', code => {
  if (code !== 0 || !hasStats || !hasState) process.exitCode = 1
})
for await (const line of createInterface({input: client.stdout})) {
  const reply = JSON.parse(line)
  if (reply.model) {
    console.log('已连接', reply.model)
    continue
  }
  const text = describe(reply.field, reply.data)
  if (!text) {
    console.error(reply.field, reply.error || '返回格式未识别')
    continue
  }
  if (reply.field === 'all') hasStats = true
  if (reply.field === 'state') hasState = true
  console.log(text)
}
