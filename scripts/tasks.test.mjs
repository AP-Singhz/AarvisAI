import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createTasks } from './tasks.mjs'

const task = (id) => ({ id, title: `Task ${id}`, completed: false, createdAt: '2026-10-28T12:00:00Z' })
function setup(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'aarvis-tasks-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return { root, tasks: createTasks(root) }
}
test('shared tasks persist across restarts and legacy imports do not duplicate IDs', (t) => {
  const { root, tasks } = setup(t)
  tasks.apply([{ id: 'desktop-import', type: 'add', task: task('one') }])
  const after = tasks.apply([{ id: 'phone-import', type: 'add', task: task('one') }])
  assert.equal(after.tasks.length, 1)
  assert.deepEqual(createTasks(root).snapshot(), after)
})
test('independent device operations merge without replacing the other device list', (t) => {
  const { tasks } = setup(t)
  tasks.apply([{ id: 'desktop', type: 'add', task: task('desktop') }])
  tasks.apply([{ id: 'phone', type: 'add', task: task('phone') }])
  tasks.apply([{ id: 'done', type: 'complete', taskId: 'desktop', completed: true }])
  const result = tasks.apply([{ id: 'delete', type: 'remove', taskId: 'phone' }])
  assert.deepEqual(result.tasks, [{ ...task('desktop'), completed: true }])
})
test('retrying an acknowledged add after deletion cannot resurrect the task', (t) => {
  const { root, tasks } = setup(t)
  const add = { id: 'offline-add', type: 'add', task: task('one') }
  tasks.apply([add])
  tasks.apply([{ id: 'remove', type: 'remove', taskId: 'one' }])
  assert.equal(createTasks(root).apply([add]).tasks.length, 0)
})
test('invalid batches are atomic and cannot corrupt stored tasks', (t) => {
  const { tasks } = setup(t)
  tasks.apply([{ id: 'existing', type: 'add', task: task('one') }])
  assert.throws(() => tasks.apply([{ id: 'good', type: 'remove', taskId: 'one' }, { id: 'bad', type: 'add', task: { ...task('two'), title: '' } }]), /Invalid task operation/)
  assert.equal(tasks.snapshot().tasks.length, 1)
  assert.throws(() => tasks.apply([{ id: 'bad-date', type: 'add', task: { ...task('two'), createdAt: 'not-a-date' } }]), /Invalid/)
})
test('corrupt task storage is reported, not reset to an empty success state', (t) => {
  const { root } = setup(t)
  mkdirSync(path.join(root, '.aarvis'))
  writeFileSync(path.join(root, '.aarvis', 'tasks.json'), '{broken')
  assert.throws(() => createTasks(root), /not been overwritten/)
})
