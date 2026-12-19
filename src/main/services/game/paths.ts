import * as fs from 'fs'
import * as path from 'path'
import { GAME_EXECUTABLES, GAME_INSTALL_SUBDIRS } from '../../config/constants'
import { isGameBuildId } from '@shared/gameVersion'
import type { Env } from '@shared/types/env'
import { moveGameFiles } from '../download/gameFiles'
import { readVersionManifest } from '../download/manifest'

/** A universe's own game folder inside an install path. */
function ownFolder(env: Env, installPath: string): string {
  return path.join(installPath, GAME_INSTALL_SUBDIRS[env])
}

/** Whether a folder holds a testing game: its version is a build id, a release's is not. */
function holdsTestingGame(folder: string): boolean {
  const version = readVersionManifest(folder)?.version
  return version !== undefined && isGameBuildId(version)
}

/**
 * Whether the testing game is still in the folder it shared with Universe until 1.2.0, its own not
 * existing yet (ADR 0053).
 */
function isTestingGameUnmoved(installPath: string): boolean {
  return (
    !fs.existsSync(ownFolder('universe-testing', installPath)) &&
    holdsTestingGame(ownFolder('universe', installPath))
  )
}

/** Whether installing a universe here would replace the other one's game (ADR 0053). */
export function holdsOtherUniverse(env: Env, installPath: string): boolean {
  return env === 'universe' && isTestingGameUnmoved(installPath)
}

/**
 * Renames an existing testing game to its own folder, the player's files with it (ADR 0053). When
 * it fails (a file in use), the game stays usable where it is.
 */
export function moveTestingGame(installPath: string): void {
  if (!isTestingGameUnmoved(installPath)) return
  const from = ownFolder('universe', installPath)
  const to = ownFolder('universe-testing', installPath)
  try {
    fs.renameSync(from, to)
    moveGameFiles(from, to)
  } catch (err) {
    console.warn('[Game] Testing game not moved to its own folder:', err)
  }
}

/** Returns the directory of a universe's game inside the user install path (ADR 0053). */
export function getGameRoot(env: Env, installPath: string): string {
  const unmoved = env === 'universe-testing' && isTestingGameUnmoved(installPath)
  return ownFolder(unmoved ? 'universe' : env, installPath)
}

/** True when the platform executable (or legacy layout) is present on disk. */
export function isGameInstalledAtPath(env: Env, installPath: string): boolean {
  if (!installPath?.trim()) return false
  try {
    const resolved = path.resolve(installPath)
    return !holdsOtherUniverse(env, resolved) && fs.existsSync(getExecutablePath(env, resolved))
  } catch {
    return false
  }
}

/** Resolves the platform game executable (game folder first, then the legacy install root). */
export function getExecutablePath(env: Env, installPath: string): string {
  const exe = GAME_EXECUTABLES[process.platform]
  if (!exe) throw new Error(`Unsupported platform: ${process.platform}`)
  const inPayload = path.join(getGameRoot(env, installPath), exe)
  if (fs.existsSync(inPayload)) return inPayload
  // Only testing builds were ever installed at the root
  const legacy = path.join(installPath, exe)
  if (env === 'universe-testing' && fs.existsSync(legacy)) return legacy
  return inPayload
}
