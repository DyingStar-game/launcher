import { describe, expect, it } from 'vitest'
import { render, screen } from '../../test/render'
import { Button } from './button'
import { ButtonGroup, ButtonGroupSeparator } from './button-group'

describe('ButtonGroup', () => {
  it('groups its buttons, a separator between them', () => {
    render(
      <ButtonGroup aria-label="Launch">
        <Button>Play</Button>
        <ButtonGroupSeparator />
        <Button>VR</Button>
      </ButtonGroup>
    )
    const group = screen.getByRole('group', { name: 'Launch' })
    expect(group).toHaveAttribute('data-slot', 'button-group')
    expect(group).toContainElement(screen.getByRole('button', { name: 'Play' }))
    expect(group).toContainElement(screen.getByRole('button', { name: 'VR' }))
    expect(group.querySelector('[data-slot=button-group-separator]')).toHaveAttribute(
      'data-orientation',
      'vertical'
    )
  })
})
