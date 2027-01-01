import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHash } from 'crypto'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { pckOf, withEmbeddedPck } from '../../test/gameArchive'
import { readPckResources } from './pck'

const RESOURCES = { 'a.res': Buffer.from('first one'), 'dir/b.res': Buffer.alloc(100, 7) }

let filePath: string
beforeEach(() => {
  filePath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ds-pck-')), 'game')
})
afterEach(() => fs.rmSync(path.dirname(filePath), { recursive: true, force: true }))

/** The resources read from a file, as their bytes at the place given, each with its MD5 checked. */
function read(data: Buffer): string[] {
  fs.writeFileSync(filePath, data)
  return readPckResources(filePath).map(({ md5, offset, size }) => {
    const bytes = data.subarray(offset, offset + size)
    expect(createHash('md5').update(bytes).digest('hex')).toBe(md5)
    return bytes.toString('latin1')
  })
}

describe('readPckResources', () => {
  const expected = Object.values(RESOURCES).map((data) => data.toString('latin1'))

  it.each([3, 4])('finds the resources of a .pck of format %i', (format) => {
    expect(read(pckOf(RESOURCES, format))).toEqual(expected)
  })

  it('finds those of a .pck at the end of an executable', () => {
    expect(read(withEmbeddedPck(Buffer.from('\x7fELF program'), RESOURCES))).toEqual(expected)
  })

  it('finds none in a missing, foreign, too old or cut file', () => {
    expect(readPckResources(filePath)).toEqual([])
    expect(read(Buffer.from('MZ'))).toEqual([])
    expect(read(Buffer.alloc(500, 'text'))).toEqual([])
    expect(read(pckOf(RESOURCES, 2))).toEqual([])
    expect(read(pckOf(RESOURCES).subarray(0, -30))).toEqual([])
  })
})
