import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

const dirs = vi.hoisted(() => ({ home: '' }))
vi.mock('electron', () => ({ app: { getPath: () => dirs.home } }))

import {
  ALL_CACHE_DIR_NAMES,
  clearDyingStarGodotCaches,
  getDyingStarGodotUserdataRoot
} from './godotUserdataCache'

/** The player's files, which clearing the cache must leave. */
const KEPT = ['settings.ini', 'character.cfg', path.join('logs', 'godot.log')]

/** Fills a userdata folder with every cache and the player's files. */
function fill(root: string): void {
  for (const dir of ALL_CACHE_DIR_NAMES) {
    fs.mkdirSync(path.join(root, dir, 'sub'), { recursive: true })
    fs.writeFileSync(path.join(root, dir, 'sub', 'f'), 'x')
  }
  for (const file of KEPT) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), 'x')
  }
}

const present = (root: string): string[] =>
  ALL_CACHE_DIR_NAMES.filter((dir) => fs.existsSync(path.join(root, dir)))

beforeEach(() => {
  dirs.home = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-godot-cache-'))
})

afterEach(() => {
  fs.rmSync(dirs.home, { recursive: true, force: true })
})

describe.runIf(process.platform === 'linux')('game caches of a universe', () => {
  const userdata = (name: string): string =>
    path.join(dirs.home, '.local', 'share', 'godot', 'app_userdata', name)

  it('finds each universe in its own userdata folder', () => {
    expect(getDyingStarGodotUserdataRoot('universe')).toBe(userdata('DyingStar-prod'))
    expect(getDyingStarGodotUserdataRoot('universe-testing')).toBe(userdata('DyingStar-preprod'))
  })

  it('clears every cache of that universe only, and keeps the player files', () => {
    const prod = userdata('DyingStar-prod')
    const preprod = userdata('DyingStar-preprod')
    const legacy = userdata('DyingStar')
    ;[prod, preprod, legacy].forEach(fill)

    const result = clearDyingStarGodotCaches('universe')

    expect(result.root).toBe(prod)
    expect(result.errors).toEqual([])
    expect(result.removed).toHaveLength(ALL_CACHE_DIR_NAMES.length)
    expect(present(prod)).toEqual([])
    for (const file of KEPT) expect(fs.existsSync(path.join(prod, file))).toBe(true)
    expect(present(preprod)).toEqual([...ALL_CACHE_DIR_NAMES])
    expect(present(legacy)).toEqual([...ALL_CACHE_DIR_NAMES])
  })

  it('clears only the shaders and chunks after an update', () => {
    const preprod = userdata('DyingStar-preprod')
    fill(preprod)

    clearDyingStarGodotCaches('universe-testing', 'build')

    expect(present(preprod)).toEqual(['chunk_cache_nova', 'tile_cache', 'vulkan'])
  })

  it('skips the caches that are not there', () => {
    const result = clearDyingStarGodotCaches('universe')

    expect(result.removed).toEqual([])
    expect(result.errors).toEqual([])
    expect(result.skipped).toHaveLength(ALL_CACHE_DIR_NAMES.length)
  })
})
