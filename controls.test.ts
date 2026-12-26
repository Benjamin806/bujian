import test from 'node:test'
import assert from 'node:assert/strict'
import { controls } from './controls.ts'
function raw(speed = 0, mode = 1, seconds = 0) {
  return ['mode:' + mode, 'sp:' + speed, 'time:' + seconds]
}
function simulation() {
  let now = 1000,
    mode = 2,
    speed = 0,
    initial = 2.5
  const ops: string[] = [],
    messages: string[] = []
  const pad = controls(
    (text) => messages.push(text),
    () => now,
  )
  function advance(ms: number) {
    now += ms
    pad.heartbeat({ locked: false })
  }
  const q = async (op: string) => {
    ops.push(op)
    if (['state', 'all', 'start_speed'].includes(op)) advance(1010)
    if (op === 'manual') mode = 1
    if (op === 'standby') mode = 2
    if (op === 'preset') initial = 2.5
    if (op === 'state') return [speed ? 'run' : 'stop']
    if (op === 'all') return raw(speed, mode)
    if (op === 'start_speed') return [initial]
    if (op === 'run') speed = 2.5
    if (op === 'halt') speed = 0
    if (op === 'up:2.5') speed = 2.6
    return ['sent']
  }
  const press = (key: string) =>
    pad.request(
      key,
      {
        online: true,
        awaiting: false,
        prefs: { stop: true },
        elapsed: 40,
        speed,
      },
      speed,
    )
  const poll = async () => pad.step(await q('all'), q)
  return {
    pad,
    ops,
    messages,
    press,
    poll,
    advance,
    preset: () => (initial = 1.5),
    q,
  }
}
test('待机、设定速度不一致、M 档与一次启动', async () => {
  const a = simulation()
  a.preset()
  a.press('startWalk')
  a.press('startWalk')
  for (let i = 0; i < 7; i++) await a.poll()
  assert.deepEqual(
    a.ops.filter((x) => !['state', 'all', 'start_speed'].includes(x)),
    ['manual', 'preset', 'run'],
  )
  assert.equal(a.pad.view().control, 'idle')
  a.press('up')
  a.press('up')
  await a.poll()
  await a.poll()
  assert.equal(a.ops.filter((x) => x === 'up:2.5').length, 1)
  a.press('down')
  a.press('halt')
  await a.poll()
  await a.poll()
  assert.equal(a.ops.includes('down:2.6'), false)
  assert.equal(a.ops.filter((x) => x === 'halt').length, 1)
})
test('取消、锁屏、延迟后不启动', async () => {
  for (const action of ['cancel', 'lock', 'delay']) {
    const a = simulation()
    a.press('startWalk')
    await a.poll()
    assert.equal(a.pad.view().control, 'prepare')
    if (action === 'cancel') a.press('cancel')
    if (action === 'lock') a.pad.heartbeat({ locked: true })
    if (action === 'delay') a.advance(25000)
    for (let i = 0; i < 5; i++) await a.poll()
    assert.equal(a.ops.includes('run'), false)
  }
})

test('准备阶段停止会撤销启动，重复点击只停一次', async () => {
  const a = simulation()
  a.press('startWalk')
  await a.poll()
  a.press('halt')
  a.press('halt')
  await a.poll()
  await a.poll()
  assert.deepEqual(
    a.ops.filter((op) => op === 'halt' || op === 'run'),
    ['halt'],
  )
})

test('M 档核对完毕立即发出启动，不额外等待或重复发送', async () => {
  const a = simulation()
  a.press('startWalk')
  await a.poll()
  a.ops.length = 0
  await a.poll()
  assert.deepEqual(a.ops, ['all', 'start_speed', 'state', 'all', 'run'])
  assert.equal(a.pad.view().control, 'starting')
  await a.poll()
  assert.equal(a.ops.filter((op) => op === 'run').length, 1)
})
test('停稳确认过期被拦下时，在原期限内重新核对，启动最多发一次', async () => {
  for (const op of ['manual', 'preset', 'run']) {
    const a = simulation()
    a.preset()
    let blocked = 0
    const q = async (name: string) => {
      if (name === op && !blocked) {
        blocked++
        return ['blocked']
      }
      return a.q(name)
    }
    a.press('startWalk')
    for (let i = 0; i < 6; i++) await a.pad.step(await q('all'), q)
    assert.equal(blocked, 1)
    assert.deepEqual(
      a.ops.filter((x) => !['state', 'all', 'start_speed'].includes(x)),
      ['manual', 'preset', 'run'],
    )
    assert.equal(a.pad.view().control, 'idle')
    assert.deepEqual(a.messages, [])
  }
})
test('一直被拦下时到点击期限为止，期间可取消，锁屏也会撤销', async () => {
  for (const reason of ['timeout', 'cancel', 'lock']) {
    const a = simulation()
    const q = async (name: string) =>
      name === 'run' ? (a.ops.push(name), ['blocked']) : a.q(name)
    a.press('startWalk')
    while (!a.ops.includes('run')) await a.pad.step(await q('all'), q)
    assert.equal(a.pad.view().control, 'prepare')
    if (reason === 'cancel') a.press('cancel')
    if (reason === 'lock') a.pad.heartbeat({ locked: true })
    const count = a.ops.filter((x) => x === 'run').length
    for (let i = 0; i < 12; i++) await a.pad.step(await q('all'), q)
    assert.equal(a.pad.view().control, 'idle')
    assert.deepEqual(
      a.messages,
      reason === 'timeout' ? ['未能及时确认，启动已取消。'] : [],
    )
    if (reason !== 'timeout')
      assert.equal(a.ops.filter((x) => x === 'run').length, count)
  }
})
test('最后一次读回时锁屏、取消或走步带已转动都不会发出启动', async () => {
  for (const reason of ['lock', 'cancel', 'moving']) {
    const a = simulation()
    a.press('startWalk')
    a.pad.heartbeat({ locked: false })
    await a.pad.step(raw(), async (op) => {
      if (op === 'start_speed') return [2.5]
      if (op === 'state') return ['stop']
      assert.equal(op, 'all')
      if (reason === 'lock') a.pad.heartbeat({ locked: true })
      if (reason === 'cancel') a.press('cancel')
      return raw(reason === 'moving' ? 1 : 0)
    })
    assert.equal(a.pad.view().control, 'idle')
  }
})

test('点击后 0.5 秒或 1.4 秒切到其他窗口，检查通过只启动一次', async () => {
  for (const delay of [504, 1441]) {
    let now = 10000
    const start = now
    const pad = controls(
      () => {},
      () => now,
    )
    const session = { locked: false, front: true }
    pad.heartbeat(session)
    pad.request(
      'startWalk',
      {
        online: true,
        awaiting: false,
        speed: 0,
        elapsed: 0,
        prefs: { stop: true },
      },
      0,
    )
    const ops: string[] = []
    await pad.step(raw(), async (op) => {
      ops.push(op)
      if (op === 'run') return ['sent']
      now += 1000
      session.front = now - start < delay
      pad.heartbeat(session)
      if (op === 'start_speed') return [2.5]
      if (op === 'state') return ['stop']
      return raw()
    })
    assert.equal(session.front, false)
    assert.deepEqual(ops, ['start_speed', 'state', 'all', 'run'])
    assert.equal(pad.view().control, 'starting')
  }
})
test('准备时休眠、心跳中断，恢复桌面后不会补发', async () => {
  for (const reason of ['sleep', 'gap']) {
    const a = simulation()
    a.press('startWalk')
    await a.poll()
    if (reason === 'sleep') a.pad.heartbeat({ locked: false, sleeping: true })
    else a.advance(3000)
    a.pad.heartbeat({ locked: false })
    await a.poll()
    assert.equal(a.pad.view().control, 'idle')
    assert.equal(a.ops.includes('run'), false)
  }
})

test('调速保护看本轮时长，设备累计读数超出 30 分钟仍可调速', async () => {
  const a = simulation()
  a.pad.request(
    'up',
    {
      online: true,
      awaiting: false,
      prefs: { stop: true },
      elapsed: 1710,
      speed: 2.5,
    },
    2.5,
  )
  await a.pad.step(
    raw(2.5, 1, 1819),
    async (op) => {
      a.ops.push(op)
      return ['sent']
    },
    1710,
  )
  assert.deepEqual(a.ops, ['up:2.5'])
})

test('手动待机只切模式，确认后等待下一次点击才唤醒', async () => {
  const a = simulation()
  await a.q('manual')
  await a.poll()
  a.press('standby')
  a.press('standby')
  await a.poll()
  await a.poll()
  assert.equal(a.pad.view().control, 'idle')
  assert.equal(a.pad.view().inStandby, true)
  assert.deepEqual(a.ops.slice(2), [
    'all',
    'state',
    'all',
    'standby',
    'all',
    'state',
  ])
  a.press('startWalk')
  for (let i = 0; i < 4; i++) await a.poll()
  assert.deepEqual(
    a.ops.filter((x) => ['standby', 'manual', 'run'].includes(x)),
    ['manual', 'standby', 'manual', 'run'],
  )
})

test('连续静止满 600 秒只待机一次，临时续走暂停、断联或新运动重新计时', async () => {
  for (const interruption of [
    'none',
    'pause',
    'gap',
    'motion',
    'offline',
    'change',
  ]) {
    const a = simulation()
    await a.q('manual')
    for (let i = 0; i <= 60; i++) {
      if (i) a.advance(i === 40 && interruption === 'gap' ? 16000 : 10000)
      if (i === 40 && interruption === 'offline') a.pad.reset()
      await a.pad.step(
        raw(
          i === 40 && interruption === 'motion' ? 2.5 : 0,
          1,
          i === 40 && interruption === 'change' ? 1 : 0,
        ),
        a.q,
        0,
        interruption === 'pause',
      )
      assert.equal(
        a.ops.includes('standby'),
        i === 60 && interruption === 'none',
      )
    }
    if (interruption === 'none') {
      for (let i = 0; i < 70; i++) {
        a.advance(10000)
        await a.poll()
      }
      assert.equal(a.ops.filter((x) => x === 'standby').length, 1)
      assert.ok(a.pad.view().inStandby)
    }
    assert.ok(!a.ops.includes('run'))
  }
})

test('确认待机时状态改变、速度非零、已待机或收到停止请求均不发送待机', async () => {
  for (const condition of [
    'run',
    'moving',
    'mode',
    'halt',
    'expired',
    'already',
  ]) {
    const a = simulation()
    a.press('standby')
    await a.pad.step(raw(0, condition === 'already' ? 2 : 1), async (op) => {
      if (op === 'state') return [condition === 'run' ? 'run' : 'stop']
      if (op === 'all') {
        if (condition === 'halt') a.press('halt')
        if (condition === 'expired') a.advance(12000)
        return raw(condition === 'moving' ? 1 : 0, condition === 'mode' ? 0 : 1)
      }
      throw Error('意外指令 ' + op)
    })
    assert.equal(
      a.pad.view().control,
      condition === 'halt' ? 'stopping' : 'idle',
    )
  }
})

test('通电准备中丢包重新核实，计时变化、取消或超时都不补发启动', async () => {
  for (const reason of ['ok', 'changed', 'cancel', 'timeout']) {
    const a = simulation()
    await a.q('manual')
    a.pad.heartbeat({ locked: false })
    a.press('startWalk')
    await assert.rejects(
      a.pad.step(raw(), async () => {
        throw Error('丢包')
      }),
    )
    a.pad.recoverConnection()
    if (reason === 'cancel') a.press('cancel')
    if (reason === 'timeout') for (let i = 0; i < 10; i++) a.advance(1000)
    await a.pad.step(raw(), async (op) =>
      op === 'all' && reason === 'changed' ? raw(0, 1, 3) : a.q(op),
    )
    assert.equal(
      a.ops.filter((op) => op === 'run').length,
      reason === 'ok' ? 1 : 0,
    )
  }
})

test('启动回复丢失或首读失败只读核实，不重复启动，不接管超时或不匹配的运动', async () => {
  for (const reason of [
    'lost',
    'uncertain',
    'first',
    'stop',
    'jump',
    'stale',
    'wrongMode',
    'expired',
    'halt',
  ]) {
    const a = simulation()
    await a.q('manual')
    a.pad.heartbeat({ locked: false })
    a.press('startWalk')
    const launch = a.pad.step(raw(), async (op) => {
      const response = await a.q(op)
      if (op === 'run' && reason === 'lost') throw Error('启动回复丢失')
      if (op === 'run' && reason === 'uncertain') return ['uncertain']
      return response
    })
    if (reason === 'lost') await assert.rejects(launch)
    else await launch
    if (reason !== 'uncertain') a.pad.recoverConnection()
    a.advance(reason === 'expired' ? 46000 : 6000)
    if (reason === 'halt') a.press('halt')
    const result = await a.pad.verifyLaunch(
      raw(2.5, 1, reason === 'stale' ? 200 : 4),
      async (op) => {
        if (op === 'state' && reason === 'stop') return ['stop']
        if (op === 'all')
          return raw(
            2.5,
            reason === 'wrongMode' ? 0 : 1,
            reason === 'jump' ? 100 : 6,
          )
        return a.q(op)
      },
    )
    assert.equal(
      result?.baseline,
      ['lost', 'uncertain', 'first'].includes(reason) ? 0 : undefined,
    )
    assert.equal(a.ops.filter((op) => op === 'run').length, 1)
    assert.equal(a.ops.includes('halt'), false)
  }
})

test('发令后首读计时未更新，超过 20 秒仍可只读复核，保留旧秒数且不重发', async () => {
  const a = simulation()
  a.pad.heartbeat({ locked: false })
  a.press('startWalk')
  const ops: string[] = []
  await a.pad.step(raw(0, 1, 109), async (op) => {
    ops.push(op)
    if (op === 'all') return raw(0, 1, 109)
    if (op === 'state') return ['stop']
    if (op === 'start_speed') return [2.5]
    return ['uncertain']
  })
  a.advance(18000)
  const check = async (first: number, second: number) =>
    a.pad.verifyLaunch(raw(2.5, 1, first), async (op) => {
      ops.push(op)
      a.advance(1000)
      return op === 'state' ? ['run'] : raw(2.5, 1, second)
    })
  assert.equal((await check(124, 124))?.retry, true)
  a.advance(4000)
  assert.equal((await check(130, 132))?.baseline, 109)
  assert.deepEqual(ops.slice(ops.indexOf('run')), [
    'run',
    'state',
    'all',
    'state',
    'all',
  ])
})
