import * as fs from 'fs'
import { inflateRaw, constants } from 'zlib'
import { createHash } from 'crypto'
import { promisify } from 'util'
import type { Env } from '@shared/types/env'
import { fileSize, readJson, tempPath, writeJson } from './partial'

const inflate = promisify(inflateRaw)

/** A segment of the archive: what it gives, and where its compressed bytes are. */
export interface Segment {
  sha256: string
  size: number
  offset: number
  packedSize: number
}

type StagedSegment = Pick<Segment, 'sha256' | 'packedSize'>

/** What the stage holds, written beside it: its segments in order, received or still to come. */
type StageRecord = {
  segments: StagedSegment[]
  /** How many of the first ones were read back and checked. */
  verified: number
}

/** A segment received is not the one expected: the archive on the server is another one. */
export class StaleArchiveError extends Error {}

const recordPath = (env: Env, installPath: string): string =>
  tempPath(env, installPath, 'update.json')
const dataPath = (env: Env, installPath: string): string =>
  tempPath(env, installPath, 'update.data')

/** Folder where an update's new files are built, beside the game. */
export const newFilesFolder = (env: Env, installPath: string): string =>
  tempPath(env, installPath, 'update.new')

/** Removes what a partial update left on disk; an archive half downloaded stays. */
export function discardStage(env: Env, installPath: string): void {
  for (const file of [recordPath, dataPath, newFilesFolder]) {
    fs.rmSync(file(env, installPath), { force: true, recursive: true })
  }
}

function readRecord(env: Env, installPath: string): StageRecord | null {
  const raw = readJson<StageRecord>(recordPath(env, installPath))
  if (!raw || !Array.isArray(raw.segments)) return null
  return { segments: raw.segments, verified: raw.verified ?? 0 }
}

/** The bytes received and expected of a partial update left on disk, null when there is none. */
export function stagedBytes(
  env: Env,
  installPath: string
): { downloaded: number; total: number } | null {
  const record = readRecord(env, installPath)
  if (!record) return null
  return {
    downloaded: fileSize(dataPath(env, installPath)),
    total: record.segments.reduce((sum, { packedSize }) => sum + packedSize, 0)
  }
}

/**
 * The compressed segments a partial update downloads, end to end in one file, in the order of its
 * record: the size of the file says where the download is, so it resumes from there (ADR 0056).
 */
export class UpdateStage {
  readonly filePath: string
  readonly total: number
  private readonly record: StageRecord
  /** Where each segment is in the file. */
  private readonly places = new Map<string, { start: number; packedSize: number }>()

  private constructor(
    private readonly env: Env,
    private readonly installPath: string,
    record: StageRecord
  ) {
    this.filePath = dataPath(env, installPath)
    this.record = record
    let start = 0
    for (const { sha256, packedSize } of record.segments) {
      this.places.set(sha256, { start, packedSize })
      start += packedSize
    }
    this.total = start
  }

  /**
   * The stage for the segments an update needs. What an interrupted one received stays, even for
   * another version of the game: a segment is known by its content.
   */
  static open(env: Env, installPath: string, needed: Segment[]): UpdateStage {
    const old = readRecord(env, installPath) ?? { segments: [], verified: 0 }
    const filePath = dataPath(env, installPath)
    const onDisk = fileSize(filePath)
    let kept = 0
    let count = 0
    while (count < old.segments.length && kept + old.segments[count].packedSize <= onDisk) {
      kept += old.segments[count].packedSize
      count += 1
    }
    const received = old.segments.slice(0, count)
    const have = new Set(received.map(({ sha256 }) => sha256))
    const rest = needed.filter(({ sha256 }) => !have.has(sha256))
    // The segment it was in the middle of goes on if it is still the next one
    const isSame =
      rest[0]?.sha256 === old.segments[count]?.sha256 &&
      rest[0]?.packedSize === old.segments[count]?.packedSize
    if (onDisk > kept && !isSame) fs.truncateSync(filePath, kept)
    const stage = new UpdateStage(env, installPath, {
      segments: [...received, ...rest.map(({ sha256, packedSize }) => ({ sha256, packedSize }))],
      verified: Math.min(old.verified, count)
    })
    stage.save()
    return stage
  }

  private save(): void {
    writeJson(recordPath(this.env, this.installPath), this.record)
  }

  get downloaded(): number {
    return fileSize(this.filePath)
  }

  /** Where a segment starts in the file. */
  startOf(sha256: string): number {
    const place = this.places.get(sha256)
    if (!place) throw new Error(`Segment ${sha256} not staged`)
    return place.start
  }

  /** Reads a segment and unpacks it, null when it is not what its SHA-256 says. */
  async read(sha256: string): Promise<Buffer | null> {
    const place = this.places.get(sha256)
    if (!place) return null
    const packed = Buffer.alloc(place.packedSize)
    const file = await fs.promises.open(this.filePath, 'r')
    try {
      await file.read(packed, 0, packed.length, place.start)
    } finally {
      await file.close()
    }
    try {
      // A segment ends with a flush, not with the end of the stream
      const data = await inflate(packed, { finishFlush: constants.Z_SYNC_FLUSH })
      return createHash('sha256').update(data).digest('hex') === sha256 ? data : null
    } catch {
      return null
    }
  }

  /**
   * Checks the segments received since the last time. A wrong one is dropped, with what follows it,
   * and throws a `StaleArchiveError`.
   */
  async verify(signal: AbortSignal): Promise<void> {
    const { segments } = this.record
    const onDisk = this.downloaded
    const before = this.record.verified
    try {
      while (this.record.verified < segments.length) {
        const { sha256, packedSize } = segments[this.record.verified]
        const start = this.startOf(sha256)
        if (start + packedSize > onDisk) break
        signal.throwIfAborted()
        if ((await this.read(sha256)) === null) {
          fs.truncateSync(this.filePath, start)
          throw new StaleArchiveError(`Segment ${sha256} is not the one expected`)
        }
        this.record.verified += 1
      }
    } finally {
      if (this.record.verified !== before) this.save()
    }
  }
}
