import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { PanelFrameContext } from '../panelFrame'
import { PanelTable, type Column } from './PanelTable'

interface Row {
  name: string
  rate: number | null
}

const COLUMNS: Column<Row>[] = [
  { head: 'Engine', cell: ({ name }) => name, fill: true },
  { head: 'Decode', cell: ({ rate }) => rate, numeric: true },
  { head: 'Queued', cell: () => 0, numeric: true, from: 400 },
]

const ROWS: Row[] = [
  { name: 'alpha', rate: 12 },
  { name: 'beta', rate: null },
]

function cellsAt(width: number, height: number): string[][] {
  render(
    <PanelFrameContext value={{ size: { width, height }, report: () => {} }}>
      <PanelTable
        label="Engines"
        columns={COLUMNS}
        rows={ROWS}
        rowKey={({ name }) => name}
        rowNote={({ rate }) => (rate === null ? 'Not reported' : null)}
      />
    </PanelFrameContext>,
  )
  return within(screen.getByRole('group', { name: 'Engines' }))
    .getAllByRole('row')
    .map((row) => [...row.children].map((cell) => cell.textContent ?? ''))
}

describe('PanelTable', () => {
  it('drops the columns its width has no room for, and says a missing row once', () => {
    expect(cellsAt(600, 300)).toEqual([
      ['Engine', 'Decode', 'Queued'],
      ['alpha', '12', '0'],
      ['beta', 'Not reported'],
    ])
  })

  it('keeps the column that says what a row is in a narrow panel', () => {
    expect(cellsAt(300, 300)).toEqual([
      ['Engine', 'Decode'],
      ['alpha', '12'],
      ['beta', 'Not reported'],
    ])
  })
})
