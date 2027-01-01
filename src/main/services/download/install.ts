import * as fs from 'fs'
import type { BrowserWindow } from 'electron'
import type { Env } from '@shared/types/env'
import type { InstallOutcome } from '@shared/types/install'
import { downloadZip } from './zipFetch'
import { extractZip } from './extract'
import { resolveInstalledVersion } from './manifest'
import { sendProgress } from './progress'
import { deletePartialDownload, readDownloadState, spaceNeeded } from './partial'
import {
  gameFilesSize,
  listArchiveFiles,
  readGameFiles,
  removeGameFiles,
  writeGameFiles
} from './gameFiles'
import { DiskFullError, freeBytes, isNoSpace } from './disk'
import { applyUpdate, preparePartialUpdate, type ReadyUpdate } from './update'
import { getGameRoot, holdsOtherUniverse, moveTestingGame } from '../game/paths'
import { isGameRunning } from '../game/processWatch'

/** Why a download was stopped by the player (ADR 0036). */
type StopReason = 'paused' | 'cancelled'

/** Installs running, per environment: their download can be stopped until extraction starts. */
const running = new Map<Env, { controller: AbortController; extracting: boolean }>()

/** Whether a game install is running in any environment (the launcher update waits, ADR 0050). */
export function isAnyInstallRunning(): boolean {
  return running.size > 0
}

/** Pauses the environment's download, keeping what was received; false once extracting. */
export function pauseInstall(env: Env): boolean {
  const install = running.get(env)
  if (!install || install.extracting) return false
  install.controller.abort('paused' satisfies StopReason)
  return true
}

/**
 * Cancels the environment's download, or removes a paused one from the install folder; false once
 * extracting (the game folder is being replaced).
 */
export function cancelInstall(env: Env, installPath: string): boolean {
  const install = running.get(env)
  if (install) {
    if (install.extracting) return false
    install.controller.abort('cancelled' satisfies StopReason)
    return true
  }
  deletePartialDownload(env, installPath)
  return true
}

/**
 * Gives an existing testing game its own folder (ADR 0053), unless a game runs or is being
 * extracted: it is tried again later.
 */
export function moveTestingGameWhenIdle(installPath: string): void {
  if (isGameRunning() || [...running.values()].some((install) => install.extracting)) return
  moveTestingGame(installPath)
}

type DiskFull = Extract<InstallOutcome, { status: 'diskFull' }>

/** The lack of space a download failure means, or null when it is another failure (ADR 0047). */
async function downloadDiskFull(
  err: unknown,
  env: Env,
  installPath: string
): Promise<DiskFull | null> {
  if (err instanceof DiskFullError) {
    return { status: 'diskFull', needed: err.needed, available: err.available }
  }
  if (!isNoSpace(err)) return null
  const state = readDownloadState(env, installPath)
  const needed = state ? spaceNeeded(env, installPath, state) : 0
  return { status: 'diskFull', needed, available: await freeBytes(installPath) }
}

/** The version now installed, told to the player. */
async function finishInstall(
  env: Env,
  gameRoot: string,
  win: BrowserWindow
): Promise<InstallOutcome> {
  const manifest = await resolveInstalledVersion(env, gameRoot)
  if (!manifest) {
    throw new Error('Installation finished but version.json was not found in the game folder.')
  }
  sendProgress(win, env, 100, { key: 'completeInstall', version: manifest.version })
  return { status: 'installed', ...manifest }
}

/**
 * Updates the installed game from what changed, or downloads the game archive (resuming a partial
 * one), extracts it, and returns the installed version
 * info, or how the player stopped it. The installed game is only replaced once the ZIP is complete
 * and its files fit on the disk; a lack of space keeps the ZIP, to resume (ADR 0047).
 */
export async function downloadAndInstall(
  env: Env,
  installPath: string,
  win: BrowserWindow
): Promise<InstallOutcome> {
  if (running.has(env)) throw new Error(`An install is already running for ${env}.`)
  if (!fs.existsSync(installPath)) {
    fs.mkdirSync(installPath, { recursive: true })
  }

  moveTestingGameWhenIdle(installPath)
  // Its files would be replaced by this universe's
  if (holdsOtherUniverse(env, installPath)) return { status: 'folderInUse' }

  const install = { controller: new AbortController(), extracting: false }
  running.set(env, install)
  try {
    const { signal: stopSignal } = install.controller
    const gameRoot = getGameRoot(env, installPath)
    let update: ReadyUpdate | null
    let zipFilePath = ''
    try {
      // Only what changed when that is possible (ADR 0056), else the whole archive
      update = await preparePartialUpdate(env, installPath, gameRoot, win, stopSignal)
      if (!update) zipFilePath = await downloadZip(env, installPath, win, stopSignal)
    } catch (err) {
      const { signal } = install.controller
      if (!signal.aborted) {
        // Kept on disk: the download can be resumed
        const diskFull = await downloadDiskFull(err, env, installPath)
        if (diskFull) return diskFull
        throw err
      }
      if ((signal.reason as StopReason) === 'cancelled') {
        deletePartialDownload(env, installPath)
        return { status: 'cancelled' }
      }
      return { status: 'paused' }
    }

    install.extracting = true
    if (update) {
      try {
        sendProgress(win, env, 99, { key: 'cleaning' })
        applyUpdate(gameRoot, update)
      } finally {
        deletePartialDownload(env, installPath)
      }
      return await finishInstall(env, gameRoot, win)
    }

    let archive: Awaited<ReturnType<typeof listArchiveFiles>> | null = null
    let installedFiles: string[] = []
    try {
      sendProgress(win, env, 68, { key: 'preparing' })
      archive = await listArchiveFiles(zipFilePath)
      const archiveFiles = archive.files
      installedFiles = readGameFiles(gameRoot) ?? []
      // The new files must fit once the previous ones are removed, checked before removing any:
      // the installed game stays playable (ADR 0047)
      const needed = archive.size - gameFilesSize(gameRoot, installedFiles)
      const available = await freeBytes(installPath)
      if (available < needed) return { status: 'diskFull', needed, available }

      // Only the files a previous archive installed go: the player's own stay (ADR 0038)
      writeGameFiles(gameRoot, [...installedFiles, ...archiveFiles])
      removeGameFiles(gameRoot, installedFiles)
      fs.mkdirSync(gameRoot, { recursive: true })

      await extractZip(zipFilePath, gameRoot, win, env)
      writeGameFiles(gameRoot, archiveFiles)
      sendProgress(win, env, 99, { key: 'cleaning' })
      deletePartialDownload(env, installPath)
      return await finishInstall(env, gameRoot, win)
    } catch (err) {
      if (archive && isNoSpace(err)) {
        // The ZIP stays: Resume removes what was extracted and extracts again
        const toRemove = gameFilesSize(gameRoot, [...installedFiles, ...archive.files])
        return {
          status: 'diskFull',
          needed: Math.max(0, archive.size - toRemove),
          available: await freeBytes(installPath)
        }
      }
      deletePartialDownload(env, installPath)
      throw err
    }
  } finally {
    running.delete(env)
  }
}
