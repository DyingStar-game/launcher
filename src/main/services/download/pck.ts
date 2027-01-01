import * as fs from 'fs'

/** A resource held by an installed `.pck`: where its bytes are in the file. */
export interface PckResource {
  md5: string
  offset: number
  size: number
}

const MAGIC = 'GDPC'
/**
 * Since version 3 (Godot 4.5) the header says where the directory is; 4.8 writes version 4. A later one
 * is read the same way: at worst nothing in it matches, each resource being checked when used.
 */
const MIN_VERSION = 3
const HEADER_BYTES = 40
const FLAG_DIR_ENCRYPTED = 1
const FLAG_REL_FILEBASE = 2
const FILE_FLAG_ENCRYPTED = 1
/** An embedded `.pck` ends with its size and the magic. */
const TRAILER_BYTES = 12
/** No directory is near this size: a damaged file must not fill the memory. */
const MAX_DIRECTORY_BYTES = 256 * 1024 * 1024

function readAt(fd: number, offset: number, size: number): Buffer | null {
  const buffer = Buffer.alloc(size)
  return fs.readSync(fd, buffer, 0, size, offset) === size ? buffer : null
}

/** Where the `.pck` starts and ends in a file: the whole of it, or the end of an executable. */
function locate(fd: number, fileSize: number): { start: number; end: number } | null {
  if (readAt(fd, 0, 4)?.toString('latin1') === MAGIC) return { start: 0, end: fileSize }
  const trailer = readAt(fd, fileSize - TRAILER_BYTES, TRAILER_BYTES)
  if (trailer?.toString('latin1', 8) !== MAGIC) return null
  const end = fileSize - TRAILER_BYTES
  const start = end - Number(trailer.readBigUInt64LE(0))
  if (start < 0 || readAt(fd, start, 4)?.toString('latin1') !== MAGIC) return null
  return { start, end }
}

function readResources(fd: number, fileSize: number): PckResource[] {
  const pck = locate(fd, fileSize)
  const header = pck && readAt(fd, pck.start, HEADER_BYTES)
  if (!pck || !header || header.readUInt32LE(4) < MIN_VERSION) return []
  const flags = header.readUInt32LE(20)
  if (flags & FLAG_DIR_ENCRYPTED) return []
  const base = pck.start + (flags & FLAG_REL_FILEBASE ? Number(header.readBigUInt64LE(24)) : 0)
  const directoryStart = pck.start + Number(header.readBigUInt64LE(32))
  const directorySize = pck.end - directoryStart
  if (directorySize < 4 || directorySize > MAX_DIRECTORY_BYTES) return []
  const directory = readAt(fd, directoryStart, directorySize)
  if (!directory) return []

  const resources: PckResource[] = []
  let at = 4
  for (let left = directory.readUInt32LE(0); left > 0; left -= 1) {
    at += 4 + directory.readUInt32LE(at)
    const offset = base + Number(directory.readBigUInt64LE(at))
    const size = Number(directory.readBigUInt64LE(at + 8))
    const md5 = directory.toString('hex', at + 16, at + 32)
    const encrypted = directory.readUInt32LE(at + 32) & FILE_FLAG_ENCRYPTED
    if (!encrypted && size > 0 && offset + size <= directoryStart) {
      resources.push({ md5, offset, size })
    }
    at += 36
  }
  return resources
}

/**
 * The resources a `.pck` lists, alone or embedded in the game's executable (Linux up to v0.1.0);
 * none when the file is missing, damaged or in a format this launcher does not know (ADR 0056).
 */
export function readPckResources(filePath: string): PckResource[] {
  let fd: number
  try {
    fd = fs.openSync(filePath, 'r')
  } catch {
    return []
  }
  try {
    return readResources(fd, fs.fstatSync(fd).size)
  } catch {
    // Read past the end: a damaged directory
    return []
  } finally {
    fs.closeSync(fd)
  }
}
