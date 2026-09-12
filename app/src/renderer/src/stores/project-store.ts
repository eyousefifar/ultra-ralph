import { makeAutoObservable } from 'mobx'

function basename(p: string): string {
  const normalized = p.replace(/[/\\]+$/, '')
  const slash = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'))
  const name = slash === -1 ? normalized : normalized.slice(slash + 1)
  return name || p
}

class ProjectStore {
  /** Absolute directory chosen via the native picker; null until selected. */
  path: string | null = null

  constructor() {
    makeAutoObservable(this)
  }

  get label(): string {
    return this.path ? basename(this.path) : 'Select project'
  }

  setPath(next: string | null): void {
    const trimmed = next?.trim() ?? ''
    this.path = trimmed === '' ? null : trimmed
  }

  async select(): Promise<void> {
    const picked: unknown = await window.ultra?.project?.select()
    if (typeof picked !== 'string' || picked.trim() === '') return
    this.setPath(picked)
  }
}

export const projectStore = new ProjectStore()
