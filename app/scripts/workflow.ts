import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { compilePackage } from '../src/shared/workflow/compiler'
import { serializeWorkflowLock, WORKFLOW_LOCKFILE, type WorkflowLockT } from '../src/shared/workflow/lockfile'
import { createCheckRunner } from '../src/run-host/workflow/checks'
import { FakeStepExecutor } from '../src/run-host/workflow/executor'
import { WorkflowRuntime } from '../src/run-host/workflow/runtime'

function usage(): never {
  console.error('usage: workflow <compile|run> <package-dir> [--write-lock] [--keep]')
  process.exit(2)
}

function readPackageFiles(root: string): Record<string, string> {
  const files: Record<string, string> = {}
  const walk = (dir: string, prefix: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '.ultra') continue
      const abs = path.join(dir, entry.name)
      const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        walk(abs, rel)
      } else if (entry.isFile()) {
        try {
          files[rel] = fs.readFileSync(abs, 'utf8')
        } catch {
          /* binary or unreadable; checks that need it will refuse */
        }
      }
    }
  }
  walk(root, '')
  return files
}

function writeLock(root: string, lock: WorkflowLockT): void {
  const target = path.join(root, WORKFLOW_LOCKFILE)
  const tmp = `${target}.tmp-${process.pid}`
  fs.writeFileSync(tmp, serializeWorkflowLock(lock), 'utf8')
  fs.renameSync(tmp, target)
}

async function main(): Promise<void> {
  const [command, target, ...flags] = process.argv.slice(2)
  if (command === undefined || target === undefined) usage()
  const root = path.resolve(target)
  const compiled = compilePackage(root)
  if (!compiled.ok) {
    for (const issue of compiled.issues) console.error(`${issue.file} ${issue.field}: ${issue.message}`)
    process.exit(1)
  }
  const { lock } = compiled

  if (command === 'compile') {
    if (flags.includes('--write-lock')) writeLock(root, lock)
    console.log(`${lock.workflow.id}@${lock.workflow.version}`)
    console.log(`irHash ${lock.irHash}`)
    console.log(`files ${Object.keys(lock.files).length}`)
    return
  }

  if (command !== 'run' && command !== 'test') usage()

  const runDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-workflow-run-'))
  const files = readPackageFiles(root)
  const runtime = new WorkflowRuntime({
    lock,
    runDir,
    executor: new FakeStepExecutor(),
    checks: createCheckRunner({ files }),
  })
  const result = await runtime.run()
  console.log(`status ${result.status}`)
  console.log(`run ${result.runDir}`)
  if (result.error) console.error(`${result.error.code}: ${result.error.message}`)
  for (const artifact of result.manifest.outputs) {
    console.log(`artifact ${artifact.name} ${artifact.path} ${artifact.sha256.slice(0, 12)}`)
  }
  if (!flags.includes('--keep')) fs.rmSync(runDir, { recursive: true, force: true })
  if (result.status !== 'done') process.exit(1)
}

void main()
