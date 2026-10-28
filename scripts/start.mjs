import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const env = { ...process.env, AARVIS_CLI_TOKEN: process.env.AARVIS_CLI_TOKEN || randomBytes(32).toString('hex') }
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'

const children = [
  spawn(process.execPath, [path.join(root, 'scripts', 'aarvis-cli.mjs')], { cwd: root, env, stdio: 'inherit' }),
  spawn(npm, ['run', 'dev', '--', ...(process.env.AARVIS_NO_OPEN ? [] : ['--open'])], { cwd: root, env, stdio: 'inherit', shell: process.platform === 'win32' }),
]

function stop() {
  for (const child of children) child.kill()
}

for (const child of children) child.on('exit', stop)
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
