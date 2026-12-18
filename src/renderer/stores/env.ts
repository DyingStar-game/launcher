import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { Env } from '@shared/types/env'

export type { Env } from '@shared/types/env'

interface EnvState {
  activeEnv: Env
  /** Switches the active universe (prod vs testing) for all env-scoped stores. */
  setEnv: (env: Env) => void
}

const ENVS: readonly unknown[] = ['universe', 'universe-testing'] satisfies Env[]

/** Whether a stored value is one of the universes. */
function isEnv(value: unknown): value is Env {
  return ENVS.includes(value)
}

/**
 * Tracks which game environment (universe / universe-testing) the UI operates on. The launcher
 * opens on Universe the first time, then on the one used last (ADR 0053).
 */
export const useEnvStore = create<EnvState>()(
  persist(
    (set) => ({
      activeEnv: 'universe',
      setEnv: (env) => set({ activeEnv: env })
    }),
    {
      name: 'dyingstar-env',
      partialize: ({ activeEnv }) => ({ activeEnv }),
      merge: (persisted, current) => {
        const stored = (persisted as Partial<EnvState> | undefined)?.activeEnv
        return isEnv(stored) ? { ...current, activeEnv: stored } : current
      }
    }
  )
)
