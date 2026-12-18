import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const KEY = 'dyingstar-env'

/** The universe and page a launcher started now opens on. */
async function open(): Promise<{ env: string; view: string }> {
  vi.resetModules()
  const { useEnvStore } = await import('./env')
  const { useNavigationStore } = await import('./navigation')
  return {
    env: useEnvStore.getState().activeEnv,
    view: useNavigationStore.getState().currentView
  }
}

beforeEach(() => localStorage.removeItem(KEY))
afterEach(() => localStorage.removeItem(KEY))

describe('env store (ADR 0053)', () => {
  it('opens on Universe the first time', async () => {
    expect(await open()).toEqual({ env: 'universe', view: 'universe' })
  })

  it('opens on the universe used last', async () => {
    await open()
    const { useEnvStore } = await import('./env')
    useEnvStore.getState().setEnv('universe-testing')
    expect(await open()).toEqual({ env: 'universe-testing', view: 'universe-testing' })
    const reopened = await import('./env')
    reopened.useEnvStore.getState().setEnv('universe')
    expect(await open()).toEqual({ env: 'universe', view: 'universe' })
  })

  it('opens on Universe when what was kept is not a universe', async () => {
    localStorage.setItem(KEY, JSON.stringify({ state: { activeEnv: 'moon' }, version: 0 }))
    expect(await open()).toEqual({ env: 'universe', view: 'universe' })
  })
})
