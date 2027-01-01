import { app } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import type { Env } from '@shared/types/env'

/**
 * The game's caches, under its userdata folder: shaders, the terrain chunk meshes (Nova's too), the
 * downloaded terrain tiles and the Vulkan pipelines. The game rebuilds or downloads all of them
 * again; nothing of the player's (settings, character, logs) is in them.
 */
export const ALL_CACHE_DIR_NAMES = [
  'shader_cache',
  'chunk_cache',
  'chunk_cache_nova',
  'tile_cache',
  'vulkan'
] as const

/**
 * What an update clears: the caches made from the game's own files. The tiles are versioned by the
 * game and the Vulkan pipelines by the driver, so an update keeps them.
 */
export const BUILD_CACHE_DIR_NAMES = ['shader_cache', 'chunk_cache'] as const

/** Which caches to clear: every one (the player's button) or the build's (after an update). */
export type CacheScope = 'all' | 'build'

/** Userdata folder of each universe's game, under `godot/app_userdata` (the game's project.godot). */
const USERDATA_DIR_NAMES: Record<Env, string> = {
  universe: 'DyingStar-prod',
  'universe-testing': 'DyingStar-preprod'
}

/**
 * Godot userdata root of a universe's game (the game's `custom_user_dir_name`, set per channel by
 * its build):
 * - Linux:   ~/.local/share/godot/app_userdata/DyingStar-<channel>
 * - Windows: %AppData%/Godot/app_userdata/DyingStar-<channel>
 * - macOS:   ~/Library/Application Support/Godot/app_userdata/DyingStar-<channel>
 */
export function getDyingStarGodotUserdataRoot(env: Env): string {
  const dirName = USERDATA_DIR_NAMES[env]
  if (process.platform === 'linux') {
    return path.join(app.getPath('home'), '.local', 'share', 'godot', 'app_userdata', dirName)
  }
  if (process.platform === 'win32' || process.platform === 'darwin') {
    return path.join(app.getPath('appData'), 'Godot', 'app_userdata', dirName)
  }
  throw new Error(`Unsupported platform for Godot cache: ${process.platform}`)
}

export type ClearGodotCacheResult = {
  root: string
  /** Directories that were removed */
  removed: string[]
  /** Cache directories that were already absent */
  skipped: string[]
  /** Per-path errors */
  errors: { path: string; message: string }[]
}

/** Returns true when the path exists and is a directory. */
function isExistingDirectory(p: string): boolean {
  try {
    if (!fs.existsSync(p)) return false
    return fs.statSync(p).isDirectory()
  } catch {
    return false
  }
}

/**
 * Removes a universe's game caches ({@link ALL_CACHE_DIR_NAMES}, or {@link BUILD_CACHE_DIR_NAMES}
 * for `build`) from its userdata folder, nothing else. Missing paths are skipped without throwing.
 */
export function clearDyingStarGodotCaches(
  env: Env,
  scope: CacheScope = 'all'
): ClearGodotCacheResult {
  const root = getDyingStarGodotUserdataRoot(env)
  const removed: string[] = []
  const skipped: string[] = []
  const errors: { path: string; message: string }[] = []
  const dirNames = scope === 'build' ? BUILD_CACHE_DIR_NAMES : ALL_CACHE_DIR_NAMES

  for (const dirName of dirNames) {
    const target = path.join(root, dirName)
    if (!isExistingDirectory(target)) {
      skipped.push(target)
      continue
    }
    try {
      fs.rmSync(target, { recursive: true, force: true })
      removed.push(target)
    } catch (err) {
      errors.push({
        path: target,
        message: err instanceof Error ? err.message : String(err)
      })
    }
  }

  return { root, removed, skipped, errors }
}
