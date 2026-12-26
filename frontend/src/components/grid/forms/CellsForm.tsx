import type { SeriesReading } from '@/lib/dashboard/readings'
import { cellGrid } from '../panels/mode'
import { readingText, shareOfScale, type ValueFormProps } from './figure'

/** From this cell on, its value fits inside. */
const VALUE_FROM = { width: 30, height: 20 }
/** And above it the name. */
const NAME_FROM = { width: 44, height: 36 }

/** Many alike things now: one cell each, darker by day and lighter by night the
 *  higher it reads. */
export function CellsForm({ readings, size }: ValueFormProps) {
  const { columns, rows } = cellGrid(readings.length, size, { width: 3, height: 2 }) ?? {
    columns: Math.ceil(Math.sqrt(readings.length)),
    rows: Math.ceil(Math.sqrt(readings.length)),
  }
  const width = size.width / columns
  const height = size.height / rows
  const holds = (least: typeof VALUE_FROM) => width >= least.width && height >= least.height

  return (
    <ul
      className="grid h-full gap-px"
      style={{
        gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
        gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))`,
      }}
    >
      {readings.map((reading) => (
        <Cell
          key={reading.id}
          reading={reading}
          valued={holds(VALUE_FROM)}
          named={holds(NAME_FROM)}
        />
      ))}
    </ul>
  )
}

function Cell({
  reading,
  valued,
  named,
}: {
  reading: SeriesReading
  valued: boolean
  named: boolean
}) {
  const { value, unit } = readingText(reading)
  const share = reading.now.state === 'value' ? shareOfScale(reading.now.value, reading) : 0
  const step = Math.min(5, Math.floor(share * 5) + 1)
  return (
    <li
      title={`${reading.label}: ${value} ${unit}`}
      className="flex min-w-0 flex-col items-center justify-center overflow-hidden text-xs tabular-nums"
      style={{ background: `var(--heat-${step})`, color: `var(--on-heat-${step})` }}
    >
      <span className={named ? 'truncate' : 'sr-only'}>{reading.label}</span>
      {valued ? <b>{value}</b> : <span className="sr-only">{`${value} ${unit}`}</span>}
    </li>
  )
}
