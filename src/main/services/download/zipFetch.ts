import axios from 'axios'
import * as fs from 'fs'
import { setTimeout as delay } from 'timers/promises'
import type { BrowserWindow } from 'electron'
import {
  DOWNLOAD_PROGRESS,
  DOWNLOAD_RECONNECT,
  DOWNLOAD_USER_AGENT,
  GAME_PART_RETRIES,
  HTTP_TIMEOUT_MS
} from '../../config/constants'
import type { Env } from '@shared/types/env'
import { isSameArchive, resolveArchiveSource, type ArchiveSource } from './archiveSource'
import { assembleParts, sha256File } from './assemble'
import { sendProgress } from './progress'
import { DiskFullError, freeBytes } from './disk'
import {
  deletePartialDownload,
  downloadProgress,
  downloadedBytes,
  fileSize,
  archivePath,
  partPath,
  partsSize,
  readDownloadState,
  spaceNeeded,
  writeDownloadState,
  type DownloadState
} from './partial'

const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04])

/** Verifies the downloaded file starts with a ZIP local file header. */
export function assertIsZipFile(filePath: string, sourceUrl: string): void {
  let fd: number
  try {
    fd = fs.openSync(filePath, 'r')
  } catch {
    throw new Error(`Cannot read downloaded file — ${sourceUrl}`)
  }
  try {
    const head = Buffer.alloc(4)
    const read = fs.readSync(fd, head, 0, 4, 0)
    if (read < 4 || !head.subarray(0, 4).equals(ZIP_MAGIC)) {
      throw new Error(
        `Received file is not a ZIP archive (often an HTML error page, e.g. HTTP 404). Check URL: ${sourceUrl}`
      )
    }
  } finally {
    try {
      fs.closeSync(fd)
    } catch {
      /* ignore */
    }
  }
}

/** Parses the start of a `Content-Range: bytes <start>-<end>/<total>` header. */
function rangeStart(header: unknown): number | null {
  const match = typeof header === 'string' ? header.match(/^bytes (\d+)-/) : null
  return match ? Number(match[1]) : null
}

/**
 * Sends download progress, with its byte counts when the size is known, at most every
 * `minIntervalMs` (and always the last bytes).
 */
function reportDownload(
  win: BrowserWindow,
  env: Env,
  downloaded: number,
  total: number,
  lastReport: { bytes: number; at: number }
): void {
  const now = Date.now()
  const done = total > 0 && downloaded >= total
  if (!done && now - lastReport.at < DOWNLOAD_PROGRESS.minIntervalMs) return
  lastReport.at = now
  if (total > 0) {
    sendProgress(win, env, downloadProgress(downloaded, total), {
      key: 'downloading',
      downloaded,
      total
    })
  } else if (downloaded - lastReport.bytes >= DOWNLOAD_PROGRESS.unknownChunkBytes) {
    lastReport.bytes = downloaded
    sendProgress(
      win,
      env,
      Math.min(65, 15 + (downloaded / DOWNLOAD_PROGRESS.unknownSizeCapBytes) * 50),
      { key: 'downloadingIndeterminate', downloaded }
    )
  }
}

/** What the download watchdog remembers across the connections of one download (ADR 0039). */
type ConnectionWatch = {
  /** Speed of the connection replaced for slowness, until the next one is measured. */
  replacedRate: number | null
  /** False once a new connection did not help: the player's line is the limit. */
  replaceWhenSlow: boolean
  /** Connections in a row that received nothing (stalled, dropped or refused). */
  stalls: number
}

/** How one connection ended: the part is complete, or a new connection must resume it. */
type ConnectionOutcome = 'complete' | 'reconnect'

/** What the steps of one download share. */
type Download = {
  env: Env
  destPath: string
  win: BrowserWindow
  signal: AbortSignal
  state: DownloadState
  watch: ConnectionWatch
}

/** Whether the files on disk are what the state says, so the download can go on from them. */
function isIntact(env: Env, destPath: string, state: DownloadState): boolean {
  const { parts, size } = state.source
  const archiveSize = fileSize(archivePath(env, destPath))
  if (state.ready) return archiveSize === size
  for (let i = state.joined; i < state.verified; i += 1) {
    const partSize = fileSize(partPath(env, destPath, i))
    // The first part may be renamed without being recorded yet
    const renamed = i === 0 && partSize === 0 && archiveSize === parts[0].size
    if (partSize !== parts[i].size && !renamed) return false
  }
  return archiveSize >= partsSize(parts, 0, state.joined)
}

/**
 * The download to go on with: the one on disk when it is of the same archive, or when the archive
 * cannot be known now (GitHub not answering), else a new one, the old files removed.
 */
async function openDownload(env: Env, destPath: string): Promise<DownloadState> {
  const onDisk = readDownloadState(env, destPath)
  let source: ArchiveSource
  try {
    source = await resolveArchiveSource(env)
  } catch (err) {
    if (!onDisk) throw err
    source = onDisk.source
  }
  if (onDisk && isSameArchive(onDisk.source, source) && isIntact(env, destPath, onDisk)) {
    return onDisk
  }
  deletePartialDownload(env, destPath)
  return { source, verified: 0, joined: 0, ready: false, validator: null }
}

/**
 * Downloads the game archive to disk, reporting progress to the renderer, and returns its path
 * once checked (ADR 0054). Each part is downloaded then checked, and the parts are put together. A
 * download of the same archive left in the folder is resumed with an HTTP range (ADR 0036); a
 * connection that stalls or turns slow is replaced by a new one, resuming where it is (ADR 0039);
 * `signal` stops it, leaving what was received on disk. A disk too full for the rest throws a
 * `DiskFullError` before writing (ADR 0047).
 */
export async function downloadZip(
  env: Env,
  destPath: string,
  win: BrowserWindow,
  signal: AbortSignal
): Promise<string> {
  sendProgress(win, env, 0, { key: 'connecting' })
  const state = await openDownload(env, destPath)
  // Stopped while the archive was looked up
  signal.throwIfAborted()
  if (state.ready) return archivePath(env, destPath)

  const watch: ConnectionWatch = { replacedRate: null, replaceWhenSlow: true, stalls: 0 }
  const download: Download = { env, destPath, win, signal, state, watch }
  while (state.verified < state.source.parts.length) await fetchPart(download)
  return assembleArchive(download)
}

/** Where the install is while files are checked or put together: what is downloaded. */
function reportStep(
  { env, destPath, win, state }: Download,
  key: 'verifying' | 'assembling'
): void {
  const downloaded = downloadedBytes(env, destPath, state)
  sendProgress(win, env, downloadProgress(downloaded, state.source.size), { key })
}

/** Downloads the next part, again when it is not the one expected, and records it as checked. */
async function fetchPart(download: Download): Promise<void> {
  const { env, destPath, state, signal, watch } = download
  const index = state.verified
  const part = state.source.parts[index]
  const filePath = partPath(env, destPath, index)

  for (let attempt = 0; ; attempt += 1) {
    while ((await downloadOnce(download, index)) === 'reconnect') {
      if (watch.stalls >= DOWNLOAD_RECONNECT.maxStalls) {
        throw new Error(`Download interrupted (no data received)\n${part.url}`)
      }
      // A server that just dropped or refused the connection gets a moment before the next one
      if (watch.stalls > 0)
        await delay(DOWNLOAD_RECONNECT.retryDelayMs * watch.stalls, null, { signal })
    }
    if (await isPartValid(download, index)) break
    fs.rmSync(filePath, { force: true })
    state.validator = null
    writeDownloadState(env, destPath, state)
    if (attempt >= GAME_PART_RETRIES) throw new Error(`Corrupted download\n${part.url}`)
    console.warn('[Download] Part downloaded again, its check failed:', part.url)
  }

  if (part.size === 0) {
    // The server never said: known now that it is there
    part.size = fileSize(filePath)
    state.source.size = partsSize(state.source.parts, 0, state.source.parts.length)
  }
  state.verified = index + 1
  state.validator = null
  writeDownloadState(env, destPath, state)
}

/** Whether a downloaded part has the size and SHA-256 expected, when they are known. */
async function isPartValid(download: Download, index: number): Promise<boolean> {
  const { size, sha256 } = download.state.source.parts[index]
  const filePath = partPath(download.env, download.destPath, index)
  if (size > 0 && fileSize(filePath) !== size) return false
  if (sha256 === null) return true
  reportStep(download, 'verifying')
  return (await sha256File(filePath, download.signal)) === sha256
}

/** Puts the parts together and checks the whole archive; a wrong one is removed. */
async function assembleArchive(download: Download): Promise<string> {
  const { env, destPath, state, signal } = download
  const { parts, sha256 } = state.source
  if (parts.length > 1) reportStep(download, 'assembling')
  const archive = await assembleParts(env, destPath, state, signal)

  // A single part is the archive, already checked
  if (sha256 !== null && !(parts.length === 1 && parts[0].sha256 === sha256)) {
    reportStep(download, 'verifying')
    if ((await sha256File(archive, signal)) !== sha256) {
      deletePartialDownload(env, destPath)
      throw new Error(`Corrupted archive\n${parts[0].url}`)
    }
  }
  checkedZip(archive, parts[0].url, env, destPath)
  state.ready = true
  writeDownloadState(env, destPath, state)
  return archive
}

/** Downloads a part, or what is missing of it, over one connection. */
async function downloadOnce(download: Download, index: number): Promise<ConnectionOutcome> {
  const { env, destPath, win, signal, state, watch } = download
  const { source } = state
  const part = source.parts[index]
  const { url } = part
  const filePath = partPath(env, destPath, index)
  // What was received of the parts before this one
  const before = partsSize(source.parts, 0, index)
  const onDisk = fileSize(filePath)
  const validator = state.validator?.etag ?? state.validator?.lastModified ?? null
  // A part checked afterwards can always be resumed; another only if the server says it is the same
  const checked = part.sha256 !== null
  const resumable = onDisk > 0 && (checked || validator !== null)

  if (!resumable) fs.rmSync(filePath, { force: true })
  if (resumable && part.size > 0 && onDisk >= part.size) return 'complete'

  let response: Awaited<ReturnType<typeof axios.get<NodeJS.ReadableStream & { destroy(): void }>>>
  try {
    response = await axios.get<NodeJS.ReadableStream & { destroy(): void }>(url, {
      responseType: 'stream',
      timeout: HTTP_TIMEOUT_MS.download,
      signal,
      headers: {
        'User-Agent': DOWNLOAD_USER_AGENT,
        Accept: 'application/zip, application/octet-stream, */*',
        // If-Range: the server sends the rest only if the archive did not change, else all of it
        ...(resumable ? { Range: `bytes=${onDisk}-` } : {}),
        ...(resumable && !checked ? { 'If-Range': validator } : {})
      },
      validateStatus: (s) => (s >= 200 && s < 300) || s === 416
    })
  } catch (err) {
    if (signal.aborted) throw err
    if (axios.isAxiosError(err)) {
      // No answer (connection refused, reset, timed out): tried again like a stalled connection
      if (!err.response) {
        watch.stalls += 1
        return 'reconnect'
      }
      const code = err.response?.status
      const hint =
        code === 404
          ? ' — archive not found (404). Set VITE_GAME_DOWNLOAD_BASE_* if ZIPs are hosted elsewhere.'
          : ''
      throw new Error(`Download failed${code ? ` (HTTP ${code})` : ''}${hint}\n${url}`)
    }
    throw err
  }

  const append = response.status === 206 && resumable
  if (
    response.status === 416 ||
    (response.status === 206 &&
      (!append || rangeStart(response.headers['content-range']) !== onDisk))
  ) {
    // The part on disk does not match the archive served: start over
    response.data.destroy()
    fs.rmSync(filePath, { force: true })
    return 'reconnect'
  }
  if (response.status !== 200 && !append) {
    response.data.destroy()
    throw new Error(`Download rejected (HTTP ${response.status})\n${url}`)
  }

  let downloaded = before
  let canResume = true
  if (append) {
    downloaded += onDisk
  } else {
    if (onDisk > 0) fs.rmSync(filePath, { force: true })
    const header = (name: string): string | null => {
      const value = response.headers[name]
      return typeof value === 'string' ? value : null
    }
    const etag = header('etag')
    const lastModified = header('last-modified')
    canResume = checked || (etag ?? lastModified) !== null
    state.validator = { etag, lastModified }
    if (!checked) {
      part.size = Number(response.headers['content-length'] ?? 0)
      source.size = partsSize(source.parts, 0, source.parts.length)
    }
    writeDownloadState(env, destPath, state)
  }

  // What is left to download must fit on the disk (ADR 0047)
  const total = source.size
  if (total > 0) {
    const needed = spaceNeeded(env, destPath, state)
    const available = await freeBytes(destPath)
    if (available < needed) {
      response.data.destroy()
      throw new DiskFullError(needed, available)
    }
  }

  const writer = fs.createWriteStream(filePath, { flags: append ? 'a' : 'w' })
  const lastReport = { bytes: downloaded, at: 0 }
  reportDownload(win, env, downloaded, total, lastReport)

  return new Promise<ConnectionOutcome>((resolve, reject) => {
    const stream = response.data
    let stopped = false
    let failure: unknown = null
    let outcome: ConnectionOutcome = 'complete'
    const received = downloaded
    // Bytes on disk over time; the first sample is the latest one at least a window old
    const samples = [{ at: Date.now(), bytes: downloaded }]

    const onAbort = (): void => fail(signal.reason)
    const watchdog = setInterval(() => {
      const now = Date.now()
      samples.push({ at: now, bytes: downloaded })
      while (samples.length > 1 && now - samples[1].at >= DOWNLOAD_RECONNECT.windowMs) {
        samples.shift()
      }
      const oldest = samples[0]
      if (now - oldest.at < DOWNLOAD_RECONNECT.windowMs) return
      const rate = ((downloaded - oldest.bytes) * 1000) / (now - oldest.at)
      if (rate === 0) {
        replaceConnection()
        return
      }
      if (watch.replacedRate !== null) {
        // The first measure since a reconnection for slowness: did it help?
        if (rate < watch.replacedRate * DOWNLOAD_RECONNECT.speedUpFactor) {
          watch.replaceWhenSlow = false
        }
        watch.replacedRate = null
        return
      }
      if (rate < DOWNLOAD_RECONNECT.slowBytesPerSecond && watch.replaceWhenSlow && canResume) {
        watch.replacedRate = rate
        replaceConnection()
      }
    }, DOWNLOAD_RECONNECT.checkEveryMs)

    // The file is closed before settling, so it can be resumed or deleted right away
    const stop = (): void => {
      stopped = true
      stream.destroy()
      writer.end()
    }
    const fail = (err: unknown): void => {
      if (stopped) return
      failure = err
      stop()
    }
    /** Closes this connection: the download goes on over a new one, from what is on disk. */
    const replaceConnection = (): void => {
      if (stopped) return
      outcome = 'reconnect'
      stop()
    }
    writer.on('close', () => {
      clearInterval(watchdog)
      signal.removeEventListener('abort', onAbort)
      if (downloaded > received) watch.stalls = 0
      else if (outcome === 'reconnect') watch.stalls += 1
      if (failure === null) resolve(outcome)
      else reject(failure)
    })
    writer.on('error', fail)
    // A connection reset or dropped mid-way: a new one resumes from what was received
    stream.on('error', replaceConnection)
    signal.addEventListener('abort', onAbort, { once: true })

    stream.on('data', (chunk: Buffer) => {
      if (stopped) return
      downloaded += chunk.length
      if (!writer.write(chunk)) {
        stream.pause()
        writer.once('drain', () => stream.resume())
      }
      reportDownload(win, env, downloaded, total, lastReport)
    })

    let ended = false
    stream.on('end', () => {
      ended = true
      writer.end()
    })
    stream.on('close', () => {
      if (!ended) replaceConnection()
    })
  })
}

/** Refuses a file that is not a ZIP, removed since it cannot be resumed. */
function checkedZip(zipFilePath: string, url: string, env: Env, destPath: string): void {
  try {
    assertIsZipFile(zipFilePath, url)
  } catch (err) {
    deletePartialDownload(env, destPath)
    throw err
  }
}
