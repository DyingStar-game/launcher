import type { BrowserWindow } from 'electron'
import type { Env } from '@shared/types/env'
import type { InstallProgressLabel } from '@shared/types/installProgress'

/** Sends an environment's install progress to the renderer (0–100 and structured label key). */
export function sendProgress(
  win: BrowserWindow,
  env: Env,
  progress: number,
  label: InstallProgressLabel
): void {
  if (win.isDestroyed()) return
  win.webContents.send('files:progress', env, Math.min(100, Math.round(progress)), label)
}
