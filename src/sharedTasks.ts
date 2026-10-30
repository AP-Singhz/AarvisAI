import { useCallback, useEffect, useRef, useState, type SetStateAction } from 'react'

export type Task = { id: string; title: string; completed: boolean; createdAt: string }
type Operation = { id: string } & (
  | { type: 'add'; task: Task }
  | { type: 'complete'; taskId: string; completed: boolean }
  | { type: 'remove'; taskId: string }
)
type LocalState = { tasks: Task[]; pending: Operation[] }
const key = 'aarvis.shared-tasks.v1'
const newId = () => crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`
function isTask(value: unknown): value is Task {
  if (!value || typeof value !== 'object') return false
  const task = value as Record<string, unknown>
  return typeof task.id === 'string' && typeof task.title === 'string' && task.title.length <= 500 &&
    typeof task.completed === 'boolean' && typeof task.createdAt === 'string' && Number.isFinite(Date.parse(task.createdAt))
}
function isOperation(value: unknown): value is Operation {
  if (!value || typeof value !== 'object') return false
  const op = value as Record<string, unknown>
  return typeof op.id === 'string' && (op.type === 'add' ? isTask(op.task) :
    typeof op.taskId === 'string' && (op.type === 'remove' || (op.type === 'complete' && typeof op.completed === 'boolean')))
}
function load(): { state: LocalState; error: string } {
  try {
    const cached = localStorage.getItem(key)
    if (cached) {
      const value: unknown = JSON.parse(cached)
      if (!value || typeof value !== 'object' || !('tasks' in value) || !Array.isArray(value.tasks) || !value.tasks.every(isTask) ||
        !('pending' in value) || !Array.isArray(value.pending) || !value.pending.every(isOperation)) throw new Error('Shared task cache is invalid; it has not been overwritten.')
      return { state: { tasks: value.tasks, pending: value.pending }, error: '' }
    }
    const legacy = localStorage.getItem('aarvis.tasks.v1')
    const tasks: unknown = legacy ? JSON.parse(legacy) : []
    if (!Array.isArray(tasks) || !tasks.every(isTask)) throw new Error('Existing browser tasks could not be migrated; the original list has not been changed.')
    return { state: { tasks, pending: [...tasks].reverse().map((task) => ({ id: newId(), type: 'add', task })) }, error: '' }
  } catch (error) {
    return { state: { tasks: [], pending: [] }, error: error instanceof Error ? error.message : 'Task storage could not be read.' }
  }
}
function replay(tasks: Task[], operations: Operation[]) {
  let next = tasks
  for (const op of operations) {
    if (op.type === 'add' && !next.some((task) => task.id === op.task.id)) next = [op.task, ...next]
    if (op.type === 'remove') next = next.filter((task) => task.id !== op.taskId)
    if (op.type === 'complete') next = next.map((task) => task.id === op.taskId ? { ...task, completed: op.completed } : task)
  }
  return next
}

export function useSharedTasks(token: string) {
  const [initial] = useState(load)
  const [state, setState] = useState(initial.state)
  const stateRef = useRef(state)
  const [error, setError] = useState(initial.error)
  const [cacheError, setCacheError] = useState('')
  const [synced, setSynced] = useState(false)
  const syncing = useRef(false)
  const mounted = useRef(false)
  const canWrite = !initial.error
  const update = useCallback((next: LocalState) => {
    stateRef.current = next
    try { localStorage.setItem(key, JSON.stringify(next)); setCacheError('') }
    catch (failure) { setCacheError(failure instanceof Error ? `Task cache could not be saved: ${failure.message}` : 'Task cache could not be saved.') }
    setState(next)
  }, [])
  const setTasks = useCallback((action: SetStateAction<Task[]>) => {
    if (!canWrite) { setError(initial.error); return }
    const current = stateRef.current
    const next = typeof action === 'function' ? action(current.tasks) : action
    const operations: Operation[] = []
    for (const task of next) {
      const prior = current.tasks.find((item) => item.id === task.id)
      if (!prior) operations.push({ id: newId(), type: 'add', task })
      else if (prior.completed !== task.completed) operations.push({ id: newId(), type: 'complete', taskId: task.id, completed: task.completed })
    }
    for (const task of current.tasks) if (!next.some((item) => item.id === task.id)) operations.push({ id: newId(), type: 'remove', taskId: task.id })
    update({ tasks: next, pending: [...current.pending, ...operations] })
    setSynced(false)
  }, [canWrite, initial.error, update])

  const sync = useCallback(async () => {
    if (!token || !canWrite || syncing.current) return
    syncing.current = true
    const batch = stateRef.current.pending.slice(0, 500)
    try {
      const response = await fetch('/api/tasks/sync', {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ operations: batch }), signal: AbortSignal.timeout(10_000),
      })
      const result = await response.json() as { tasks?: unknown; error?: string }
      if (!response.ok) throw new Error(result.error ?? `Task sync failed (${response.status}).`)
      if (!Array.isArray(result.tasks) || !result.tasks.every(isTask)) throw new Error('The PC returned an invalid task list.')
      if (!mounted.current) return
      const acknowledged = new Set(batch.map((op) => op.id))
      const pending = stateRef.current.pending.filter((op) => !acknowledged.has(op.id))
      update({ tasks: replay(result.tasks, pending), pending })
      setSynced(pending.length === 0)
      setError('')
    } catch (failure) {
      if (mounted.current) { setSynced(false); setError(`Tasks kept on this device; waiting to sync with PC. ${failure instanceof Error ? failure.message : 'Connection failed.'}`) }
    } finally { syncing.current = false }
  }, [token, canWrite, update])
  useEffect(() => {
    mounted.current = true
    if (canWrite) update(stateRef.current)
    void sync()
    const visible = () => { if (document.visibilityState === 'visible') void sync() }
    const timer = window.setInterval(visible, 15_000)
    document.addEventListener('visibilitychange', visible)
    window.addEventListener('online', visible)
    return () => { mounted.current = false; window.clearInterval(timer); document.removeEventListener('visibilitychange', visible); window.removeEventListener('online', visible) }
  }, [sync, canWrite, update])
  useEffect(() => {
    if (!state.pending.length) return
    const timer = window.setTimeout(() => void sync(), 200)
    return () => window.clearTimeout(timer)
  }, [state.pending, sync])
  return { tasks: state.tasks, setTasks, ready: canWrite, error: cacheError || error, synced }
}
