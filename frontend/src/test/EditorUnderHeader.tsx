import '@/index.css'
import { useState, type ComponentProps } from 'react'
import { GridPageEditor } from '@/components/grid/GridPageEditor'

/**
 * The editor below the header it draws its controls into, as the app lays the
 * two out, for the specs that run in a real browser. It fills its parent.
 */
export function EditorUnderHeader(props: Omit<ComponentProps<typeof GridPageEditor>, 'controls'>) {
  const [controls, setControls] = useState<HTMLElement | null>(null)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <header ref={setControls} className="flex min-h-12 items-center gap-2" />
      <main style={{ flex: '1 0 0', minHeight: 0 }}>
        <GridPageEditor {...props} controls={controls} />
      </main>
    </div>
  )
}
