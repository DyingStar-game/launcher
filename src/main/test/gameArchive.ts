import { createHash } from 'crypto'
import { constants, crc32, deflateRawSync, gzipSync } from 'zlib'
import type { GameIndex } from '@shared/schemas/gameIndex'

export type Files = Record<string, Buffer>
type Piece = { data: Buffer; resource?: Buffer }

const hash = (kind: string, data: Buffer): string => createHash(kind).update(data).digest('hex')
const padded = (data: Buffer): Buffer => Buffer.concat([data, Buffer.alloc(-data.length & 15)])

/** The pieces of a `.pck` as Godot 4.8 writes it: header, resources and their padding, directory. */
function pckPieces(resources: Files, format = 4): Piece[] {
  const header = Buffer.alloc(112)
  const names = Object.keys(resources)
  const directory = [Buffer.alloc(4)]
  directory[0].writeUInt32LE(names.length)
  let offset = 0
  const pieces: Piece[] = names.map((name) => {
    const resource = resources[name]
    const path = Buffer.alloc((name.length + 3) & ~3)
    path.write(name)
    const entry = Buffer.alloc(4 + path.length + 36)
    entry.writeUInt32LE(path.length)
    path.copy(entry, 4)
    entry.writeBigUInt64LE(BigInt(offset), 4 + path.length)
    entry.writeBigUInt64LE(BigInt(resource.length), 12 + path.length)
    entry.write(hash('md5', resource), 20 + path.length, 'hex')
    directory.push(entry)
    const data = padded(resource)
    offset += data.length
    return { data, resource }
  })
  header.write('GDPC')
  for (const [i, value] of [format, 4, 8, 0, 2].entries()) header.writeUInt32LE(value, 4 + i * 4)
  header.writeBigUInt64LE(BigInt(header.length), 24)
  header.writeBigUInt64LE(BigInt(header.length + offset), 32)
  return [{ data: header }, ...pieces, { data: Buffer.concat(directory) }]
}

const join = (pieces: Piece[]): Buffer => Buffer.concat(pieces.map(({ data }) => data))

/** A `.pck` holding resources. */
export const pckOf = (resources: Files, format?: number): Buffer =>
  join(pckPieces(resources, format))

/** An executable with a `.pck` at its end, as the Linux game was up to v0.1.0. */
export function withEmbeddedPck(executable: Buffer, resources: Files): Buffer {
  const pck = pckOf(resources)
  const trailer = Buffer.alloc(12)
  trailer.writeBigUInt64LE(BigInt(pck.length))
  trailer.write('GDPC', 8)
  return Buffer.concat([executable, pck, trailer])
}

/** A game version as the game's `tools/ci/pack_build.py` publishes it: its files, archive, index. */
export function gameArchive(
  version: string,
  resources: Files,
  others: Files = {}
): { files: Files; zip: Buffer; index: Buffer } {
  const contents: Record<string, Piece[]> = {
    'DyingStar.pck': pckPieces(resources),
    ...Object.fromEntries(Object.entries(others).map(([name, data]) => [name, [{ data }]])),
    'version.json': [{ data: Buffer.from(JSON.stringify({ version, releaseDate: '2027-01-01' })) }]
  }
  const body: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  const add = (data: Buffer): void => {
    body.push(data)
    offset += data.length
  }
  const files: GameIndex['files'] = []
  for (const [path, pieces] of Object.entries(contents)) {
    const data = join(pieces)
    const packed = pieces.map((piece) =>
      deflateRawSync(piece.data, { finishFlush: constants.Z_FULL_FLUSH })
    )
    const packedSize = packed.reduce((sum, { length }) => sum + length, 2)
    const central = Buffer.alloc(46 + path.length)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(8, 10)
    central.writeUInt32LE(crc32(data), 16)
    central.writeUInt32LE(packedSize, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(path.length, 28)
    central.writeUInt32LE(offset, 42)
    central.write(path, 46)
    centrals.push(central)
    const local = Buffer.alloc(30 + path.length)
    local.writeUInt32LE(0x04034b50, 0)
    central.copy(local, 4, 6, 30)
    local.write(path, 30)
    add(local)
    const segments = pieces.map((piece, i): GameIndex['files'][number]['segments'][number] => {
      const start = offset
      add(packed[i])
      const sha256 = hash('sha256', piece.data)
      const { resource } = piece
      return resource
        ? [
            piece.data.length,
            sha256,
            start,
            packed[i].length,
            resource.length,
            hash('md5', resource)
          ]
        : [piece.data.length, sha256, start, packed[i].length]
    })
    add(Buffer.from([3, 0]))
    files.push({ path, size: data.length, sha256: hash('sha256', data), segments })
  }
  const directory = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(centrals.length, 8)
  end.writeUInt16LE(centrals.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  const zip = Buffer.concat([...body, directory, end])
  const index: GameIndex = {
    format: 1,
    version,
    archive: { size: zip.length, sha256: hash('sha256', zip) },
    files
  }
  return {
    files: Object.fromEntries(
      Object.entries(contents).map(([path, pieces]) => [path, join(pieces)])
    ),
    zip,
    index: gzipSync(JSON.stringify(index))
  }
}
