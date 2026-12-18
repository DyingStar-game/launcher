import { createHash } from 'crypto'
import * as fs from 'fs'
import { pipeline } from 'stream/promises'
import type { Env } from '@shared/types/env'
import {
  archivePath,
  fileSize,
  partPath,
  partsSize,
  writeDownloadState,
  type DownloadState
} from './partial'

/** Reads a file in pieces large enough for the disk to be the limit. */
const READ_BYTES = 1024 * 1024

/** SHA-256 of a file in hexadecimal, read in a stream; `signal` stops it. */
export async function sha256File(filePath: string, signal: AbortSignal): Promise<string> {
  const hash = createHash('sha256')
  const stream = fs.createReadStream(filePath, { signal, highWaterMark: READ_BYTES })
  for await (const chunk of stream) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

/**
 * Puts the checked parts end to end into the archive (ADR 0054): the first one is renamed, the
 * others appended in a stream and deleted. The state is recorded after each part: stopped in the
 * middle of one, it starts that part again, what was half appended being cut off.
 */
export async function assembleParts(
  env: Env,
  installPath: string,
  state: DownloadState,
  signal: AbortSignal
): Promise<string> {
  const { parts } = state.source
  const archive = archivePath(env, installPath)
  const save = (joined: number): void => {
    state.joined = joined
    writeDownloadState(env, installPath, state)
  }

  if (state.joined === 0) {
    const first = partPath(env, installPath, 0)
    // Already renamed when stopped right before recording it
    if (fs.existsSync(first)) fs.renameSync(first, archive)
    save(1)
  }
  while (state.joined < parts.length) {
    const index = state.joined
    const part = partPath(env, installPath, index)
    const before = partsSize(parts, 0, index)
    if (fileSize(archive) !== before) fs.truncateSync(archive, before)
    await pipeline(
      fs.createReadStream(part, { highWaterMark: READ_BYTES }),
      fs.createWriteStream(archive, { flags: 'a' }),
      { signal }
    )
    save(index + 1)
    fs.rmSync(part, { force: true })
  }
  return archive
}
