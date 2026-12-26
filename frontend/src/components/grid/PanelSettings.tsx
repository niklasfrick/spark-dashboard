import { Trash2 } from 'lucide-react'
import { useState } from 'react'
import { Button, Field, Segmented, Select, TextInput } from '@/components/ui/controls'
import { useLatestSnapshot } from '@/hooks/useMetricsStore'
import { bindingChoices, bindingFromChoice } from '@/lib/dashboard/bindingChoices'
import type { PanelBinding } from '@/lib/dashboard/bindings'
import { defaultPanelTitle, isWindowedType, panelBindingKind } from '@/lib/dashboard/panels'
import type { DashboardPanel } from '@/lib/dashboard/schema'
import { snapshotGpus } from '@/lib/identity'
import { TIME_WINDOWS, TIME_WINDOW_SECONDS, type TimeWindow } from '@/types/events'

/** What an edit session lets the operator change about one panel. */
export interface PanelEdits {
  onRename: (title: string) => void
  onWindowChange: (window: TimeWindow) => void
  onRepoint: (binding: PanelBinding) => void
  onRemove: () => void
}

interface PanelSettingsProps extends PanelEdits {
  panel: DashboardPanel
  onClose: () => void
}

/**
 * What one panel is, as opposed to where it sits: its title, the span its chart
 * covers, and what it is pointed at.
 *
 * It opens beside the panel's gear rather than inside the panel, because a
 * panel can legitimately be one cell tall and a form that size is unusable
 * (`GridPanel` places it). The title field takes focus, since renaming is what
 * the operator most often came for.
 *
 * Removal is offered here as well as by the X on the frame, and either way the
 * edit bar can put the last removed panel back.
 *
 * Only the controls that mean something for this panel are shown: a host-wide
 * panel has nothing to pin, and a log tail has no window to cover. A control
 * that changes nothing is worse than no control at all.
 */
export function PanelSettings({
  panel,
  onRename,
  onWindowChange,
  onRepoint,
  onRemove,
  onClose,
}: PanelSettingsProps) {
  // What the operator is typing, spaces and all. The stored title is trimmed —
  // a blank one means "never renamed" — so a field reading back from it would
  // swallow every space at the moment it was typed. Mounted each time the
  // settings open, so the field starts from the panel's own title.
  const [draft, setDraft] = useState(panel.title ?? '')

  // The held snapshot, frozen with the rest of the page: the targets on offer
  // hold still while the operator is choosing between them.
  const snapshot = useLatestSnapshot()
  const source = bindingChoices(
    panelBindingKind(panel.type),
    panel.binding,
    snapshot ? snapshotGpus(snapshot) : [],
    snapshot?.engines ?? [],
  )

  return (
    <div className="flex flex-col gap-3">
      <Field label="Title">
        <TextInput
          value={draft}
          autoFocus
          // The type's own default, shown as the placeholder: clearing the
          // field is how a panel goes back to it, so it has to be visible.
          placeholder={defaultPanelTitle(panel.type)}
          onChange={(event) => {
            setDraft(event.target.value)
            onRename(event.target.value)
          }}
        />
      </Field>

      {isWindowedType(panel.type) && (
        <Segmented
          label="Time window"
          value={panel.window}
          onChange={onWindowChange}
          options={TIME_WINDOWS.map((window) => ({
            value: window,
            label: `${TIME_WINDOW_SECONDS[window] / 60} min`,
          }))}
        />
      )}

      {source.choices.length > 0 && (
        <Field label="Source">
          <Select
            className="w-full"
            value={source.value}
            onChange={(event) => onRepoint(bindingFromChoice(event.target.value))}
            options={source.choices}
          />
        </Field>
      )}

      <div className="flex items-center justify-between border-t border-rule pt-3">
        <Button kind="quiet" onClick={onRemove} className="-ml-3">
          <Trash2 aria-hidden />
          Remove panel
        </Button>
        <Button onClick={onClose}>Done</Button>
      </div>
    </div>
  )
}
