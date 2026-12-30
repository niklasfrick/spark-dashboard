import type { ReactNode } from 'react'

/** What stands in the place of a page there is nothing to show of. */
export function PageMessage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="grid h-full place-content-center gap-2 p-4 text-center">
      <h2 className="text-lg font-bold">{title}</h2>
      {children}
    </div>
  )
}
