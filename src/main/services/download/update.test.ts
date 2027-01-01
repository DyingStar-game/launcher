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
  return {
    ...actual,
    DOWNLOAD_RECONNECT: { ...actual.DOWNLOAD_RECONNECT, retryDelayMs: 1 },
    PARTIAL_UPDATE: { ...actual.PARTIAL_UPDATE, maxGapBytes: 200 }
  }
})
const dataDir = vi.hoisted(() => ({ path: '' }))
vi.mock('electron', () => ({ app: { getPath: () => dataDir.path } }))
vi.mock('../game/processWatch', () => ({ isGameRunning: () => false }))
const disk = vi.hoisted(() => ({ free: [] as number[] }))
vi.mock('./disk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./disk')>()),
  freeBytes: async () => disk.free.shift() ?? Number.MAX_SAFE_INTEGER
}))

import { GAME_EXECUTABLES } from '../../config/constants'
import { gameArchive, withEmbeddedPck, type Files } from '../../test/gameArchive'
import { resolveArchiveSource, type ArchiveSource } from './archiveSource'
import { writeGameFiles } from './gameFiles'
import { cancelInstall, downloadAndInstall, pauseInstall } from './install'
import { findPendingDownload } from './update'

const ENV = 'universe'
const sha256 = (data: Buffer): string => createHash('sha256').update(data).digest('hex')
/** Bytes that do not compress, the same for the same seed. */
function noise(seed: string, size: number): Buffer {
  const blocks: Buffer[] = []
  for (let i = 0; i * 32 < size; i += 1) {
    blocks.push(createHash('sha256').update(`${seed}${i}`).digest())
  }
  return Buffer.concat(blocks).subarray(0, size)
}

const BIG = noise('big', 60_000)
const RESOURCES: Files = {
  'a/first.ctex': noise('first', 5_001),
  'a/big.ctex': BIG,
  'b/script.gdc': Buffer.from('func _ready '.repeat(200)),
  'b/last.scn': noise('last', 7_003)
}
const OTHERS: Files = { 'game.dll': noise('dll', 3_000), 'lib/voice.so': noise('voice', 4_000) }
const V1 = gameArchive('1.0.0', RESOURCES, { ...OTHERS, 'old.txt': Buffer.from('dropped') })
const V2 = gameArchive(
  '2.0.0',
  { ...RESOURCES, 'b/script.gdc': Buffer.from('func _exit '.repeat(200)) },
  OTHERS
)
const V3 = gameArchive(
  '3.0.0',
  { ...RESOURCES, 'b/last.scn': noise('last3', 7_100), 'c/new.res': noise('new', 900) },
  { ...OTHERS, 'game.dll': noise('dll3', 3_100) }
)

let server: http.Server
let base: string
let installPath: string
let root: string
/** What the server holds, by URL path. */
let served: Record<string, Buffer>
/** Ranges asked for, and whole files. */
let requests: string[]
let sent: number
/** Called before each answer; true when it answered itself. */
let onRequest: (req: http.IncomingMessage, res: http.ServerResponse) => boolean
const send = vi.fn()
const win = { isDestroyed: () => false, webContents: { send } } as unknown as BrowserWindow

/** Publishes a version as the testing server does: the archive, and its index beside it. */
function publish({ zip, index }: typeof V1): void {
  served['/game.zip'] = zip
  served['/game.zip.index.json.gz'] = index
}

/** Publishes a version as a GitHub release: parts, and checksums for all. */
function publishParts({ zip, index }: typeof V1, partSize: number): void {
  const parts: ArchiveSource['parts'] = []
  for (let at = 0; at < zip.length; at += partSize) {
    const part = zip.subarray(at, at + partSize)
    const name = `/part${parts.length}`
    served[name] = part
    parts.push({ url: `${base}${name}`, size: part.length, sha256: sha256(part) })
  }
  served['/index'] = index
  vi.mocked(resolveArchiveSource).mockResolvedValue({
    version: '9.0.0',
    size: zip.length,
    sha256: sha256(zip),
    parts,
    index: { url: `${base}/index`, sha256: sha256(index) }
  })
}

function installGame(files: Files): void {
  for (const [name, data] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true })
    fs.writeFileSync(path.join(root, name), data)
  }
  writeGameFiles(root, Object.keys(files))
}

/** Every file of the game folder. */
function installed(): Files {
  const names = fs.readdirSync(root, { recursive: true, encoding: 'utf8' })
  return Object.fromEntries(
    names
      .filter((name) => fs.statSync(path.join(root, name)).isFile())
      .map((name) => [name.replaceAll('\\', '/'), fs.readFileSync(path.join(root, name))])
  )
}

/** Files left in the install folder beside the game. */
const leftovers = (): string[] => fs.readdirSync(installPath).filter((name) => name !== 'DyingStar')
const isWhole = (): boolean => requests.includes('/game.zip')
const update = (): ReturnType<typeof downloadAndInstall> =>
  downloadAndInstall(ENV, installPath, win)

beforeEach(async () => {
  served = {}
  requests = []
  sent = 0
  onRequest = () => false
  disk.free = []
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  installPath = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-update-'))
  dataDir.path = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-launcher-data-'))
  root = path.join(installPath, 'DyingStar')
  server = http.createServer((req, res) => {
    const range = req.headers.range?.match(/^bytes=(\d+)-(\d*)$/)
    requests.push(range ? `${req.url}@${range[1]}-${range[2]}` : req.url!)
    if (onRequest(req, res)) return
    const file = served[req.url!]
    if (!file) return void res.writeHead(404).end()
    const etag = `"${sha256(file).slice(0, 8)}"`
    const changed = req.headers['if-range'] !== undefined && req.headers['if-range'] !== etag
    if (!range || changed) {
      res.writeHead(200, { ETag: etag, 'Content-Length': String(file.length) }).end(file)
      return
    }
    const start = Number(range[1])
    const body = file.subarray(start, range[2] ? Number(range[2]) + 1 : undefined)
    sent += body.length
    res.writeHead(206, {
      ETag: etag,
      'Content-Length': String(body.length),
      'Content-Range': `bytes ${start}-${start + body.length - 1}/${file.length}`
    })
    res.end(body)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  vi.mocked(resolveArchiveSource).mockResolvedValue({
    version: null,
    size: 0,
    sha256: null,
    parts: [{ url: `${base}/game.zip`, size: 0, sha256: null }],
    index: { url: `${base}/game.zip.index.json.gz`, sha256: null }
  })
})

afterEach(() => {
  server.closeAllConnections()
  server.close()
  fs.rmSync(installPath, { recursive: true, force: true })
  fs.rmSync(dataDir.path, { recursive: true, force: true })
  vi.restoreAllMocks()
  send.mockReset()
})

describe('partial game update', () => {
  it('downloads what changed only, and gives the exact files of the new version', async () => {
    installGame(V1.files)
    fs.mkdirSync(path.join(root, 'screenshots'))
    fs.writeFileSync(path.join(root, 'screenshots', 'mine.png'), 'player')
    publish(V2)
    expect(await update()).toMatchObject({ status: 'installed', version: '2.0.0' })
    expect(installed()).toEqual({ ...V2.files, 'screenshots/mine.png': Buffer.from('player') })
    expect(isWhole()).toBe(false)
    expect(sent).toBeLessThan(1_500)
    expect(leftovers()).toEqual([])
  })

  it('goes from any version to the last one in one step', async () => {
    installGame(V1.files)
    publish(V3)
    expect(await update()).toMatchObject({ version: '3.0.0' })
    expect(installed()).toEqual(V3.files)
    expect(isWhole()).toBe(false)
    expect(sent).toBeLessThan(13_000)
  })

  it('takes the resources out of an executable that holds its .pck', async () => {
    const executable = GAME_EXECUTABLES[process.platform]!
    const next = gameArchive('2.0.0', RESOURCES, { ...OTHERS, [executable]: noise('exe', 2_000) })
    installGame({
      ...OTHERS,
      [executable]: withEmbeddedPck(noise('exe', 2_000), RESOURCES),
      'version.json': V1.files['version.json']
    })
    publish(next)
    expect(await update()).toMatchObject({ version: '2.0.0' })
    expect(installed()).toEqual(next.files)
    expect(sent).toBeLessThan(5_000)
  })

  it('reads ranges that go over the end of a part', async () => {
    installGame(V1.files)
    publishParts(V3, 1_700)
    expect(await update()).toMatchObject({ version: '3.0.0' })
    expect(installed()).toEqual(V3.files)
    expect(sent).toBeLessThan(13_000)
  })

  it('downloads again what the installed game has damaged', async () => {
    const damaged = Buffer.from(V1.files['DyingStar.pck'])
    damaged[damaged.indexOf(RESOURCES['a/first.ctex']) + 9] ^= 1
    installGame({ ...V1.files, 'DyingStar.pck': damaged })
    publish(V2)
    expect(await update()).toMatchObject({ version: '2.0.0' })
    expect(installed()).toEqual(V2.files)
    expect(isWhole()).toBe(false)
  })

  it('pauses, shows as pending, and resumes where it was', async () => {
    installGame(V1.files)
    publish(V3)
    let stoppedAt = 0
    onRequest = (req, res) => {
      const [start, last] = (req.headers.range?.match(/\d+/g) ?? []).map(Number)
      // In the middle of the first large range
      if (stoppedAt > 0 || !(last - start > 1_000)) return false
      stoppedAt = start + 500
      res.writeHead(206, { 'Content-Range': `bytes ${start}-` })
      res.write(V3.zip.subarray(start, start + 500))
      setTimeout(() => pauseInstall(ENV), 40)
      return true
    }
    expect(await update()).toEqual({ status: 'paused' })
    expect(installed()).toEqual(V1.files)
    const { downloaded, total } = findPendingDownload(ENV, installPath)!
    expect(downloaded).toBeGreaterThanOrEqual(500)
    expect(downloaded).toBeLessThan(total)

    const before = requests.length
    expect(await update()).toMatchObject({ status: 'installed', version: '3.0.0' })
    const resumed = requests.slice(before).find((request) => request.includes('@'))
    expect(resumed).toContain(`@${stoppedAt}-`)
    expect(installed()).toEqual(V3.files)
  })

  it('leaves nothing behind when cancelled', async () => {
    installGame(V1.files)
    publish(V3)
    onRequest = (req) => {
      if (!req.headers.range) return false
      setTimeout(() => cancelInstall(ENV, installPath), 10)
      return true
    }
    expect(await update()).toEqual({ status: 'cancelled' })
    expect(leftovers()).toEqual([])
    expect(installed()).toEqual(V1.files)
  })

  it('goes on over a new connection when one drops', async () => {
    installGame(V1.files)
    publish(V3)
    let drops = 2
    onRequest = (req, res) => {
      if (!req.headers.range || drops === 0) return false
      drops -= 1
      const start = Number(req.headers.range.match(/\d+/)![0])
      res.writeHead(206, { 'Content-Range': `bytes ${start}-`, 'Content-Length': '900' })
      res.write(V3.zip.subarray(start, start + 300), () => res.destroy())
      return true
    }
    expect(await update()).toMatchObject({ version: '3.0.0' })
    expect(installed()).toEqual(V3.files)
    expect(isWhole()).toBe(false)
  })

  it('follows an archive replaced on the server, keeping what still serves', async () => {
    installGame(V1.files)
    publish(V2)
    let replaced = false
    onRequest = (req) => {
      if (req.headers.range && !replaced) {
        replaced = true
        // The index was V2's: its ranges now fall in the middle of V3
        publish(V3)
      }
      return false
    }
    expect(await update()).toMatchObject({ version: '3.0.0' })
    expect(installed()).toEqual(V3.files)
    expect(isWhole()).toBe(false)
  })

  it('keeps an update paused on one version for the next one', async () => {
    installGame(V1.files)
    const both = { ...RESOURCES, 'b/last.scn': noise('last3', 7_100) }
    publish(gameArchive('2.5.0', { ...both, 'z/more.res': noise('more', 9_000) }, OTHERS))
    let ranges = 0
    onRequest = (req) => {
      if (!req.headers.range) return false
      ranges += 1
      if (ranges < 2) return false
      setTimeout(() => pauseInstall(ENV), 10)
      return true
    }
    served['/game.zip'] = Buffer.from(served['/game.zip'])
    const first = await update()
    const received = findPendingDownload(ENV, installPath)?.downloaded ?? 0
    onRequest = () => false
    sent = 0
    publish(V3)
    expect(await update()).toMatchObject({ version: '3.0.0' })
    expect(installed()).toEqual(V3.files)
    expect(first).toEqual({ status: 'paused' })
    // The resource both versions share came with the first one
    if (received > 7_100) expect(sent).toBeLessThan(7_100)
  })

  it('fails without downloading everything when the server stops answering', async () => {
    installGame(V1.files)
    publish(V2)
    onRequest = (req) => {
      req.socket.destroy()
      return true
    }
    await expect(update()).rejects.toThrow('Index not read')
    expect(isWhole()).toBe(false)
    expect(installed()).toEqual(V1.files)
  })
})

describe('whole archive instead', () => {
  const expectWhole = async (): Promise<void> => {
    expect(await update()).toMatchObject({ status: 'installed' })
    expect(isWhole()).toBe(true)
    expect(leftovers()).toEqual([])
  }

  it('for a first install', async () => {
    publish(V2)
    await expectWhole()
    expect(installed()).toEqual(V2.files)
  })

  it('without an index, or with one it cannot read', async () => {
    installGame(V1.files)
    publish(V2)
    delete served['/game.zip.index.json.gz']
    await expectWhole()
    expect(installed()).toEqual(V2.files)
    requests = []
    publish(V3)
    served['/game.zip.index.json.gz'] = Buffer.from('not an index')
    await expectWhole()
    expect(installed()).toEqual(V3.files)
  })

  it('when most of the game changed', async () => {
    installGame(V1.files)
    const next = gameArchive('4.0.0', { ...RESOURCES, 'a/big.ctex': noise('other', 60_000) })
    publish(next)
    await expectWhole()
    expect(requests.some((request) => request.includes('@'))).toBe(false)
    expect(installed()).toEqual(next.files)
  })

  it('when the server does not send ranges', async () => {
    installGame(V1.files)
    publish(V2)
    onRequest = (req, res) => {
      if (!req.headers.range) return false
      res.end(V2.zip)
      return true
    }
    await expectWhole()
  })

  it('when the disk has no room to build the new files beside the old ones', async () => {
    installGame(V1.files)
    publish(V2)
    disk.free = [1_000]
    await expectWhole()
    expect(installed()).toEqual(V2.files)
  })

  it('when the index never matches the archive', async () => {
    installGame(V1.files)
    publish(V2)
    served['/game.zip'] = V3.zip
    await expectWhole()
    expect(installed()).toEqual(V3.files)
  })

  it('refuses an index that writes outside the game folder', async () => {
    installGame(V1.files)
    const { zip, index } = gameArchive('6.6.6', RESOURCES, { '../evil.txt': Buffer.from('x') })
    served['/game.zip'] = V2.zip
    served['/game.zip.index.json.gz'] = index
    expect(zip.length).toBeGreaterThan(0)
    await expectWhole()
    expect(fs.existsSync(path.join(installPath, 'evil.txt'))).toBe(false)
  })
})
