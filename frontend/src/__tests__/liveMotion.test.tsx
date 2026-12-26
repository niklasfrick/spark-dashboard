import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { LiveMotionContext, useHeldWhileFrozen } from '@/hooks/useLiveMotion'

// What "the dashboard holds still" means for a value on screen. Edit mode is
// what freezes it in the product (#83); here it is driven directly, because the
// point is that any page can hold still and no panel knows what an edit session
// is.

function Motion({ live, children }: { live: boolean; children: ReactNode }) {
  return <LiveMotionContext.Provider value={live}>{children}</LiveMotionContext.Provider>
}

describe('a value held while the dashboard is frozen', () => {
  function Held({ live, value }: { live: boolean; value: string }) {
    return (
      <Motion live={live}>
        <Reader value={value} />
      </Motion>
    )
  }

  function Reader({ value }: { value: string }) {
    return <span>{useHeldWhileFrozen(value)}</span>
  }

  it('keeps what was on screen when motion stopped, then catches up', () => {
    const { rerender } = render(<Held live value="first" />)
    expect(screen.getByText('first')).toBeInTheDocument()

    // Frozen: the panel still re-renders — its geometry moves under the drag —
    // but what it renders is the value it had when the freeze began.
    rerender(<Held live={false} value="first" />)
    rerender(<Held live={false} value="second" />)
    expect(screen.getByText('first')).toBeInTheDocument()

    rerender(<Held live value="second" />)
    expect(screen.getByText('second')).toBeInTheDocument()
  })
})
