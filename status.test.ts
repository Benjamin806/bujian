import test from 'node:test'
import assert from 'node:assert/strict'
import { describe, parseStats } from './status.ts'

test('待机读数不代表正在运动', () => {
  assert.deepEqual(parseStats(['mode:2','time:0','sp:0.0','dist:0','cal:0','step:0']), {mode:2, elapsed:0, speed:0})
  assert.equal(describe('state',['stop']), '已停止')
})
test('定速和运动秒数', () => {
  assert.equal(describe('all',['time:1800','sp:2.5','mode:1']), '定速模式 · 2.5 km/h · 30 分 0 秒')
  assert.equal(describe('state',['run']), '运行中')
  assert.equal(describe('start_speed',['2.5']), '设定启动速度 2.5 km/h')
})
test('无效数据不能当作已停机', () => {
  for (const sample of [null,[],['time:0','mode:1'],['sp:2.5','sp:0','mode:1','time:0'],['time:0','sp:','mode:2']])
    assert.equal(parseStats(sample), undefined)
  assert.equal(describe('state',['unknown']), undefined)
  assert.equal(describe('goal',['unknown',90]), undefined)
})
