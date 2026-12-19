import { describe, expect, it } from 'vitest'
import { render } from '../../test/render'
import ServerStatus from './ServerStatus'

describe('ServerStatus', () => {
  it('pulses in the status colour during a trouble', () => {
    const { container } = render(<ServerStatus status="degraded" />)
    expect(container.querySelector('.animate-ping')).toHaveClass('bg-amber-400')
  })

  it('stays still when all is well', () => {
    const { container } = render(<ServerStatus status="online" />)
    expect(container.querySelector('.animate-ping')).toBeNull()
    expect(container.querySelector('.bg-emerald-400')).not.toBeNull()
  })

  it('stays still when offline', () => {
    const { container } = render(<ServerStatus status="offline" />)
    expect(container.querySelector('.animate-ping')).toBeNull()
    expect(container.querySelector('.bg-red-500')).not.toBeNull()
  })
})
