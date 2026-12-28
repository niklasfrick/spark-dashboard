import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

/** Names over their values, in as many lines as the panel's width takes.
 *  `spread` has each line take all of it, in columns. */
export function PanelFacts({
  facts,
  spread = false,
}: {
  facts: ReadonlyArray<{ name: string; value: ReactNode }>
  spread?: boolean
}) {
  return (
    <dl className={cn('flex flex-wrap', spread ? 'my-auto flex-1 gap-x-4 gap-y-3' : 'gap-x-5 gap-y-2')}>
      {facts.map(({ name, value }) => (
        <div key={name} className={spread ? 'min-w-max flex-1 border-l border-rule pl-4' : undefined}>
          <dt className="text-xs text-ink-2">{name}</dt>
          <dd className="flex items-center gap-1.5">{value}</dd>
        </div>
      ))}
    </dl>
  )
}
