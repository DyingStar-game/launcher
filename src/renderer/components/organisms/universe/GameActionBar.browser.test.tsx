import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { act, render, screen } from '../../../test/render'
import { useAccountStore } from '@stores/account'
import { useAvailabilityStore } from '@stores/availability'
import { useEnvStore } from '@stores/env'
import { useFilesStore } from '@stores/files'
import GameActionBar from './GameActionBar'

// The status queries have their own tests: an online server, an available sign-in
vi.mock('@hooks/status/useServerStatus', () => ({
  useServerStatus: () => ({
    status: 'online',
    components: {
      game: 'online',
      auth: 'online',
      services: 'degraded',
      voice: 'online',
      chat: 'online'
    },
    players: 1234
  })
}))
vi.mock('@hooks/status/useAuthAvailability', () => ({ useAuthAvailability: () => true }))

const savedFiles = useFilesStore.getState()
const savedAccount = useAccountStore.getState()
const box = (el: Element): DOMRect => el.getBoundingClientRect()

beforeEach(async () => {
  await page.viewport(1024, 768)
  act(() => {
    useEnvStore.setState({ activeEnv: 'universe-testing' })
    useAvailabilityStore.setState({ available: { universe: false, 'universe-testing': true } })
    useFilesStore.setState((s) => ({
      syncInstalledVersions: vi.fn(() => Promise.resolve()),
      data: {
        ...s.data,
        'universe-testing': {
          ...s.data['universe-testing'],
          installed: false,
          installPath: '/home/someone/a/very/long/path/to/the/games/folder/of/the/player/dyingstar'
        }
      }
    }))
  })
})

afterEach(async () => {
  act(() => {
    useFilesStore.setState(savedFiles, true)
    useAccountStore.setState(savedAccount, true)
  })
  await page.viewport(1400, 900)
})

describe('GameActionBar (rendering)', () => {
  it('fits the minimum window, the main action and the files button at full size', () => {
    render(<GameActionBar />)
    const install = box(screen.getByRole('button', { name: 'Install' }))
    const files = box(screen.getByRole('button', { name: 'Game files' }))
    expect(install.width).toBe(280)
    expect(install.height).toBe(64)
    expect(files.width).toBe(56)
    expect(install.right).toBe(1024 - 28)
    // A long folder is cut, it does not push the buttons out
    expect(files.right).toBeLessThan(install.left)
  })

  it('fits the summary and the five components in the bar, the game state keeping room', () => {
    act(() =>
      useFilesStore.setState((s) => ({
        data: {
          ...s.data,
          'universe-testing': {
            ...s.data['universe-testing'],
            installing: true,
            progress: 30,
            progressEvent: { key: 'downloading', downloaded: 6.1e9, total: 14.2e9 },
            bytesPerSecond: 12e6
          }
        }
      }))
    )
    render(<GameActionBar />)
    const progress = screen.getByRole('progressbar')
    const bar = box(progress.closest('.h-26')!)
    const summary = box(screen.getByRole('link', { name: 'Available' }))
    const items = screen.getAllByRole('listitem').map(box)
    expect(items).toHaveLength(5)
    expect(summary.top).toBeGreaterThanOrEqual(bar.top)
    for (const item of items) {
      expect(item.bottom).toBeLessThanOrEqual(bar.bottom)
      expect(item.right).toBeLessThan(box(progress).left)
    }
    // Two columns: three components, then two, level with each other
    expect(items[3].left).toBeGreaterThanOrEqual(items[0].right)
    expect(items[3].top).toBe(items[0].top)
    expect(items[0].left).toBe(summary.left)
    expect(box(progress).width).toBeGreaterThan(150)
  })

  it('opens the files panel above its button, inside the window', async () => {
    render(<GameActionBar />)
    const files = box(screen.getByRole('button', { name: 'Game files' }))
    const panel = screen.getByRole('dialog', { name: 'Game files' })
    await expect.poll(() => box(panel).bottom).toBeLessThanOrEqual(files.top)
    expect(box(panel).right).toBeLessThanOrEqual(1024)
    expect(box(panel).width).toBe(420)
  })

  it('puts Cancel above the end of the progress, on the speed line, Pause in the main action', () => {
    act(() =>
      useFilesStore.setState((s) => ({
        data: {
          ...s.data,
          'universe-testing': {
            ...s.data['universe-testing'],
            installing: true,
            progress: 30,
            progressEvent: { key: 'downloading', downloaded: 300, total: 1000 },
            bytesPerSecond: 100
          }
        }
      }))
    )
    render(<GameActionBar />)
    const progress = box(screen.getByRole('progressbar'))
    const cancel = box(screen.getByRole('button', { name: 'Cancel the download' }))
    const speed = box(screen.getByText(/B\/s/))
    expect(cancel.right).toBe(progress.right)
    expect(cancel.bottom).toBeLessThanOrEqual(progress.top)
    // Level with the bottom of the speed line: the same spacing to the progress as the text
    expect(cancel.bottom).toBe(speed.bottom)
    expect(cancel.height).toBe(36)
    // Laid over the line: the progress stays as close to the text as without it
    expect(progress.top - speed.bottom).toBeLessThan(12)
    // Everything still fits the bar
    const bar = box(screen.getByRole('progressbar').closest('.h-26')!)
    expect(cancel.top).toBeGreaterThanOrEqual(bar.top)
    expect(progress.bottom).toBeLessThanOrEqual(bar.bottom)
    expect(box(screen.getByRole('button', { name: 'Pause' })).width).toBe(280)
  })

  it('splits Play and Play in VR in the same 280 px, joined, both labels whole (ADR 0052)', () => {
    act(() => {
      useAccountStore.setState((s) => ({
        data: { ...s.data, 'universe-testing': { status: 'connected', sessionExpired: false } }
      }))
      useFilesStore.setState((s) => ({
        data: {
          ...s.data,
          'universe-testing': { ...s.data['universe-testing'], installed: true, installPath: '/g' }
        }
      }))
    })
    render(<GameActionBar />)
    const playButton = screen.getByRole('button', { name: 'Play' })
    const vrButton = screen.getByRole('button', { name: 'Play in VR' })
    const group = box(screen.getByRole('group'))
    const play = box(playButton)
    const vr = box(vrButton)
    const files = box(screen.getByRole('button', { name: 'Game files' }))
    expect(group.width).toBe(280)
    expect(group.right).toBe(1024 - 28)
    expect(play.height).toBe(64)
    expect(vr.height).toBe(64)
    expect(play.left).toBe(group.left)
    expect(vr.right).toBe(group.right)
    // Only the separator between the halves, the outer corners rounded, the inner ones square
    expect(vr.left - play.right).toBeLessThanOrEqual(1)
    expect(getComputedStyle(playButton).borderTopLeftRadius).not.toBe('0px')
    expect(getComputedStyle(playButton).borderTopRightRadius).toBe('0px')
    expect(getComputedStyle(vrButton).borderTopLeftRadius).toBe('0px')
    expect(getComputedStyle(vrButton).borderTopRightRadius).not.toBe('0px')
    // Play takes the room, its label not cut
    expect(play.width).toBeGreaterThan(vr.width)
    expect(playButton.scrollWidth).toBeLessThanOrEqual(playButton.clientWidth)
    expect(vrButton.scrollWidth).toBeLessThanOrEqual(vrButton.clientWidth)
    expect(files.right).toBeLessThan(group.left)
  })
})
