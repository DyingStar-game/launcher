import * as fs from 'fs'
import * as path from 'path'
import { app } from 'electron'
import StreamZip from 'node-stream-zip'
import { GAME_FILES_LIST_NAME } from '../../config/constants'

/** The files the launcher installed, per game folder (absolute path). */
type GameFileLists = Record<string, string[]>

function listsPath(): string {
  return path.join(app.getPath('userData'), GAME_FILES_LIST_NAME)
}

function readLists(): GameFileLists {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(listsPath(), 'utf8'))
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as GameFileLists) : {}
  } catch {
    return {}
  }
}

/** What an archive holds: its files' paths, relative to its root, and their size once extracted. */
export type ArchiveContents = { files: string[]; size: number }

/** The files an archive holds (folders left out), and their uncompressed size (ADR 0047). */
export async function listArchiveFiles(zipFilePath: string): Promise<ArchiveContents> {
  const zip = new StreamZip.async({ file: zipFilePath })
  try {
    const entries = Object.values(await zip.entries()).filter((entry) => entry.isFile)
    return {
      files: entries.map((entry) => entry.name),
      size: entries.reduce((size, entry) => size + entry.size, 0)
    }
  } finally {
    await zip.close()
  }
}

/** The files the launcher installed in a game folder, null when it never recorded them. */
export function readGameFiles(gameRoot: string): string[] | null {
  const files = readLists()[path.resolve(gameRoot)]
  if (!Array.isArray(files)) return null
  return files.filter((file): file is string => typeof file === 'string')
}

/** Records the files the launcher installed in a game folder (ADR 0038). */
export function writeGameFiles(gameRoot: string, files: string[]): void {
  const lists = readLists()
  lists[path.resolve(gameRoot)] = [...new Set(files)].sort()
  fs.mkdirSync(path.dirname(listsPath()), { recursive: true })
  fs.writeFileSync(listsPath(), JSON.stringify(lists))
}

/** Follows a game folder renamed from `from` to `to`: its list of files goes with it (ADR 0053). */
export function moveGameFiles(from: string, to: string): void {
  const files = readGameFiles(from)
  if (!files) return
  writeGameFiles(to, files)
  const lists = readLists()
  delete lists[path.resolve(from)]
  fs.writeFileSync(listsPath(), JSON.stringify(lists))
}

/** Absolute path of a listed file, null when it would resolve outside the game folder. */
export function insideGameRoot(gameRoot: string, file: string): string | null {
  const target = path.resolve(gameRoot, file)
  const relative = path.relative(gameRoot, target)
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null
  return target
}

/** Size on disk of the listed files of the game folder, those missing counted as 0 (ADR 0047). */
export function gameFilesSize(gameRoot: string, files: string[]): number {
  const root = path.resolve(gameRoot)
  let size = 0
  for (const file of new Set(files)) {
    const target = insideGameRoot(root, file)
    if (!target) continue
    try {
      const stats = fs.lstatSync(target)
      if (stats.isFile()) size += stats.size
    } catch {
      // Not there
    }
  }
  return size
}

/**
 * Removes the listed files from the game folder, then the folders they leave empty, deepest
 * first; anything else (screenshots, videos…) stays.
 */
export function removeGameFiles(gameRoot: string, files: string[]): void {
  const root = path.resolve(gameRoot)
  const folders = new Set<string>()
  for (const file of files) {
    const target = insideGameRoot(root, file)
    if (!target) continue
    try {
      if (!fs.lstatSync(target).isDirectory()) fs.rmSync(target, { force: true })
    } catch {
      // Already gone
    }
    for (let dir = path.dirname(target); dir !== root; dir = path.dirname(dir)) folders.add(dir)
  }
  const deepestFirst = [...folders].sort((a, b) => b.length - a.length)
  for (const dir of deepestFirst) {
    try {
      fs.rmdirSync(dir)
    } catch {
      // Not empty (it holds the player's files) or already gone
    }
  }
}
