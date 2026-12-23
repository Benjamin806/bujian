import test from 'node:test'
import assert from 'node:assert/strict'
import { newTimer } from './timer.ts'

function sample(t: number, speed = 2.5, mode = 1) {
  return ['time:' + t, 'sp:' + speed, 'mode:' + mode]
}

test('已有运动、自动模式、非目标速度均不接管', () => {
  const check = newTimer()
  assert.equal(check(1,sample(2)), 'ignore')
  assert.equal(check(5,sample(0,0,2)), 'idle')
  assert.equal(check(10,sample(3,2.5,0)), 'idle')
  assert.equal(check(14,sample(7)), 'ignore')
  check(16,sample(0,0))
  assert.equal(check(18,sample(2,1)), 'waiting')
  assert.equal(check(30,sample(14,1.5)), 'waiting')
  assert.equal(check(39,sample(23)), 'ignore')
})
test('只在机器计时达到 1800 秒后触发一次，允许中途改速', () => {
  const check = newTimer()
  check(0,sample(0,0))
  assert.equal(check(5,sample(3)), 'start')
  for (let i=6; i<1800; i+=3) assert.equal(check(i+2,sample(i,2)), 'walking')
  assert.equal(check(1801,sample(1799)), 'walking')
  assert.equal(check(1803,sample(1801)), 'due')
  assert.equal(check(1806,sample(1804)), 'ignore')
})
test('提前手动停止、再次启动、机器时间重置', () => {
  const check = newTimer()
  check(0,sample(0,0))
  check(5,sample(3))
  assert.equal(check(10,sample(0,0)), 'cancel')
  assert.equal(check(14,sample(3)), 'start')
  assert.equal(check(18,sample(1)), 'cancel')
})
test('网络中断、时钟跳变、坏数据均不会发送到时信号', () => {
  const check = newTimer()
  check(0,sample(0,0))
  check(5,sample(3))
  assert.throws(() => check(1801,sample(1800)))
  assert.throws(() => check(1802,null))
  const check2 = newTimer()
  check2(0,sample(0,0))
  check2(3,sample(2))
  assert.equal(check2(6,sample(1800)), 'cancel')
})
