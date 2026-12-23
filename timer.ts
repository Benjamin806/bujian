import { parseStats } from './status.ts'

export function newTimer(
  resume?: { at: number; device: number },
  verifiedAt?: number,
) {
  let ready = verifiedAt !== undefined
  let previous = resume?.device
  let lastSeen = resume ? resume.at / 1000 : (verifiedAt ?? 0)
  let startedAt = lastSeen - (previous ?? 0)

  function reset() {
    ready = false
    previous = undefined
  }

  function sample(
    now: number,
    data: unknown,
    limit = 1800,
    baseline = 0,
    maxGap = 15,
    verifiedRamp = false,
  ) {
    const current = parseStats(data)
    if (!current) throw Error('运动数据不完整')
    const { speed, elapsed, mode } = current
    const gap = now - lastSeen
    lastSeen = now
    if (previous !== undefined && (gap < 0 || gap > maxGap))
      throw Error('读数不连续，已取消本轮自动停机')
    if (mode !== 1 || speed === 0) {
      const active = previous !== undefined
      reset()
      ready = speed === 0
      return active ? 'cancel' : 'idle'
    }
    if (previous === undefined) {
      if (
        !ready ||
        elapsed < baseline ||
        (!verifiedRamp && (elapsed - baseline > 20 || gap > 15)) ||
        gap > maxGap ||
        elapsed >= limit ||
        gap < 0
      ) {
        reset()
        return 'ignore'
      }
      if (speed !== 2.5) return 'waiting'
      startedAt = now - elapsed
      previous = elapsed
      return 'start'
    }
    // 用户改速仍计时。计时器回退可能表示两次采样之间已经重新开过机。
    if (elapsed < previous || Math.abs(now - startedAt - elapsed) > 10) {
      reset()
      return 'cancel'
    }
    previous = elapsed
    if (elapsed < limit) return 'walking'
    reset()
    return elapsed <= limit + 15 ? 'due' : 'cancel'
  }
  return sample
}
