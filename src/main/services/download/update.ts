import axios from 'axios'
import { createHash } from 'crypto'
import * as fs from 'fs'
import * as path from 'path'
import { setTimeout as delay } from 'timers/promises'
import { gunzipSync } from 'zlib'
import type { BrowserWindow } from 'electron'
import {
  DOWNLOAD_PROGRESS,
  DOWNLOAD_RECONNECT,
  DOWNLOAD_USER_AGENT,
  GAME_EXECUTABLES,
  HTTP_TIMEOUT_MS,
  PARTIAL_UPDATE
} from '../../config/constants'
import { gameIndexSchema, type GameIndex, type GameIndexFile } from '@shared/schemas/gameIndex'
import type { Env } from '@shared/types/env'
import type { PendingDownload } from '@shared/types/install'
import { isSameArchive, resolveArchiveSource, type ArchiveSource } from './archiveSource'
import { sha256File } from './assemble'
import { DiskFullError, freeBytes, isNoSpace } from './disk'
import { insideGameRoot, readGameFiles, removeGameFiles, writeGameFiles } from './gameFiles'
import {
  downloadProgress,
  downloadedBytes,
  fileSize,
  findPendingArchive,
  readDownloadState
} from './partial'
import { readPckResources } from './pck'
import { sendProgress } from './progress'
import { newWatch, receive, type ConnectionOutcome, type ConnectionWatch } from './receive'
import {
  discardStage,
  newFilesFolder,
  StaleArchiveError,
  stagedBytes,
  UpdateStage,
  type Segment
} from './updateStage'

/** Why the update cannot be partial: the whole archive is downloaded instead. */
class NotPartialError extends Error {}

/** An update whose new files are complete and checked, to put in place. */
export interface ReadyUpdate {
  /** Every file of the new version, relative to the game folder. */
  files: string[]
  /** The changed ones, waiting in `folder`. */
  changed: string[]
  folder: string
}

/** Bytes of an installed `.pck` that a new file takes. */
type LocalBytes = { filePath: string; offset: number; size: number }

/** A piece of a new file: bytes the installed game has, or a segment to download. */
type Piece = { sha256: string; size: number; local: LocalBytes | null }

type UpdatePlan = {
  /** The files that are not already as in the new version. */
  files: { file: GameIndexFile; pieces: Piece[] }[]
  /** The segments to download, once each, in the order of the archive. */
  needed: Segment[]
}

/** What the steps of one update share. */
type Update = {
  env: Env
  installPath: string
  gameRoot: string
  win: BrowserWindow
  signal: AbortSignal
  source: ArchiveSource
  index: GameIndex
}

/** Downloads the index file, tried again when the server does not answer. */
async function fetchIndex(url: string, signal: AbortSignal): Promise<Buffer> {
  for (let failures = 1; ; failures += 1) {
    let reason: unknown
    try {
      const res = await fetch(url, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(PARTIAL_UPDATE.indexTimeoutMs)]),
        headers: { 'User-Agent': DOWNLOAD_USER_AGENT }
      })
      if (res.ok) return Buffer.from(await res.arrayBuffer())
      reason = `HTTP ${res.status}`
      if (res.status < 500 && res.status !== 429) throw new NotPartialError(`No index (${reason})`)
    } catch (err) {
      if (signal.aborted || err instanceof NotPartialError) throw err
      reason = err
    }
    // Not a reason to download everything: the player tries again
    if (failures >= DOWNLOAD_RECONNECT.maxStalls) {
      throw new Error(`Index not read\n${url}`, { cause: reason })
    }
    await delay(DOWNLOAD_RECONNECT.retryDelayMs * failures, null, { signal })
  }
}

/** The index of an archive, or an error when it has none this launcher can use. */
async function readIndex(source: ArchiveSource, signal: AbortSignal): Promise<GameIndex> {
  if (!source.index) throw new NotPartialError('The archive has no index')
  const { url, sha256 } = source.index
  const packed = await fetchIndex(url, signal)
  if (sha256 !== null && createHash('sha256').update(packed).digest('hex') !== sha256) {
    throw new NotPartialError('The index is not the one of the manifest')
  }
  let index: GameIndex
  try {
    index = gameIndexSchema.parse(JSON.parse(gunzipSync(packed).toString('utf8')))
  } catch (err) {
    throw new NotPartialError('The index cannot be read', { cause: err })
  }
  if (source.sha256 !== null && source.sha256 !== index.archive.sha256) {
    throw new NotPartialError('The index is of another archive')
  }
  return index
}

/** The resources of the installed game, by MD5 and size: in its `.pck`, or in its executable. */
function installedResources(gameRoot: string, index: GameIndex): Map<string, LocalBytes> {
  const names = index.files.map((file) => file.path).filter((name) => name.endsWith('.pck'))
  const executable = GAME_EXECUTABLES[process.platform]
  if (executable) names.push(executable)
  const found = new Map<string, LocalBytes>()
  for (const name of names) {
    const filePath = path.join(gameRoot, name)
    for (const { md5, offset, size } of readPckResources(filePath)) {
      found.set(`${md5}:${size}`, { filePath, offset, size })
    }
  }
  return found
}

/** Whether an installed file is already the one of the new version. */
async function isInstalled(
  filePath: string,
  file: GameIndexFile,
  signal: AbortSignal
): Promise<boolean> {
  if (!fs.existsSync(filePath) || fileSize(filePath) !== file.size) return false
  return (await sha256File(filePath, signal)) === file.sha256
}

/** Compares the installed game with the new version. `damaged`: segments not to take from it. */
async function planUpdate(update: Update, damaged: Set<string>): Promise<UpdatePlan> {
  const { index, gameRoot, signal } = update
  const installed = installedResources(gameRoot, index)
  const needed = new Map<string, Segment>()
  const files: UpdatePlan['files'] = []
  for (const file of index.files) {
    const target = insideGameRoot(path.resolve(gameRoot), file.path)
    if (!target) throw new NotPartialError(`Malicious entry: ${file.path}`)
    if (await isInstalled(target, file, signal)) continue
    const pieces = file.segments.map(([size, sha256, offset, packedSize, dataSize, md5]): Piece => {
      const local = md5 && !damaged.has(sha256) ? installed.get(`${md5}:${dataSize}`) : undefined
      if (!local && !needed.has(sha256)) needed.set(sha256, { sha256, size, offset, packedSize })
      return { sha256, size, local: local ?? null }
    })
    files.push({ file, pieces })
  }
  return { files, needed: [...needed.values()].sort((a, b) => a.offset - b.offset) }
}

/** A request for bytes of one part of the archive, and which of them are wanted. */
type RangeRequest = {
  part: number
  /** From `start` (included) to `end` (excluded), in the archive. */
  start: number
  end: number
  /** Where the part starts in the archive. */
  partStart: number
  wanted: { start: number; end: number }[]
}

/** The next request of a download that has `downloaded` bytes of its stage, null at its end. */
function nextRequest(
  { source, index }: Update,
  needed: Segment[],
  stage: UpdateStage
): RangeRequest | null {
  const at = stage.downloaded
  const missing = needed
    .map((segment) => ({ ...segment, staged: stage.startOf(segment.sha256) }))
    .filter(({ staged, packedSize }) => staged + packedSize > at)
    .sort((a, b) => a.staged - b.staged)
  if (missing.length === 0) return null

  const start = missing[0].offset + Math.max(0, at - missing[0].staged)
  let part = 0
  let partStart = 0
  // The size of a single part may be unknown (testing): it is the archive
  const sizes = source.parts.length === 1 ? [index.archive.size] : source.parts.map((p) => p.size)
  while (part < sizes.length - 1 && start >= partStart + sizes[part]) {
    partStart += sizes[part]
    part += 1
  }
  const partEnd = partStart + sizes[part]

  const wanted: RangeRequest['wanted'] = []
  let end = start
  for (const segment of missing) {
    const from = wanted.length === 0 ? start : segment.offset
    if (from < end || from - end > PARTIAL_UPDATE.maxGapBytes || from >= partEnd) break
    if (end - start >= PARTIAL_UPDATE.maxRequestBytes) break
    end = Math.min(segment.offset + segment.packedSize, partEnd)
    wanted.push({ start: from, end })
  }
  return { part, start, end, partStart, wanted }
}

/** Keeps of the chunks of a response the bytes a request wants. */
function wantedBytes({ start, wanted }: RangeRequest): (chunk: Buffer) => Buffer {
  let at = start
  return (chunk) => {
    const kept = wanted.flatMap(({ start: from, end: to }) => {
      const first = Math.max(from - at, 0)
      const last = Math.min(to - at, chunk.length)
      return first < last ? [chunk.subarray(first, last)] : []
    })
    at += chunk.length
    return kept.length === 1 ? kept[0] : Buffer.concat(kept)
  }
}

/** A connection without data: another one is tried, after a moment, up to a limit (ADR 0039). */
function noData(watch: ConnectionWatch): ConnectionOutcome {
  watch.stalls += 1
  return 'reconnect'
}

/** Downloads what a request asks for, over one connection, at the end of the stage. */
async function fetchRange(
  update: Update,
  stage: UpdateStage,
  request: RangeRequest,
  watch: ConnectionWatch,
  session: { validator: string | null; reportedAt: number }
): Promise<ConnectionOutcome> {
  const { source, env, win, signal } = update
  const { url, sha256 } = source.parts[request.part]
  const from = request.start - request.partStart
  // A file without a known SHA-256 may be replaced on the server at any time (testing)
  const validator = sha256 === null ? session.validator : null
  let response: Awaited<ReturnType<typeof axios.get<NodeJS.ReadableStream & { destroy(): void }>>>
  try {
    response = await axios.get<NodeJS.ReadableStream & { destroy(): void }>(url, {
      responseType: 'stream',
      timeout: HTTP_TIMEOUT_MS.download,
      signal,
      headers: {
        'User-Agent': DOWNLOAD_USER_AGENT,
        'Accept-Encoding': 'identity',
        Range: `bytes=${from}-${request.end - request.partStart - 1}`,
        ...(validator ? { 'If-Range': validator } : {})
      },
      validateStatus: () => true
    })
  } catch (err) {
    if (signal.aborted) throw err
    return noData(watch)
  }
  if (response.status !== 206) {
    response.data.destroy()
    // The server is in trouble or limits the requests: tried again
    if (response.status >= 500 || response.status === 429) return noData(watch)
    if (response.status === 200 && !validator) {
      throw new NotPartialError('The server does not send ranges')
    }
    throw new StaleArchiveError(`HTTP ${response.status} for a range of ${url}`)
  }
  if (!String(response.headers['content-range']).startsWith(`bytes ${from}-`)) {
    response.data.destroy()
    throw new NotPartialError('The server sent another range')
  }
  const { etag, 'last-modified': lastModified } = response.headers
  session.validator ??= String(etag ?? lastModified ?? '') || null

  let downloaded = stage.downloaded
  const keep = wantedBytes(request)
  return receive({
    stream: response.data,
    filePath: stage.filePath,
    append: true,
    watch,
    signal,
    canResume: true,
    onChunk: (chunk) => {
      const kept = keep(chunk)
      downloaded += kept.length
      const now = Date.now()
      if (now - session.reportedAt >= DOWNLOAD_PROGRESS.minIntervalMs) {
        session.reportedAt = now
        reportDownload(win, env, downloaded, stage.total)
      }
      return kept
    }
  })
}

function reportDownload(win: BrowserWindow, env: Env, downloaded: number, total: number): void {
  sendProgress(win, env, downloadProgress(downloaded, total), {
    key: 'downloading',
    downloaded,
    total
  })
}

/** Downloads the segments an update needs, resuming what the stage has, each one checked. */
async function fetchSegments(update: Update, needed: Segment[], stage: UpdateStage): Promise<void> {
  const { env, win, signal } = update
  const watch = newWatch()
  const session = { validator: null, reportedAt: 0 }
  await stage.verify(signal)
  for (;;) {
    const request = nextRequest(update, needed, stage)
    if (!request) return
    const outcome = await fetchRange(update, stage, request, watch, session)
    if (watch.stalls >= DOWNLOAD_RECONNECT.maxStalls) {
      throw new Error(
        `Download interrupted (no data received)\n${update.source.parts[request.part].url}`
      )
    }
    await stage.verify(signal)
    if (outcome === 'complete') reportDownload(win, env, stage.downloaded, stage.total)
    else if (watch.stalls > 0) {
      await delay(DOWNLOAD_RECONNECT.retryDelayMs * watch.stalls, null, { signal })
    }
  }
}

/** Reads a piece from the installed game, its padding added; null when it is damaged. */
async function readLocal(
  { sha256, size }: Piece,
  local: LocalBytes,
  open: (filePath: string) => Promise<fs.promises.FileHandle>
): Promise<Buffer | null> {
  const data = Buffer.alloc(size)
  await (await open(local.filePath)).read(data, 0, local.size, local.offset)
  return createHash('sha256').update(data).digest('hex') === sha256 ? data : null
}

/**
 * Writes the new files in a folder beside the game, from what is installed and what was downloaded.
 * Gives the segments the installed game has damaged: none when every file is complete.
 */
async function buildFiles(
  { env, win, signal }: Update,
  plan: UpdatePlan,
  stage: UpdateStage,
  folder: string
): Promise<Set<string>> {
  const damaged = new Set<string>()
  const total = plan.files.reduce((sum, { file }) => sum + file.size, 0)
  let written = 0
  let reportedAt = 0
  const sources = new Map<string, fs.promises.FileHandle>()
  const open = async (filePath: string): Promise<fs.promises.FileHandle> => {
    const known = sources.get(filePath) ?? (await fs.promises.open(filePath, 'r'))
    sources.set(filePath, known)
    return known
  }
  try {
    for (const { file, pieces } of plan.files) {
      const target = path.join(folder, file.path)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      const whole = createHash('sha256')
      const output = await fs.promises.open(target, 'w')
      try {
        for (const piece of pieces) {
          signal.throwIfAborted()
          const data = piece.local
            ? await readLocal(piece, piece.local, open)
            : await stage.read(piece.sha256)
          written += piece.size
          if (data) {
            whole.update(data)
            // Once one is damaged, the others are only checked
            if (damaged.size === 0) await output.writeFile(data)
          } else if (piece.local) damaged.add(piece.sha256)
          else throw new NotPartialError(`Downloaded segment ${piece.sha256} not readable`)
          if (Date.now() - reportedAt >= DOWNLOAD_PROGRESS.minIntervalMs) {
            reportedAt = Date.now()
            const share = total > 0 ? written / total : 1
            sendProgress(win, env, DOWNLOAD_PROGRESS.zipWeight + share * 28, { key: 'assembling' })
          }
        }
      } finally {
        await output.close()
      }
      if (damaged.size === 0 && whole.digest('hex') !== file.sha256) {
        throw new NotPartialError(`${file.path} is not the one of the index`)
      }
    }
  } finally {
    for (const source of sources.values()) await source.close()
  }
  return damaged
}

/** One try: compares, downloads what is missing, builds the new files. Null: to do again. */
async function tryUpdate(update: Update, damaged: Set<string>): Promise<ReadyUpdate | null> {
  const { env, installPath, index, win } = update
  sendProgress(win, env, 0, { key: 'checkingUpdates' })
  const plan = await planUpdate(update, damaged)
  const toDownload = plan.needed.reduce((sum, { packedSize }) => sum + packedSize, 0)
  if (toDownload > index.archive.size * PARTIAL_UPDATE.maxShare) {
    throw new NotPartialError('Most of the game changed')
  }
  const folder = newFilesFolder(env, installPath)
  fs.rmSync(folder, { force: true, recursive: true })
  const stage = UpdateStage.open(env, installPath, plan.needed)
  const toWrite = plan.files.reduce((sum, { file }) => sum + file.size, 0)
  const space = Math.max(0, stage.total - stage.downloaded) + toWrite
  const available = await freeBytes(installPath)
  if (available < space) throw new NotPartialError(`${space} bytes needed, ${available} free`)

  try {
    await fetchSegments(update, plan.needed, stage)
    const wrong = await buildFiles(update, plan, stage, folder)
    if (wrong.size > 0) {
      console.warn(`[Update] ${wrong.size} damaged pieces of the installed game downloaded again`)
      for (const sha256 of wrong) damaged.add(sha256)
      return null
    }
  } catch (err) {
    if (isNoSpace(err)) throw new DiskFullError(space, await freeBytes(installPath))
    throw err
  }
  return {
    files: index.files.map((file) => file.path),
    changed: plan.files.map(({ file }) => file.path),
    folder
  }
}

/** Whether the whole archive is already being downloaded: it goes on that way. */
function isArchivePending(env: Env, installPath: string, source: ArchiveSource): boolean {
  const state = readDownloadState(env, installPath)
  return (
    state !== null &&
    isSameArchive(state.source, source) &&
    downloadedBytes(env, installPath, state) > 0
  )
}

/**
 * Prepares a game update by downloading only what the installed game does not have, whatever its
 * version (ADR 0056). Null when that cannot be done or is not worth it: the whole archive is then
 * downloaded. The installed game is not touched before `applyUpdate`. `signal` stops it, leaving
 * what was received on disk, to resume.
 */
export async function preparePartialUpdate(
  env: Env,
  installPath: string,
  gameRoot: string,
  win: BrowserWindow,
  signal: AbortSignal
): Promise<ReadyUpdate | null> {
  if (!fs.existsSync(path.join(gameRoot, 'version.json'))) return null
  sendProgress(win, env, 0, { key: 'connecting' })
  let source: ArchiveSource
  try {
    source = await resolveArchiveSource(env)
  } catch (err) {
    // GitHub does not answer: an archive half downloaded goes on without it, not an update
    if (stagedBytes(env, installPath)) throw err
    return null
  }
  if (isArchivePending(env, installPath, source)) {
    discardStage(env, installPath)
    return null
  }

  const damaged = new Set<string>()
  try {
    for (let attempt = 0; attempt < PARTIAL_UPDATE.maxAttempts; attempt += 1) {
      const index = await readIndex(source, signal)
      const update = { env, installPath, gameRoot, win, signal, source, index }
      try {
        const ready = await tryUpdate(update, damaged)
        if (ready) return ready
      } catch (err) {
        if (!(err instanceof StaleArchiveError)) throw err
        console.warn('[Update] The archive changed on the server, its index read again:', err)
      }
    }
    throw new NotPartialError('The archive and its index do not match')
  } catch (err) {
    // Any other error keeps what was received: the player tries again
    if (!(err instanceof NotPartialError)) throw err
    console.warn('[Update] The whole archive is downloaded:', err)
    discardStage(env, installPath)
    return null
  }
}

/**
 * Puts a prepared update in the game folder. `version.json` comes last: stopped before it, the game
 * still says its old version, and the next update repairs it. The player's files stay (ADR 0038).
 */
export function applyUpdate(gameRoot: string, { files, changed, folder }: ReadyUpdate): void {
  const installed = readGameFiles(gameRoot) ?? []
  writeGameFiles(gameRoot, [...installed, ...files])
  // The largest first: a file in use (Windows) then stops it before anything is replaced
  const size = (file: string): number =>
    file === 'version.json' ? -1 : fileSize(path.join(folder, file))
  for (const file of [...changed].sort((a, b) => size(b) - size(a))) {
    const target = path.join(gameRoot, file)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.renameSync(path.join(folder, file), target)
  }
  const kept = new Set(files)
  removeGameFiles(
    gameRoot,
    installed.filter((file) => !kept.has(file))
  )
  writeGameFiles(gameRoot, files)
}

/** The environment's download left in an install folder, to resume, or null. */
export function findPendingDownload(env: Env, installPath: string): PendingDownload | null {
  const staged = stagedBytes(env, installPath)
  if (!staged || staged.downloaded <= 0) return findPendingArchive(env, installPath)
  const { downloaded, total } = staged
  return { downloaded, total, progress: Math.round(downloadProgress(downloaded, total)) }
}
