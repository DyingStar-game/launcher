import { describe, expect, it } from 'vitest'
import userEvent from '@testing-library/user-event'
import type { ServerStatusValue, StatusComponent } from '@shared/types/game'
import { render, screen } from '../../test/render'
import ServerStatusLink from './ServerStatusLink'

/** Every component operational, but those given. */
function components(
  patch: Partial<Record<StatusComponent, ServerStatusValue>> = {}
): Record<StatusComponent, ServerStatusValue> {
  return {
    game: 'online',
    auth: 'online',
    services: 'online',
    voice: 'online',
    chat: 'online',
    ...patch
  }
}

describe('ServerStatusLink', () => {
  it('opens the status page, with the players online', () => {
    render(<ServerStatusLink components={components()} players={2} href="https://status.example" />)
    expect(screen.getByRole('link', { name: 'Available' })).toHaveAttribute(
      'href',
      'https://status.example'
    )
    expect(screen.getByText('· 2 players online')).toBeInTheDocument()
  })

  it('lists the five components with their state, said on hover too', async () => {
    render(<ServerStatusLink components={components({ voice: 'maintenance' })} players={null} />)
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Game server: Operational',
      'Sign-in: Operational',
      'Game services: Operational',
      'Voice chat: Under maintenance',
      'Text chat: Operational'
    ])
    await userEvent.hover(screen.getByText('Voice chat'))
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Under maintenance')
  })

  it('says "player" for a single one, nothing when the number is not known', () => {
    const { rerender } = render(<ServerStatusLink components={components()} players={1} />)
    expect(screen.getByText('· 1 player online')).toBeInTheDocument()
    rerender(<ServerStatusLink components={components()} players={null} />)
    expect(screen.queryByText(/player/)).not.toBeInTheDocument()
  })

  it('is plain text without a status page, unavailable during a game server outage', () => {
    render(<ServerStatusLink components={components({ game: 'offline' })} players={5} />)
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    expect(screen.getByText('Unavailable')).toBeInTheDocument()
    expect(screen.queryByText(/player/)).not.toBeInTheDocument()
  })

  it('is unavailable when the universe cannot be reached', () => {
    render(<ServerStatusLink components={components()} players={null} unreachable />)
    expect(screen.getByText('Unavailable')).toBeInTheDocument()
  })
})
