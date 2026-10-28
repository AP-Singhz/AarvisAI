import assert from 'node:assert/strict'
import { test } from 'node:test'
import os from 'node:os'
import path from 'node:path'
import { createPowerController } from './power.mjs'

function setup(overrides = {}) {
  const calls = []
  const power = createPowerController({
    projectRoot: path.join(os.tmpdir(), 'aarvis-power-test-no-persisted-state'),
    run: async (action) => { calls.push(action) },
    keepAwake: async () => {
      calls.push('keep-awake')
      return () => { calls.push('release-awake') }
    },
    onIdle: async () => { calls.push('unload-model') },
    ...overrides,
  })
  return { calls, power }
}

test('opening, initializing and reading state never change monitors or power on a fresh install', async () => {
  const { power, calls } = setup()
  await power.initialize()
  assert.deepEqual(power.state(), { lowPower: false, busy: false })
  assert.deepEqual(calls, [])
})

test('standby turns all monitors off and keeps the PC awake; restore does not turn monitors on', async () => {
  const { power, calls } = setup()
  await power.standby()
  assert.deepEqual(power.state(), { lowPower: true, busy: false })
  await power.restore()
  assert.deepEqual(calls, ['keep-awake', 'low', 'unload-model', 'monitors-off', 'restore', 'release-awake'])
  assert.deepEqual(power.state(), { lowPower: false, busy: false })
})

test('only an explicit monitors-on action turns the screens on, without exiting low power', async () => {
  const { power, calls } = setup()
  await power.standby()
  calls.length = 0
  await power.monitorsOn()
  assert.deepEqual(calls, ['monitors-on'])
  assert.equal(power.state().lowPower, true)
})

test('normal requests leave the Windows power plan untouched', async () => {
  const { power, calls } = setup()
  assert.equal(await power.withPerformance(async () => 'answer'), 'answer')
  assert.deepEqual(calls, [])
  assert.equal(power.state().busy, false)
})

test('overlapping requests boost once and return to low power only after the last request', async () => {
  const { power, calls } = setup()
  await power.standby()
  calls.length = 0
  const first = Promise.withResolvers()
  const second = Promise.withResolvers()
  const started = Promise.withResolvers()
  const a = power.withPerformance(() => first.promise)
  const b = power.withPerformance(() => { started.resolve(); return second.promise })
  await started.promise
  assert.deepEqual(calls, ['normal'])
  assert.equal(power.state().busy, true)
  first.resolve('one')
  assert.equal(await a, 'one')
  assert.deepEqual(calls, ['normal'])
  second.resolve('two')
  assert.equal(await b, 'two')
  assert.deepEqual(calls, ['normal', 'low', 'unload-model'])
  assert.equal(power.state().busy, false)
})

test('failed work returns to low power and surfaces the original error', async () => {
  const { power, calls } = setup()
  await power.standby()
  calls.length = 0
  await assert.rejects(power.withPerformance(async () => { throw new Error('AI unavailable') }), /AI unavailable/)
  assert.deepEqual(calls, ['normal', 'low', 'unload-model'])
  assert.equal(power.state().busy, false)
})

test('standby during active work preserves performance until work finishes', async () => {
  const { power, calls } = setup()
  const work = Promise.withResolvers()
  const started = Promise.withResolvers()
  const result = power.withPerformance(() => { started.resolve(); return work.promise })
  await started.promise
  await power.standby()
  assert.deepEqual(calls, ['keep-awake', 'low', 'normal', 'monitors-off'])
  work.resolve()
  await result
  assert.deepEqual(calls.slice(-2), ['low', 'unload-model'])
})

test('exiting low power during work does not re-enable it when the request finishes', async () => {
  const { power, calls } = setup()
  await power.standby()
  const work = Promise.withResolvers()
  const started = Promise.withResolvers()
  const result = power.withPerformance(() => { started.resolve(); return work.promise })
  await started.promise
  await power.restore()
  calls.length = 0
  work.resolve()
  await result
  assert.deepEqual(calls, [])
  assert.equal(power.state().lowPower, false)
})

test('Windows failures reject instead of reporting success and do not poison later commands', async () => {
  let fail = true
  const { power } = setup({ run: async () => { if (fail) throw new Error('powercfg failed') } })
  await assert.rejects(power.standby(), /powercfg failed/)
  assert.equal(power.state().lowPower, false)
  fail = false
  await power.standby()
  assert.equal(power.state().lowPower, true)
})

test('a failed boost does not run the expensive operation or leave the request counter busy', async () => {
  const { power } = setup({ run: async (action) => { if (action === 'normal') throw new Error('boost failed') } })
  await power.standby()
  let ran = false
  await assert.rejects(power.withPerformance(async () => { ran = true }), /boost failed/)
  assert.equal(ran, false)
  assert.equal(power.state().busy, false)
})
