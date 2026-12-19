import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'crypto'
import * as fs from 'fs'
import * as http from 'http'
import * as os from 'os'
import * as path from 'path'
import type { AddressInfo } from 'net'
import type { BrowserWindow } from 'electron'

vi.mock('./archiveSource', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./archiveSource')>()),
  resolveArchiveSource: vi.fn()
}))
vi.mock('../../config/constants', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../config/constants')>()
  return { ...actual, DOWNLOAD_RECONNECT: { ...actual.DOWNLOAD_RECONNECT, retryDelayMs: 1 } }
})
const disk = vi.hoisted(() => ({ free: Number.MAX_SAFE_INTEGER }))
vi.mock('./disk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./disk')>()),
  freeBytes: async () => disk.free
}))

import { resolveArchiveSource, type ArchiveSource } from './archiveSource'
import {
  archivePath,
  findPendingDownload,
  partPath,
  readDownloadState,
  writeDownloadState
} from './partial'
import { downloadZip } from './zipFetch'

const ENV = 'universe'
const sha256 = (data: Buffer): string => createHash('sha256').update(data).digest('hex')
// Three parts, the last one shorter, starting like a ZIP
const PARTS = [
  Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(3996, 1)]),
  Buffer.alloc(4000, 2),
  Buffer.alloc(1500, 3)
]
const ARCHIVE = Buffer.concat(PARTS)

let server: http.Server
let destPath: string
let source: ArchiveSource
let requests: string[]
/** What the server sends instead of a part, once per entry. */
let wrong: Map<number, Buffer[]>
/** Part the server sends half of, then nothing. */
let stallsAt: number | null
const send = vi.fn()
const win = { isDestroyed: () => false, webContents: { send } } as unknown as BrowserWindow

const download = (signal = new AbortController().signal): Promise<string> =>
  downloadZip(ENV, destPath, win, signal)
const steps = (): string[] =>
  send.mock.calls.map(([, , , label]) => label.key).filter((key, i, all) => key !== all[i - 1])

beforeEach(async () => {
  requests = []
  wrong = new Map()
  stallsAt = null
  disk.free = Number.MAX_SAFE_INTEGER
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  destPath = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-parts-'))
  server = http.createServer((req, res) => {
    const index = Number(req.url!.slice(1))
    const start = Number(req.headers.range?.match(/^bytes=(\d+)-$/)?.[1] ?? 0)
    requests.push(start > 0 ? `${index}@${start}` : `${index}`)
    const whole = wrong.get(index)?.shift() ?? PARTS[index]
    const body = whole.subarray(start)
    res.writeHead(start > 0 ? 206 : 200, {
      'Content-Length': String(body.length),
      ...(start > 0
        ? { 'Content-Range': `bytes ${start}-${whole.length - 1}/${whole.length}` }
        : {})
    })
    if (stallsAt === index) res.write(body.subarray(0, body.length / 2))
    else res.end(body)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  source = {
    version: '1.0.0',
    size: ARCHIVE.length,
    sha256: sha256(ARCHIVE),
    parts: PARTS.map((part, i) => ({
      url: `http://127.0.0.1:${port}/${i}`,
      size: part.length,
      sha256: sha256(part)
    }))
  }
  vi.mocked(resolveArchiveSource).mockImplementation(async () => structuredClone(source))
})

afterEach(async () => {
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
  fs.rmSync(destPath, { recursive: true, force: true })
  vi.restoreAllMocks()
  send.mockReset()
})

/** Pauses the download once the server is stuck in the middle of a part. */
async function pauseIn(index: number): Promise<void> {
  stallsAt = index
  const controller = new AbortController()
  const running = download(controller.signal)
  await vi.waitFor(() => {
    if (fs.statSync(partPath(ENV, destPath, index)).size === 0) throw new Error('nothing yet')
  })
  controller.abort('paused')
  await expect(running).rejects.toBeDefined()
  stallsAt = null
}

describe('downloadZip, in parts (ADR 0054)', () => {
  it('downloads each part, checks it, and puts them together', async () => {
    const zip = await download()
    expect(fs.readFileSync(zip).equals(ARCHIVE)).toBe(true)
    expect(requests).toEqual(['0', '1', '2'])
    expect(fs.readdirSync(destPath).sort()).toEqual([
      '__game_download.universe.json',
      '__game_download.universe.zip'
    ])
    expect(steps().slice(-3)).toEqual(['verifying', 'assembling', 'verifying'])
    // The progress counts the whole archive, not each part
    const downloads = send.mock.calls
      .map(([, , , label]) => label)
      .filter((label) => label.key === 'downloading')
    expect(downloads.every((label) => label.total === ARCHIVE.length)).toBe(true)
    expect(downloads.at(-1)).toMatchObject({ downloaded: ARCHIVE.length })
  })

  it('does not put together, nor check twice, an archive in one part', async () => {
    source = {
      ...source,
      size: PARTS[0].length,
      sha256: sha256(PARTS[0]),
      parts: [source.parts[0]]
    }
    const zip = await download()
    expect(fs.readFileSync(zip).equals(PARTS[0])).toBe(true)
    expect(steps()).toEqual(['connecting', 'downloading', 'verifying'])
  })

  it.each([
    ['damaged', Buffer.alloc(4000, 9)],
    ['too short', Buffer.alloc(100, 2)]
  ])('downloads a %s part again, alone', async (_case, bad) => {
    wrong.set(1, [bad])
    const zip = await download()
    expect(fs.readFileSync(zip).equals(ARCHIVE)).toBe(true)
    expect(requests).toEqual(['0', '1', '1', '2'])
  })

  it('gives up on a part always wrong, keeping the ones before it', async () => {
    const bad = Buffer.alloc(4000, 9)
    wrong.set(1, [bad, bad, bad])
    await expect(download()).rejects.toThrow('Corrupted download')
    expect(requests).toEqual(['0', '1', '1', '1'])
    expect(findPendingDownload(ENV, destPath)).toMatchObject({
      downloaded: 4000,
      total: ARCHIVE.length
    })
  })

  it('resumes in the middle of a part, GitHub not answering', async () => {
    await pauseIn(1)
    expect(findPendingDownload(ENV, destPath)).toMatchObject({ downloaded: 6000 })

    vi.mocked(resolveArchiveSource).mockRejectedValue(new Error('rate limited'))
    const zip = await download()
    expect(fs.readFileSync(zip).equals(ARCHIVE)).toBe(true)
    expect(requests).toEqual(['0', '1', '1@2000', '2'])
  })

  it('starts over when another version was released since', async () => {
    await pauseIn(1)
    requests = []
    source.version = '1.0.1'
    await download()
    expect(requests).toEqual(['0', '1', '2'])
  })

  it('finishes putting the parts together after a stop in the middle of one', async () => {
    // Part 0 is the archive, half of part 1 appended
    fs.writeFileSync(archivePath(ENV, destPath), Buffer.concat([PARTS[0], PARTS[1].subarray(0, 9)]))
    fs.writeFileSync(partPath(ENV, destPath, 1), PARTS[1])
    fs.writeFileSync(partPath(ENV, destPath, 2), PARTS[2])
    writeDownloadState(ENV, destPath, {
      source,
      verified: 3,
      joined: 1,
      ready: false,
      validator: null
    })
    expect(findPendingDownload(ENV, destPath)).toMatchObject({ downloaded: ARCHIVE.length })
    const zip = await download()
    expect(fs.readFileSync(zip).equals(ARCHIVE)).toBe(true)
    expect(requests).toEqual([])
  })

  it('downloads again when the files kept are not what was recorded', async () => {
    writeDownloadState(ENV, destPath, {
      source,
      verified: 2,
      joined: 1,
      ready: false,
      validator: null
    })
    const zip = await download()
    expect(fs.readFileSync(zip).equals(ARCHIVE)).toBe(true)
    expect(requests).toEqual(['0', '1', '2'])
  })

  it('removes an archive whose parts are right but not the whole', async () => {
    source.sha256 = sha256(Buffer.from('another'))
    await expect(download()).rejects.toThrow('Corrupted archive')
    expect(fs.readdirSync(destPath)).toEqual([])
  })

  it('goes straight to the archive once it is ready', async () => {
    await download()
    requests = []
    send.mockReset()
    await download()
    expect(requests).toEqual([])
    expect(steps()).toEqual(['connecting'])
  })

  it('asks for the room of the biggest part to append too', async () => {
    disk.free = ARCHIVE.length + 4000 - 1
    await expect(download()).rejects.toMatchObject({
      needed: ARCHIVE.length + 4000,
      available: disk.free
    })
    expect(readDownloadState(ENV, destPath)?.verified).toBe(0)
  })
})
