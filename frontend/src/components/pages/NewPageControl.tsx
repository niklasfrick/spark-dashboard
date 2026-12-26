import { Plus } from 'lucide-react'
import { useState } from 'react'
import { Button, Field, MENU_ROW, Segmented, TextInput } from '@/components/ui/controls'
import { Popover } from '@/components/ui/Popover'
import { newPageName } from '@/lib/dashboard/pages'
import type { DashboardPage } from '@/lib/dashboard/schema'
import { STARTING_LAYOUTS, type StartingLayout } from '@/lib/dashboard/startingLayouts'

interface NewPageControlProps {
  /** The pages there are, for the name a new page gets when none is typed. */
  pages: readonly DashboardPage[]
  /** Nothing can be written on this instance; the standing banner says why. */
  readOnly: boolean
  /** A page write is in flight; a second one would race it. */
  busy: boolean
  /** Makes the page and lands on it. Resolves to whether it was stored. */
  onCreate: (layout: StartingLayout | null, name: string) => Promise<boolean>
  /** The trigger is a labelled row of the mobile menu rather than the bare "+". */
  row?: boolean
}

/** What a page can start from: each starting layout, then nothing. The first is preselected. */
const CHOICES: ReadonlyArray<{ value: string; label: string; layout: StartingLayout | null }> = [
  ...STARTING_LAYOUTS.map((layout) => ({
    value: layout.name,
    label: `${layout.name} layout`,
    layout,
  })),
  { value: '', label: 'Empty page', layout: null },
]

/**
 * The "+" after the last tab, and the small dialog it opens to make a page.
 *
 * A page is **written when it is made**, unlike a layout change. A drag is one
 * of hundreds of intermediate positions and needs a session to hold it;
 * "create a page" is already the deliberate, named request that a save button
 * would only ask the operator to repeat.
 *
 * The dialog asks for a name because the page's URL id is derived from it once,
 * at birth (`lib/dashboard/pages`): a page named here keeps a readable address
 * for life, while one renamed later keeps its automatic id. The name is
 * optional and Standard is preselected, so Enter alone still makes a page.
 */
export function NewPageControl({ pages, readOnly, busy, onCreate, row = false }: NewPageControlProps) {
  return (
    <Popover
      label="New page"
      width={280}
      trigger={(props) =>
        row ? (
          <button type="button" {...props} className={MENU_ROW}>
            <Plus aria-hidden />
            Add page
          </button>
        ) : (
          <Button {...props} kind="quiet" square aria-label="Add page" title="Add page">
            <Plus aria-hidden />
          </Button>
        )
      }
    >
      {(close) => (
        <NewPageForm
          pages={pages}
          readOnly={readOnly}
          busy={busy}
          onCreate={async (layout, name) => {
            if (await onCreate(layout, name)) close()
          }}
        />
      )}
    </Popover>
  )
}

/**
 * A form, so Enter in the name field creates the page. Its state starts over
 * each time the dialog opens, because the dialog unmounts when it closes.
 */
function NewPageForm({
  pages,
  readOnly,
  busy,
  onCreate,
}: Pick<NewPageControlProps, 'pages' | 'readOnly' | 'busy'> & {
  onCreate: (layout: StartingLayout | null, name: string) => Promise<void>
}) {
  const [name, setName] = useState('')
  const [chosen, setChosen] = useState(CHOICES[0])

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        if (!readOnly && !busy) void onCreate(chosen.layout, name)
      }}
      className="flex flex-col gap-3"
    >
      <h2 className="text-lg font-bold">New page</h2>

      {readOnly && <p>This dashboard is read-only, so pages cannot be added.</p>}

      <Field label="Name">
        <TextInput
          value={name}
          // The name it gets when none is typed, which is also what its
          // address is made from.
          placeholder={newPageName(pages, chosen.layout)}
          disabled={readOnly}
          autoFocus
          onChange={(event) => setName(event.target.value)}
        />
      </Field>

      <Segmented
        label="Start from"
        value={chosen.value}
        options={CHOICES}
        disabled={readOnly}
        onChange={(value) => setChosen(CHOICES.find((choice) => choice.value === value)!)}
      />

      <Button type="submit" kind="primary" disabled={readOnly || busy}>
        Create page
      </Button>
    </form>
  )
}
