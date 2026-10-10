import { action, observable } from 'mobx'

/**
 * Fetched harness model catalogs, cached per agent (operator request: the
 * inspector's model field is a CHOICE list, never free text). One fetch per
 * agent per session — the catalogs come from the run-host and are stable
 * enough; a refresh button would be scope creep for today.
 */

export interface ModelCatalogState {
  status: 'loading' | 'ready' | 'unavailable'
  options: Array<{ id: string; displayName?: string; isDefault?: boolean }>
  unavailable?: string
}

class ModelsStore {
  readonly catalogs = observable.map<string, ModelCatalogState>({}, { deep: false })
  private fetching = new Set<string>()

  /** Tests: drop all cached catalogs. */
  resetForTest(): void {
    this.catalogs.clear()
    this.fetching.clear()
  }

  catalogFor(agent: string): ModelCatalogState {
    return (
      this.catalogs.get(agent) ?? { status: 'loading', options: [] }
    )
  }

  /** Idempotent per agent; safe to call on every inspector render. */
  ensure(agent: string): void {
    if (this.catalogs.has(agent) || this.fetching.has(agent) || typeof window === 'undefined' || !window.ultra?.config?.models) return
    this.fetching.add(agent)
    this.catalogs.set(agent, { status: 'loading', options: [] })
    void window.ultra.config
      .models!(agent)
      .then(
        action((result: { models: Array<{ id: string; displayName?: string; isDefault?: boolean }>; unavailable?: string }) => {
          this.fetching.delete(agent)
          if (result.unavailable !== undefined && result.models.length === 0) {
            this.catalogs.set(agent, { status: 'unavailable', options: [], unavailable: result.unavailable })
            return
          }
          this.catalogs.set(agent, { status: 'ready', options: result.models })
        }),
      )
      .catch(
        action(() => {
          this.fetching.delete(agent)
          this.catalogs.set(agent, { status: 'unavailable', options: [], unavailable: 'model catalog fetch failed' })
        }),
      )
  }

  /** The chosen id must still exist in the catalog; unknown ids (authored
   *  before a catalog existed, or typed by an older build) render as-is.
   *  Plain method — MobX computed is getter-only. */
  optionsWith(agent: string, selected: string | undefined): Array<{ id: string; displayName?: string; isDefault?: boolean }> {
    const catalog = this.catalogs.get(agent)
    const options = catalog?.options ?? []
    if (selected !== undefined && selected !== '' && !options.some((o) => o.id === selected)) {
      return [...options, { id: selected }]
    }
    return options
  }
}

export const modelsStore = new ModelsStore()
