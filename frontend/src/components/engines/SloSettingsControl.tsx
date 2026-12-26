import { Settings2 } from 'lucide-react'
import { useState } from 'react'
import { Button, TextInput } from '@/components/ui/controls'
import { Popover } from '@/components/ui/Popover'
import { DEFAULT_SLO, type SloThresholds } from '@/lib/slo'

interface SloSettingsControlProps {
  thresholds: SloThresholds
  isCustomized: boolean
  disabled?: boolean
  onChange: (next: SloThresholds) => void
  onReset: () => void
}

interface FieldDraft {
  ttftMs: string
  itlMs: string
  e2eMs: string
  tpotMs: string
}

function toDraft(t: SloThresholds): FieldDraft {
  return {
    ttftMs: String(t.ttftMs),
    itlMs: String(t.itlMs),
    e2eMs: String(t.e2eMs),
    tpotMs: String(t.tpotMs),
  }
}

function parseDraft(d: FieldDraft): SloThresholds | null {
  const ttftMs = Number(d.ttftMs)
  const itlMs = Number(d.itlMs)
  const e2eMs = Number(d.e2eMs)
  const tpotMs = Number(d.tpotMs)
  if (
    !Number.isFinite(ttftMs) || ttftMs <= 0 ||
    !Number.isFinite(itlMs) || itlMs <= 0 ||
    !Number.isFinite(e2eMs) || e2eMs <= 0 ||
    !Number.isFinite(tpotMs) || tpotMs <= 0
  ) {
    return null
  }
  return { ttftMs, itlMs, e2eMs, tpotMs }
}

export function SloSettingsControl({
  thresholds,
  isCustomized,
  disabled = false,
  onChange,
  onReset,
}: SloSettingsControlProps) {
  const [draft, setDraft] = useState<FieldDraft>(() => toDraft(thresholds))

  // Sync the local draft when external thresholds change (e.g. user switches
  // model and the hook reloads stored values). The draft is derived from the
  // prop, so it is adjusted during render rather than from an effect, which
  // would show the previous model's numbers for one frame.
  const [prevThresholds, setPrevThresholds] = useState(thresholds)
  if (prevThresholds !== thresholds) {
    setPrevThresholds(thresholds)
    setDraft(toDraft(thresholds))
  }

  const parsed = parseDraft(draft)
  const dirty =
    parsed !== null &&
    (parsed.ttftMs !== thresholds.ttftMs ||
      parsed.itlMs !== thresholds.itlMs ||
      parsed.e2eMs !== thresholds.e2eMs ||
      parsed.tpotMs !== thresholds.tpotMs)

  const reset = () => {
    onReset()
    setDraft(toDraft(DEFAULT_SLO))
  }

  return (
    <Popover
      label="SLO threshold settings"
      width={240}
      trigger={(props) => (
        <Button
          {...props}
          kind="quiet"
          square
          // The icon, not the room around it, ends where the panel's words do.
          className="-mr-2"
          disabled={disabled}
          aria-label="Edit SLO thresholds"
          title={
            isCustomized
              ? 'Edit SLO thresholds, changed from the defaults'
              : 'Edit SLO thresholds'
          }
        >
          <Settings2 aria-hidden />
        </Button>
      )}
    >
      {(close) => {
        const apply = () => {
          if (parsed === null) return
          onChange(parsed)
          close()
        }

        return (
          <div className="flex flex-col gap-3">
            <h2 className="text-lg font-bold">SLO thresholds</h2>
            {FIELDS.map(({ key, label }) => (
              <SloField
                key={key}
                label={label}
                value={draft[key]}
                onChange={(value) => setDraft((current) => ({ ...current, [key]: value }))}
                onCommit={apply}
              />
            ))}
            {parsed === null && <p role="alert">All values must be positive numbers.</p>}
            <div className="flex justify-between border-t border-rule pt-3">
              <Button onClick={reset} disabled={!isCustomized}>
                Reset
              </Button>
              <Button kind="primary" onClick={apply} disabled={!dirty}>
                Apply
              </Button>
            </div>
          </div>
        )
      }}
    </Popover>
  )
}

const FIELDS: ReadonlyArray<{ key: keyof FieldDraft; label: string }> = [
  { key: 'ttftMs', label: 'TTFT' },
  { key: 'itlMs', label: 'ITL' },
  { key: 'tpotMs', label: 'TPOT' },
  { key: 'e2eMs', label: 'E2E' },
]

interface SloFieldProps {
  label: string
  value: string
  onChange: (next: string) => void
  onCommit: () => void
}

function SloField({ label, value, onChange, onCommit }: SloFieldProps) {
  return (
    <label className="flex items-center gap-2">
      <span className="flex-1">{label}</span>
      <TextInput
        type="number"
        inputMode="numeric"
        min={1}
        step={1}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            onCommit()
          }
        }}
        className="w-24 text-right"
      />
      <span className="text-xs text-ink-2">ms</span>
    </label>
  )
}
