import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const text = (value, limit) => typeof value === 'string' && value.trim().length > 0 && value.length <= limit && !/[\u0000-\u001f]/.test(value)
const validTask = (task) => task && text(task.id, 100) && text(task.title, 500) && typeof task.completed === 'boolean' &&
  typeof task.createdAt === 'string' && Number.isFinite(Date.parse(task.createdAt))

export function createTasks(projectRoot) {
  const file = path.join(projectRoot, '.aarvis', 'tasks.json')
  let state = { tasks: [], applied: [] }
  if (existsSync(file)) {
    try {
      state = JSON.parse(readFileSync(file, 'utf8'))
      if (!Array.isArray(state.tasks) || !state.tasks.every(validTask) || !Array.isArray(state.applied) ||
        !state.applied.every((id) => text(id, 100)) || new Set(state.tasks.map((task) => task.id)).size !== state.tasks.length) throw new Error('Invalid tasks.')
    } catch { throw new Error('Shared task memory could not be read. Repair .aarvis/tasks.json; existing data has not been overwritten.') }
  }
  function snapshot() { return { tasks: state.tasks.map((task) => ({ ...task })) } }
  function apply(operations) {
    if (!Array.isArray(operations) || operations.length > 500) throw new Error('Send at most 500 task operations at a time.')
    for (const operation of operations) {
      if (!operation || !text(operation.id, 100) || !['add', 'complete', 'remove'].includes(operation.type) ||
        (operation.type === 'add' ? !validTask(operation.task) : !text(operation.taskId, 100)) ||
        (operation.type === 'complete' && typeof operation.completed !== 'boolean')) throw new Error('Invalid task operation.')
    }
    let tasks = state.tasks.map((task) => ({ ...task }))
    const applied = new Set(state.applied)
    for (const operation of operations) {
      if (applied.has(operation.id)) continue
      if (operation.type === 'add' && !tasks.some((task) => task.id === operation.task.id)) tasks.unshift({ ...operation.task })
      if (operation.type === 'complete') tasks = tasks.map((task) => task.id === operation.taskId ? { ...task, completed: operation.completed } : task)
      if (operation.type === 'remove') tasks = tasks.filter((task) => task.id !== operation.taskId)
      applied.add(operation.id)
    }
    if (tasks.length > 5000) throw new Error('Shared memory holds at most 5000 tasks. Remove finished tasks before adding more.')
    if (operations.length) {
      const next = { tasks, applied: [...applied].slice(-10_000) }
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(`${file}.tmp`, JSON.stringify(next), { mode: 0o600 })
      renameSync(`${file}.tmp`, file)
      state = next
    }
    return snapshot()
  }
  return { snapshot, apply }
}
