import { dialog, ipcMain, type BrowserWindow } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import {
  cancelInstall,
  downloadAndInstall,
  findPendingDownload,
  moveTestingGameWhenIdle,
  pauseInstall
} from '../download'
import { resolveInstalledVersion } from '../download/manifest'
import { clearDyingStarGodotCaches, type CacheScope } from '../godotUserdataCache'
import type { Env } from '@shared/types/env'
import type { LaunchOptions } from '@shared/types/game'
import { getGameRoot, isGameInstalledAtPath } from './paths'
import { launchGame } from './launch'
import { isGameRunning, setLauncherWindow } from './processWatch'
import { getInstallDialogStrings } from '../../l10n/dialogs'

/** Registers IPC handlers for install paths, cache, and game launch. */
export function registerFilesHandlers(win: BrowserWindow): void {
  setLauncherWindow(win)

  ipcMain.removeHandler('files:select-directory')
  ipcMain.handle('files:select-directory', async () => {
    const dialogStrings = getInstallDialogStrings()
    const result = await dialog.showOpenDialog(win, {
      title: dialogStrings.selectDirectoryTitle,
      buttonLabel: dialogStrings.selectDirectoryButton,
      properties: ['openDirectory', 'createDirectory']
    })
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  })

  ipcMain.removeHandler('files:install')
  ipcMain.handle('files:install', async (_event, env: Env, installPath: string) => {
    if (!installPath || typeof installPath !== 'string') {
      throw new Error('Invalid installation path.')
    }
    return downloadAndInstall(env, installPath, win)
  })

  ipcMain.removeHandler('files:pause-install')
  ipcMain.handle('files:pause-install', (_event, env: Env) => pauseInstall(env))

  ipcMain.removeHandler('files:cancel-install')
  ipcMain.handle('files:cancel-install', (_event, env: Env, installPath: string) => {
    if (!installPath || typeof installPath !== 'string') return false
    return cancelInstall(env, installPath)
  })

  ipcMain.removeHandler('files:pending-download')
  ipcMain.handle('files:pending-download', (_event, env: Env, installPath: string) => {
    if (!installPath || typeof installPath !== 'string') return null
    return findPendingDownload(env, path.resolve(installPath))
  })

  ipcMain.removeHandler('game:launch')
  ipcMain.removeHandler('game:is-running')
  ipcMain.removeHandler('files:clear-godot-cache')
  ipcMain.handle('files:clear-godot-cache', async (_event, env: Env, scope?: CacheScope) =>
    clearDyingStarGodotCaches(env, scope === 'build' ? 'build' : 'all')
  )

  ipcMain.removeHandler('files:resolve-installed-version')

  ipcMain.handle(
    'files:resolve-installed-version',
    async (
      _event,
      env: Env,
      installPath: string
    ): Promise<{ version: string; releaseDate: string } | null> => {
      if (!installPath || typeof installPath !== 'string') return null
      const resolvedPath = path.resolve(installPath)
      moveTestingGameWhenIdle(resolvedPath)
      if (!isGameInstalledAtPath(env, resolvedPath)) return null
      const gameRoot = getGameRoot(env, resolvedPath)
      if (!fs.existsSync(gameRoot)) return null
      return resolveInstalledVersion(env, gameRoot)
    }
  )

  ipcMain.handle(
    'game:launch',
    async (_event, env: Env, installPath: string, options?: Partial<LaunchOptions>) => {
      // Only an explicit `vr: true` starts in VR; anything else is a flat launch (ADR 0052)
      await launchGame(installPath, env, { vr: options?.vr === true })
      // Out of the game's way; hidden, it stops polling too (ADR 0045)
      win.minimize()
    }
  )

  ipcMain.handle('game:is-running', () => isGameRunning())
}
