import { expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MetricsStoreProvider } from '@/hooks/MetricsStoreProvider'
import { AppHeader } from './AppHeader'

const header = () =>
  render(
    <MetricsStoreProvider>
      <AppHeader status={null} statusDot={null} editing={false} controlsRef={null} />
    </MetricsStoreProvider>,
  )

it('names the product once for a screen reader, which is not told of the mark', () => {
  header()

  expect(screen.getByRole('heading')).toHaveAccessibleName('Spark Dashboard')
  expect(screen.getAllByText('Spark Dashboard')).toHaveLength(1)
  expect(screen.getByRole('heading').querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
})
