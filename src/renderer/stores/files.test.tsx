import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Env } from '@shared/types/env'
import type { InstallOutcome } from '@shared/types/install'
import type { InstallProgressLabel } from '@shared/types/installProgress'
import { useEnvStore } from './env'
import { useFilesStore } from './files'

const saved = useFilesStore.getState()
let progress: (env: Env, progress: number, label: InstallProgressLabel) => void

beforeEach(() => {
  useFilesStore.setState((s) => ({
    syncInstalledVersions: () => Promise.resolve(),
    data: {
      universe: { ...s.data.universe, installPath: '/games' },
      'universe-testing': { ...s.data['universe-testing'], installPath: '/games' }
    }
  }))
  // One listener at a time, as the preload does
  vi.mocked(window.api.onInstallProgress).mockImplementation((callback) => {
    progress = callback
  })
})

afterEach(() => useFilesStore.setState(saved, true))

describe('files store', () => {
  it('keeps the progress of two installs running at once apart (ADR 0053)', async () => {
    const finish: Partial<Record<Env, (outcome: InstallOutcome) => void>> = {}
    vi.mocked(window.api.installGame).mockImplementation(
      (env) => new Promise((resolve) => (finish[env] = resolve))
    )
    useEnvStore.setState({ activeEnv: 'universe' })
    const first = useFilesStore.getState().install()
    useEnvStore.setState({ activeEnv: 'universe-testing' })
    const second = useFilesStore.getState().install()

    progress('universe', 40, { key: 'downloading', downloaded: 4, total: 10 })
    progress('universe-testing', 5, { key: 'connecting' })
    const { data } = useFilesStore.getState()
    expect(data.universe).toMatchObject({ progress: 40, installing: true })
    expect(data['universe-testing']).toMatchObject({ progress: 5, installing: true })

    finish.universe?.({ status: 'installed', version: '1.0.0', releaseDate: '2026-12-18' })
    finish['universe-testing']?.({ status: 'folderInUse' })
    expect(await first).toBe('installed')
    expect(await second).toBe('folderInUse')
    expect(useFilesStore.getState().data['universe-testing'].installing).toBe(false)
  })
})
