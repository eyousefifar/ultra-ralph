import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PackageApi } from '@shared/preload-api'
import { PackageStore } from '@/stores/package-store'
import { PackageView } from './package-view'

const LOCK = {
  workflow: { id: 'acme/report', version: '1.2.0' },
  irHash: 'sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
}

function install(overrides: Partial<PackageApi> = {}): PackageApi {
  const disk = new Map<string, string>([
    ['workflow.json', '{"id":"acme/report"}'],
    ['steps/a.md', '# Step A'],
    ['steps/b.md', '# Step B'],
  ])
  const api: PackageApi = {
    open: vi.fn(async () => ({ root: '/tmp/pkg' })),
    root: vi.fn(async () => ({ root: '/tmp/pkg' })),
    close: vi.fn(async () => ({ ok: true as const })),
    list: vi.fn(async () => ({ root: '/tmp/pkg', paths: [...disk.keys()] })),
    read: vi.fn(async ({ path }) => {
      const text = disk.get(path)
      return text === undefined ? { path, reason: 'not found' } : { path, text }
    }),
    write: vi.fn(async ({ path, text }) => {
      disk.set(path, text)
      return { ok: true as const, path }
    }),
    compile: vi.fn(async () => ({ ok: true as const, lock: LOCK })),
    ...overrides,
  }
  window.ultra = { package: api } as unknown as typeof window.ultra
  return api
}

async function openPackage(): Promise<void> {
  fireEvent.click(screen.getByTestId('package-open'))
  await screen.findByTestId('package-tree')
}

beforeEach(() => {
  delete window.ultra
})

describe('PackageView', () => {
  it('shows the empty state when no package is open', () => {
    render(<PackageView store={new PackageStore()} />)
    expect(screen.getByText('No package open. Open a folder with workflow.json.')).toBeInTheDocument()
    expect(screen.queryByTestId('package-tree')).toBeNull()
  })

  it('opens a package, lists its files, and edits the selected one', async () => {
    install()
    render(<PackageView store={new PackageStore()} />)
    await openPackage()
    expect(screen.getByTestId('package-root')).toHaveTextContent('/tmp/pkg')
    expect(screen.getByTestId('package-file-steps/a.md')).toHaveTextContent('a.md')
    expect(screen.getByTestId('package-file-workflow.json')).toHaveAttribute('aria-current', 'true')

    fireEvent.click(screen.getByTestId('package-file-steps/a.md'))
    await waitFor(() => expect(screen.getByTestId('package-editor')).toHaveValue('# Step A'))
    expect(screen.getByTestId('package-file-steps/a.md')).toHaveAttribute('aria-current', 'true')
  })

  it('writes the edited text when Save is clicked', async () => {
    const api = install()
    render(<PackageView store={new PackageStore()} />)
    await openPackage()
    const editor = screen.getByTestId('package-editor')
    fireEvent.change(editor, { target: { value: '# Edited manifest' } })
    fireEvent.click(screen.getByTestId('package-save'))
    await waitFor(() =>
      expect(api.write).toHaveBeenCalledWith({ path: 'workflow.json', text: '# Edited manifest' }),
    )
    expect(editor).not.toHaveValue('')
  })

  it('shows compiler issues and selects the file behind an issue', async () => {
    install({
      compile: vi.fn(async () => ({
        ok: false as const,
        issues: [{ file: 'steps/a.md', field: 'prompt', message: 'prompt is required' }],
      })),
    })
    render(<PackageView store={new PackageStore()} />)
    await openPackage()
    fireEvent.click(screen.getByTestId('package-compile'))
    const issue = await screen.findByText('prompt is required')
    expect(screen.getByTestId('package-problems')).toHaveTextContent('steps/a.md')

    fireEvent.click(issue)
    await waitFor(() => expect(screen.getByTestId('package-editor')).toHaveValue('# Step A'))
    expect(screen.getByTestId('package-file-steps/a.md')).toHaveAttribute('aria-current', 'true')
  })

  it('shows id@version and irHash after a successful compile', async () => {
    install()
    render(<PackageView store={new PackageStore()} />)
    await openPackage()
    expect(screen.queryByTestId('package-lock')).toBeNull()
    fireEvent.click(screen.getByTestId('package-compile'))
    const lock = await screen.findByTestId('package-lock')
    expect(lock).toHaveTextContent('acme/report@1.2.0')
    expect(lock).toHaveTextContent(LOCK.irHash)
    expect(screen.getByTestId('package-problems')).toHaveTextContent('No problems.')
  })
})
