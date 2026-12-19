import { describe, expect, it } from 'vitest'
import { compareGameBuildIds, compareGameVersions, isGameBuildId } from './gameVersion'

describe('compareGameVersions', () => {
  it('orders releases as semantic versioning does (ADR 0054)', () => {
    const ordered = [
      '0.1.0-alpha.1',
      '0.1.0-alpha.2',
      '0.1.0-alpha.10',
      '0.1.0-beta.1',
      '0.1.0',
      '0.1.1-alpha.1',
      '0.2.0',
      '0.10.0',
      '1.0.0'
    ]
    expect([...ordered].reverse().sort(compareGameVersions)).toEqual(ordered)
    expect([...ordered].reverse().sort(compareGameBuildIds)).toEqual(ordered)
    expect(compareGameVersions('0.1.0', '0.1.0')).toBe(0)
  })

  it('compares testing builds to the minute', () => {
    expect(compareGameVersions('20261218100559', '20261218100500')).toBe(0)
    expect(compareGameVersions('20261218100600', '20261218100500')).toBe(1)
  })
})

describe('isGameBuildId', () => {
  it('tells a testing build from a release', () => {
    expect(isGameBuildId('20261218100500')).toBe(true)
    expect(isGameBuildId('0.1.0-alpha.1')).toBe(false)
  })
})
