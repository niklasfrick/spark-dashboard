import { describe, expect, it } from 'vitest'
import { render } from '@testing-library/react'
import { GridPanel } from '@/components/grid/GridPanel'
import { MetricsStoreProvider } from '@/hooks/MetricsStoreProvider'
import { FOLLOW } from '@/lib/dashboard/bindings'
import { DEFAULT_TIME_WINDOW } from '@/lib/dashboard/schema'

// The gear and the X on a panel frame in edit mode, measured. Their targets are
// sized inline because this project runs no Tailwind build, so what is measured
// here is what the product ships.

describe('the controls on a panel frame', () => {
  it('give the gear and the X 24 px targets, 8 px apart', () => {
    const { getByRole } = render(
      <MetricsStoreProvider>
        <div style={{ width: 400, height: 200 }}>
          <GridPanel
            panel={{
              id: 'power',
              type: 'gpu-power',
              geometry: { x: 0, y: 0, w: 4, h: 3 },
              binding: FOLLOW,
              window: DEFAULT_TIME_WINDOW,
            }}
            editing
            edits={{
              onRename: () => {},
              onWindowChange: () => {},
              onRepoint: () => {},
              onRemove: () => {},
            }}
          />
        </div>
      </MetricsStoreProvider>,
    )

    const gear = getByRole('button', { name: 'Configure GPU Power' }).getBoundingClientRect()
    const remove = getByRole('button', { name: 'Remove GPU Power' }).getBoundingClientRect()

    for (const target of [gear, remove]) {
      expect(target.width).toBeGreaterThanOrEqual(24)
      expect(target.height).toBeGreaterThanOrEqual(24)
    }
    expect(remove.left - gear.right).toBeGreaterThanOrEqual(8)
  })
})
