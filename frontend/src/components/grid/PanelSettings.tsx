import { useState } from 'react'
import { useLatestSnapshot } from '@/hooks/useMetricsStore'
import {
  bindingChoices,
  bindingFromChoice,
  type BindingChoice,
} from '@/lib/dashboard/bindingChoices'
import type { PanelBinding } from '@/lib/dashboard/bindings'
import { defaultPanelTitle, panelBindingKind, panelUsesWindow } from '@/lib/dashboard/panels'
import type { DashboardPanel } from '@/lib/dashboard/schema'
import { snapshotGpus } from '@/lib/identity'
import { TIME_WINDOWS, type TimeWindow } from '@/types/events'
import { BarButton } from './BarButton'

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
    <div className="flex flex-col gap-2">
      <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
        Panel settings
      </div>

      <Field label="Title">
        <input
          type="text"
          value={draft}
          autoFocus
          // The type's own default, shown as the placeholder: clearing the
          // field is how a panel goes back to it, so it has to be visible.
          placeholder={defaultPanelTitle(panel.type)}
          onChange={(event) => {
            setDraft(event.target.value)
            onRename(event.target.value)
          }}
          className="w-full bg-white/[0.03] border border-white/[0.06] rounded-md px-2 py-1 text-[11px] text-zinc-200 placeholder:text-zinc-600 focus:outline-none focus:ring-1 focus:ring-[#76B900]/60"
        />
      </Field>

      {panelUsesWindow(panel.type) && (
        <Field label="Time window">
          <Select
            value={panel.window}
            onChange={(value) => onWindowChange(value as TimeWindow)}
            options={TIME_WINDOWS.map((window) => ({ value: window, label: window }))}
          />
        </Field>
      )}

      {source.choices.length > 0 && (
        <Field label="Source">
          <Select
            value={source.value}
            onChange={(value) => onRepoint(bindingFromChoice(value))}
            options={source.choices}
          />
        </Field>
      )}

      <div className="mt-1 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onRemove}
          className="text-[10px] uppercase tracking-wider px-2 py-1 rounded border border-red-500/30 text-red-300 hover:bg-red-500/10 transition-colors"
        >
          Remove panel
        </button>
        <BarButton onClick={onClose}>Done</BarButton>
      </div>
    </div>
  )
}

/** A labelled control. The label wraps its input, so it names it without an id
 *  that would have to be unique across however many panels a page holds. */
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-[11px] text-zinc-500">
      <span className="leading-none">{label}</span>
      {children}
    </label>
  )
}

function Select({
  value,
  options,
  onChange,
}: {
  value: string
  options: readonly BindingChoice[]
  onChange: (value: string) => void
}) {
  return (
    <select
      value={value}
      onChange={(event) => onChange(event.target.value)}
      className="w-full bg-white/[0.03] border border-white/[0.06] rounded-md px-2 py-1 text-[11px] text-zinc-200 focus:outline-none focus:ring-1 focus:ring-[#76B900]/60 cursor-pointer"
    >
      {options.map((option) => (
        <option
          key={option.value}
          value={option.value}
          // Kept selectable: a target that is not on this host is still what
          // the panel is pinned to, and hiding it is how a panel silently ends
          // up showing something else.
          className={option.absent ? 'bg-[#0d0d10] text-amber-300' : 'bg-[#0d0d10] text-zinc-200'}
        >
          {option.label}
        </option>
      ))}
    </select>
  )
}
