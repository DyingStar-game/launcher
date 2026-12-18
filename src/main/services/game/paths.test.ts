import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

const dataDir = vi.hoisted(() => ({ path: '' }))
vi.mock('electron', () => ({ app: { getPath: () => dataDir.path } }))

import { GAME_EXECUTABLES } from '../../config/constants'
import { readGameFiles, writeGameFiles } from '../download/gameFiles'
import { getGameRoot, holdsOtherUniverse, isGameInstalledAtPath, moveTestingGame } from './paths'

let installPath: string
const shared = (): string => path.join(installPath, 'DyingStar')
const testing = (): string => path.join(installPath, 'DyingStar-Testing')

/** Puts a game of this version in a folder, with a screenshot of the player's. */
function gameIn(folder: string, version: string): void {
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, 'version.json'), JSON.stringify({ version }))
  fs.writeFileSync(path.join(folder, GAME_EXECUTABLES[process.platform]!), 'game')
  fs.writeFileSync(path.join(folder, 'shot.png'), 'png')
}

beforeEach(() => {
  installPath = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-paths-'))
  dataDir.path = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-paths-data-'))
})

afterEach(() => {
  fs.rmSync(installPath, { recursive: true, force: true })
  fs.rmSync(dataDir.path, { recursive: true, force: true })
})

describe('game folders (ADR 0053)', () => {
  it('gives each universe its own', () => {
    expect(getGameRoot('universe', installPath)).toBe(shared())
    expect(getGameRoot('universe-testing', installPath)).toBe(testing())
  })

  it("moves an existing testing game to its folder, with the player's files and its list", () => {
    gameIn(shared(), '20261218100500')
    writeGameFiles(shared(), ['version.json'])
    expect(isGameInstalledAtPath('universe', installPath)).toBe(false)

    moveTestingGame(installPath)

    expect(fs.readdirSync(installPath)).toEqual(['DyingStar-Testing'])
    expect(fs.existsSync(path.join(testing(), 'shot.png'))).toBe(true)
    expect(readGameFiles(testing())).toEqual(['version.json'])
    expect(readGameFiles(shared())).toBeNull()
    expect(isGameInstalledAtPath('universe-testing', installPath)).toBe(true)
    expect(holdsOtherUniverse('universe', installPath)).toBe(false)
  })

  it('leaves a Universe game where it is', () => {
    gameIn(shared(), '0.1.0-alpha.1')
    moveTestingGame(installPath)
    expect(fs.readdirSync(installPath)).toEqual(['DyingStar'])
    expect(isGameInstalledAtPath('universe', installPath)).toBe(true)
    expect(isGameInstalledAtPath('universe-testing', installPath)).toBe(false)
  })

  it('keeps testing playable in the shared folder while it cannot be moved', () => {
    gameIn(shared(), '20261218100500')
    expect(getGameRoot('universe-testing', installPath)).toBe(shared())
    expect(isGameInstalledAtPath('universe-testing', installPath)).toBe(true)
    expect(holdsOtherUniverse('universe', installPath)).toBe(true)
    expect(holdsOtherUniverse('universe-testing', installPath)).toBe(false)
  })
})
