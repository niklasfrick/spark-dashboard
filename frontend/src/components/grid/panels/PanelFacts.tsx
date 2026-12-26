import type { ReactNode } from 'react'

/** Names over their values, in as many lines as the panel's width takes. */
export function PanelFacts({
  facts,
}: {
  facts: ReadonlyArray<{ name: string; value: ReactNode }>
}) {
  return (
    <dl className="flex flex-wrap gap-x-5 gap-y-2">
      {facts.map(({ name, value }) => (
        <div key={name}>
          <dt className="text-xs text-ink-2">{name}</dt>
          <dd className="flex items-center gap-1.5">{value}</dd>
        </div>
      ))}
    </dl>
  )
}
