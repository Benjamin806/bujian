import test from 'node:test'
import assert from 'node:assert/strict'
import { createRhythm, initial, dateKey } from './rhythm.ts'
import { readSteps, recordSteps, type StepLog } from './steps.ts'
import { parseStats } from './status.ts'

test('读取 A1 实机字段，异常步数不影响速度和时间', () => {
  const raw = [
    'mode:1',
    'time:651',
    'sp:2.5',
    'dist:440',
    'cal:27930',
    'step:953',
  ]
  assert.equal(readSteps(raw), 953)
  for (const values of [
    [],
    ['step:-1'],
    ['step:1.3'],
    ['step:1', 'step:1'],
    ['step:'],
    ['step:1e40'],
  ]) {
    const sample = [...raw.slice(0, -1), ...values]
    assert.equal(readSteps(sample), undefined)
    assert.equal(parseStats(sample)?.speed, 2.5)
  }
})
test('待机旧数不入账，保留读数、清零、跨日均按增量统计', () => {
  const log: StepLog = { days: {} }
  recordSteps(log, 'a', 800, 600, false)
  assert.deepEqual(log.days, {})
  recordSteps(log, 'a', 804, 603, true)
  recordSteps(log, 'a', 804, 603, true)
  recordSteps(log, 'a', 812, 609, false)
  recordSteps(log, 'a', 812, 609, false)
  recordSteps(log, 'a', 812, 0, true)
  assert.equal(log.days.a, 12)
  recordSteps(log, 'a', 0, 0, false)
  recordSteps(log, 'a', 2, 1, true)
  recordSteps(log, 'b', 5, 3, true)
  recordSteps(log, 'b', 0, 0, false)
  recordSteps(log, 'b', 3, 2, true)
  assert.deepEqual(log.days, { a: 14, b: 6 })
})
test('运动中首次接入、临时回退、重连、调速、重启与续走不重复累加', () => {
  const saved = initial()
  let t = new Date(2026, 11, 18, 9).getTime()
  let a = createRhythm(saved, t, () => {})
  function read(seconds: number, steps: number, speed = 2.5) {
    t += 1000
    a.tick(t, 0)
    a.sample(
      ['mode:1', 'sp:' + speed, 'time:' + seconds, 'step:' + steps],
      t,
      true,
    )
  }
  read(651, 953)
  read(652, 954, 2.6)
  a.readFailed(t)
  read(653, 955)
  read(654, 0)
  read(655, 958)
  assert.equal(a.snapshot().todaySteps, 958)
  a = createRhythm(JSON.parse(JSON.stringify(saved)), t, () => {})
  read(656, 960)
  read(657, 961, 0)
  read(1, 1)
  read(2, 3)
  read(3, 4, 0)
  read(4, 5)
  assert.equal(a.snapshot().deviceSteps, 5)
  assert.equal(a.snapshot().todaySteps, 966)
  assert.equal(saved.steps?.days[dateKey(t)], 958)
})
