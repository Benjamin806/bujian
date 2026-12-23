export interface StepLog {
  days: Record<string, number>
  last?: { value: number; seconds: number; moving: boolean }
}

// step 是设备累计值。计步与控速、停机解析隔离，缺失或重复时忽略本次计步。
export function readSteps(raw: unknown) {
  if (!Array.isArray(raw)) return
  const fields = raw.filter(
    (x) => typeof x === 'string' && x.startsWith('step:'),
  )
  if (fields.length !== 1 || !/^step:\d+$/.test(fields[0])) return
  const count = Number(fields[0].slice(5))
  if (Number.isSafeInteger(count)) return count
}

export function recordSteps(
  log: StepLog,
  day: string,
  value: number,
  seconds: number,
  moving: boolean,
) {
  const prev = log.last
  // 停机后可能保留上一次运动的读数，不把旧读数算到首次打开应用的当天。
  if (moving || prev?.moving) {
    const reset =
      prev &&
      moving &&
      value < prev.value &&
      (seconds < prev.seconds || !prev.moving)
    if (!prev || reset || value >= prev.value) {
      const delta = !prev || reset ? value : value - prev.value
      if (moving || delta > 0) log.days[day] = (log.days[day] ?? 0) + delta
    } else if (moving) {
      // 时钟继续但步数暂时倒退，等待下一次有效读数，避免重复累加。
      return
    }
  }
  log.last = { value, seconds, moving }
}
