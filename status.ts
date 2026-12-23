function numberValue(value: unknown) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && /^\d+(\.\d+)?$/.test(value)) return Number(value)
}

export function parseStats(values: unknown) {
  if (!Array.isArray(values)) return
  const fields = new Map<string, number>()
  for (const value of values) {
    if (typeof value !== 'string') continue
    const [key, raw, extra] = value.split(':')
    if (key === 'step') continue
    const num = numberValue(raw)
    if (num === undefined || extra !== undefined) continue
    if (fields.has(key)) return
    fields.set(key, num)
  }
  const speed = fields.get('sp')
  const elapsed = fields.get('time')
  const mode = fields.get('mode')
  if (speed === undefined || speed < 0 || speed > 6 || elapsed === undefined ||
      !Number.isSafeInteger(elapsed) || elapsed < 0 || mode === undefined ||
      ![0, 1, 2].includes(mode)) return
  return { speed, elapsed, mode }
}

export function describe(field: string, values: unknown) {
  if (!Array.isArray(values)) return
  const [value] = values
  if (field === 'all') {
    const stats = parseStats(values)
    if (!stats) return
    const { mode, speed, elapsed } = stats
    const duration = Math.floor(elapsed / 60) + ' 分 ' + elapsed % 60 + ' 秒'
    return [['自动模式', '定速模式', '待机'][mode], speed + ' km/h', duration].join(' · ')
  }
  if (field === 'state' && ['run', 'stop'].includes(value))
    return value === 'run' ? '运行中' : '已停止'
  const n = numberValue(value)
  if (field === 'start_speed' && n !== undefined && n >= 0 && n <= 6)
    return '设定启动速度 ' + n + ' km/h'
  if (field === 'goal' && values.length === 2 && values.every(x => numberValue(x) !== undefined))
    return '目标参数 [' + values.join(', ') + ']（单位未核实）'
}
