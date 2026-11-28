import { describe, expect, it, vi } from 'vitest'
import { gameArgs } from './launch'

// launch.ts reaches Electron and the auth service; only its pure arguments are tested here
vi.mock('electron-log', () => ({ default: { warn: vi.fn(), transports: { file: {} } } }))
vi.mock('../auth', () => ({ loadFreshGameToken: vi.fn() }))
vi.mock('./processWatch', () => ({ isGameRunning: vi.fn(), watchGameProcess: vi.fn() }))

describe('gameArgs', () => {
  it('passes only the token for a flat launch', () => {
    expect(gameArgs('jwt', { vr: false })).toEqual(['--token=jwt'])
  })

  it('adds --xr-mode on for a VR launch (ADR 0052)', () => {
    expect(gameArgs('jwt', { vr: true })).toEqual(['--token=jwt', '--xr-mode', 'on'])
  })
})
