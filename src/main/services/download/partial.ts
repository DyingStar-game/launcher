import * as fs from 'fs'
import * as path from 'path'
import { DOWNLOAD_PROGRESS, GAME_DOWNLOAD_PREFIX, LEGACY_DOWNLOAD } from '../../config/constants'
import type { Env } from '@shared/types/env'
import type { PendingDownload } from '@shared/types/install'
import type { ArchivePart, ArchiveSource } from './archiveSource'

/** What identifies the file a server sent, to ask for the rest of it. */
export type DownloadValidator = { etag: string | null; lastModified: string | null }

/** Where a download stands, written beside its files to resume it (ADR 0036, 0054). */
export type DownloadState = {
  /** The archive being downloaded; a size it did not give is filled in once known. */
  source: ArchiveSource
  /** Parts fully downloaded and checked, in order. */
  verified: number
  /** Parts put together into the archive so far, in order. */
  joined: number
  /** The whole archive is there and checked. */
  ready: boolean
  /** The part being downloaded, as the server last sent it. */
  validator: DownloadValidator | null
}

/** Start of an environment's temporary file names: two universes can share an install folder. */
function filePrefix(env: Env): string {
  return `${GAME_DOWNLOAD_PREFIX}.${env}.`
}

/** Path of one of the environment's temporary files. */
export function tempPath(env: Env, installPath: string, suffix: string): string {
  return path.join(installPath, `${filePrefix(env)}${suffix}`)
}

/** Path of the whole ZIP, once its parts are put together. */
export function archivePath(env: Env, installPath: string): string {
  return tempPath(env, installPath, 'zip')
}

/** Path of a part being downloaded, from 0. */
export function partPath(env: Env, installPath: string, index: number): string {
  return tempPath(env, installPath, `part${String(index).padStart(3, '0')}`)
}

/** Size of a file in bytes, 0 when it does not exist. */
export function fileSize(filePath: string): number {
  try {
    return fs.statSync(filePath).size
  } catch {
    return 0
  }
}

/** Size of the parts `from` (included) to `to` (excluded). */
export function partsSize(parts: ArchivePart[], from: number, to: number): number {
  return parts.slice(from, to).reduce((size, part) => size + part.size, 0)
}

/** Reads a JSON file, null when missing or unreadable. */
export function readJson<T>(filePath: string): Partial<T> | null {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'))
    return raw && typeof raw === 'object' ? (raw as Partial<T>) : null
  } catch {
    return null
  }
}

/** Writes a JSON file, replaced in one go, so a crash leaves it readable. */
export function writeJson(target: string, value: unknown): void {
  fs.writeFileSync(`${target}.tmp`, JSON.stringify(value))
  fs.renameSync(`${target}.tmp`, target)
}

/** Records where a download stands. */
export function writeDownloadState(env: Env, installPath: string, state: DownloadState): void {
  writeJson(tempPath(env, installPath, 'json'), state)
}

/** What a launcher up to 1.2.0 recorded beside a paused download. */
type LegacyMeta = DownloadValidator & { env: Env; url: string; total: number }

/** Turns the environment's download paused by a launcher up to 1.2.0 into one of these. */
function convertLegacyDownload(env: Env, installPath: string): void {
  const metaPath = path.join(installPath, LEGACY_DOWNLOAD.meta)
  const zipPath = path.join(installPath, LEGACY_DOWNLOAD.zip)
  const meta = readJson<LegacyMeta>(metaPath)
  if (!meta || meta.env !== env || typeof meta.url !== 'string') return
  if (fs.existsSync(tempPath(env, installPath, 'json')) || fileSize(zipPath) === 0) return
  const size = typeof meta.total === 'number' && meta.total > 0 ? meta.total : 0
  fs.renameSync(zipPath, partPath(env, installPath, 0))
  writeDownloadState(env, installPath, {
    source: { version: null, size, sha256: null, parts: [{ url: meta.url, size, sha256: null }] },
    verified: 0,
    joined: 0,
    ready: false,
    validator: { etag: meta.etag ?? null, lastModified: meta.lastModified ?? null }
  })
  fs.rmSync(metaPath, { force: true })
}

/** Reads where the environment's download stands, null when there is none. */
export function readDownloadState(env: Env, installPath: string): DownloadState | null {
  try {
    convertLegacyDownload(env, installPath)
  } catch (err) {
    console.warn('[Download] Paused download of an older launcher not converted:', err)
  }
  const raw = readJson<DownloadState>(tempPath(env, installPath, 'json'))
  if (!raw?.source || !Array.isArray(raw.source.parts) || raw.source.parts.length === 0) return null
  return {
    source: raw.source,
    verified: raw.verified ?? 0,
    joined: raw.joined ?? 0,
    ready: raw.ready === true,
    validator: raw.validator ?? null
  }
}

/** Removes the environment's download from an install folder: whole or partial, and its state. */
export function deletePartialDownload(env: Env, installPath: string): void {
  let names: string[]
  try {
    names = fs.readdirSync(installPath)
  } catch {
    return
  }
  const legacy = readJson<LegacyMeta>(path.join(installPath, LEGACY_DOWNLOAD.meta))
  const ours = names.filter(
    (name) =>
      name.startsWith(filePrefix(env)) ||
      (legacy?.env === env && (name === LEGACY_DOWNLOAD.zip || name === LEGACY_DOWNLOAD.meta))
  )
  for (const name of ours) {
    fs.rmSync(path.join(installPath, name), { force: true, recursive: true })
  }
}

/** Bytes of the archive already on disk, put together or not. */
export function downloadedBytes(env: Env, installPath: string, state: DownloadState): number {
  const { parts } = state.source
  let bytes = partsSize(parts, 0, state.joined)
  for (let i = state.joined; i < parts.length; i += 1)
    bytes += fileSize(partPath(env, installPath, i))
  return bytes
}

/**
 * Disk space the download still needs: what is left of it, and room for the biggest part to
 * append, a copy before the part is deleted (ADR 0054).
 */
export function spaceNeeded(env: Env, installPath: string, state: DownloadState): number {
  const { parts, size } = state.source
  const left = Math.max(0, size - downloadedBytes(env, installPath, state))
  const toAppend = parts.slice(Math.max(1, state.joined)).map((part) => part.size)
  return left + Math.max(0, ...toAppend)
}

/** Overall install progress (0–100) once `downloaded` of `total` bytes are on disk. */
export function downloadProgress(downloaded: number, total: number): number {
  return total > 0 ? Math.min(1, downloaded / total) * DOWNLOAD_PROGRESS.zipWeight : 0
}

/** The environment's whole archive left half downloaded in an install folder, or null. */
export function findPendingArchive(env: Env, installPath: string): PendingDownload | null {
  const state = readDownloadState(env, installPath)
  if (!state) return null
  const downloaded = downloadedBytes(env, installPath, state)
  if (downloaded <= 0) return null
  const total = state.source.size
  return { downloaded, total, progress: Math.round(downloadProgress(downloaded, total)) }
}
