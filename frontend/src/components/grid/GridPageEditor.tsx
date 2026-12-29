import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { PageAlarms } from '@/components/PageAlarms'
import type { LimitsSummary } from '@/components/StatusDot'
import { ColorsContext, useColors } from '@/hooks/useColors'
import { useConnectionLost } from '@/hooks/useConnectionLost'
import { useEngineRotation } from '@/hooks/useEngineRotation'
import { LiveMotionContext } from '@/hooks/useLiveMotion'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { useUnloadWarning } from '@/hooks/useUnloadWarning'
import { MetricsStoreContext, useMetricsStore } from '@/hooks/useMetricsStore'
import { PageSelectionProvider } from '@/hooks/PageSelectionProvider'
import type { SaveOutcome } from '@/lib/dashboard/client'
import { sameColors, type DashboardColors } from '@/lib/dashboard/colors'
import {
  addPanel,
  applyLayoutChanges,
  refusedPanelTitle,
  removePanel,
  renamePanel,
  repointPanel,
  resetSeriesColor,
  restorePanel,
  sessionIsDirty,
  setPanelColor,
  setPanelForm,
  setPanelSeries,
  setPanelTotals,
  setPanelWindow,
  spreadPanelColor,
  type RemovedPanel,
} from '@/lib/dashboard/editing'
import { readGeometry } from '@/lib/dashboard/grid'
import { defaultPanelSize, defaultPanelTitle, type PanelType } from '@/lib/dashboard/panels'
import { moveInColumn, readPhoneOrder, samePhoneOrder } from '@/lib/dashboard/phoneOrder'
import { panelTitle, type DashboardPage, type DashboardPanel } from '@/lib/dashboard/schema'
import type { MetricsHistoryStore } from '@/lib/metricsHistoryStore'
import { PHONE } from './breakpoint'
import { EditModeBar, type Refusal } from './EditModeBar'
import { EmptyPageHint } from './EmptyPageHint'
import { GridPage, type GridEditing, type PanelChrome } from './GridPage'

/** What the page last had no room for: a drop the grid would not take, a panel
 *  the palette could not place, or a removed panel Undo could not put back. */
type RefusedRequest =
  | { kind: 'drop'; panelId: string }
  | { kind: 'add'; type: PanelType }
  | { kind: 'restore' }

/** An edit session: the page as the operator is changing it, whatever the page
 *  last refused them, and the last panel removed, which Undo puts back. */
interface EditSession {
  /** The session was begun to add panels, so the palette opens with it. */
  paletteOpen: boolean
  /** In the desktop arrangement's cells at any width: a phone changes their
   *  order in the stacked column, which is `phoneOrder`, and never a cell. */
  panels: DashboardPanel[]
  /** May name a panel removed in this session, which Undo then puts back in its
   *  turn. */
  phoneOrder: string[] | undefined
  /** The document's, where a series can be given a color for every page. */
  colors: DashboardColors | undefined
  refused: RefusedRequest | null
  removed: RemovedPanel | null
  /** The history as the session found it, which is what the page shows until
   *  the session ends. */
  held: MetricsHistoryStore
  /** The panel the palette or Undo last put on the page, which the page brings
   *  into view. A removal clears it, so the same panel put back is news again. */
  arrived: string | null
  /** Where the last panel moved in the stacked column is now, for a screen
   *  reader. */
  placed: string | null
}

interface GridPageEditorProps {
  page: DashboardPage
  /** Nothing can be written on this instance; the standing banner says why. */
  readOnly: boolean
  /** Where in the header this page's controls go, once it is there. */
  controls: Element | null
  /** Where in the header the alarms go, where the edit bar does not have them. */
  alarmSlot?: Element | null
  /** What the edit bar says in place of the alarms once the connection is lost. */
  connection?: ReactNode
  /** What the alarms come to: see `PageAlarms`. */
  onLimitsChange?: (limits: LimitsSummary | null) => void
  onSave: (
    panels: DashboardPanel[],
    colors: DashboardColors | undefined,
    phoneOrder: string[] | undefined,
  ) => Promise<SaveOutcome['status']>
  /**
   * The page's Page config control. Its writes are immediate and not part of
   * the edit session, so it is handed in whole and only placed here.
   */
  tools?: ReactNode
  /**
   * Whether a session is open, for the header, which is the edit bar while one
   * is. The session is a working copy that dies with this component, so
   * switching pages would throw it away, and the edit bar offers no other page.
   */
  onEditingChange?: (editing: boolean) => void
}

/**
 * A page, plus the ability to change it: where the panels sit, which panels
 * there are at all, and what each one is.
 *
 * The session is a working copy that lives only here: the grid moves panels
 * inside it, the stacked column orders them, the palette adds to it and each
 * panel's settings edit it, and the stored configuration is untouched until the
 * operator saves. That is what makes discarding safe, and it is the only thing
 * standing between an experimental layout and one every colleague on this
 * instance loads. Discard asks first only when the session holds changes, and so
 * does a reload.
 *
 * There is one step of undo, and only for a removal: the bin on each frame is
 * one click, so the panel it took can be put back whole from the edit bar. Anything else is undone by discarding the session.
 * An undo stack over a grid that reflows on collision is far deeper than what
 * it would buy.
 */
export function GridPageEditor({
  page,
  readOnly,
  controls,
  alarmSlot,
  connection,
  onLimitsChange,
  onSave,
  tools,
  onEditingChange,
}: GridPageEditorProps) {
  const store = useMetricsStore()
  const [session, setSession] = useState<EditSession | null>(null)
  const [saving, setSaving] = useState(false)
  const lost = useConnectionLost()
  const pageColors = useColors()
  // Not the preview of a draft there may be: that is no part of a session.
  const { stored: colors } = pageColors
  const gridRef = useRef<HTMLDivElement>(null)
  // On a phone the page is one column. The session goes on editing the desktop
  // arrangement there, with adding, removing, Undo and each panel's settings.
  // Moving a panel changes its turn in the column, which is kept beside that
  // arrangement and never written into it, and resizing waits for a wider
  // screen. So a session works at any width, crosses over either way intact, and
  // saves the same document wherever it is saved.
  const phone = useMediaQuery(PHONE)
  const editing = session !== null
  // Told rather than derived: the header is a sibling of this component, and
  // the session it needs to know about is deliberately private to it.
  useEffect(() => {
    onEditingChange?.(editing)
    // A page reached with the back button unmounts the editor and takes the
    // session with it. Without this the header would stay an edit bar with
    // nothing in it.
    return () => onEditingChange?.(false)
  }, [editing, onEditingChange])

  const dirty = useMemo(
    () =>
      session !== null &&
      (sessionIsDirty(page.panels, session.panels) ||
        !samePhoneOrder(page.phoneOrder, readPhoneOrder(session.phoneOrder, session.panels)) ||
        !sameColors(colors, session.colors)),
    [page.panels, page.phoneOrder, colors, session],
  )
  // The back button still drops a changed session: the router does not hold
  // navigation for anyone.
  useUnloadWarning(dirty)

  const onLayoutChange = useCallback<GridEditing['onLayoutChange']>((changes) => {
    setSession((current) =>
      current ? { ...current, panels: applyLayoutChanges(current.panels, changes) } : current,
    )
  }, [])

  const onGestureStart = useCallback(() => {
    // What the operator was told last was about the drag before this one.
    setSession((current) => (current?.refused ? { ...current, refused: null } : current))
  }, [])

  const onOutOfRoom = useCallback((panelId: string) => {
    setSession((current) =>
      current ? { ...current, refused: { kind: 'drop', panelId } } : current,
    )
  }, [])

  const onColumnMove = useCallback((panelId: string, to: number) => {
    setSession((current) => {
      const panel = current?.panels.find(({ id }) => id === panelId)
      if (!current || !panel) return current
      return {
        ...current,
        phoneOrder: moveInColumn(current.panels, current.phoneOrder, panelId, to),
        refused: null,
        placed: `${panelTitle(panel)} is now ${to + 1} of ${current.panels.length}.`,
      }
    })
  }, [])

  // One object for the life of the editor, so a drag does not re-bind the
  // grid's event handlers on every cell it crosses.
  const editingApi = useMemo(
    (): GridEditing => ({ onLayoutChange, onGestureStart, onOutOfRoom, onColumnMove }),
    [onLayoutChange, onGestureStart, onOutOfRoom, onColumnMove],
  )

  const begin = useCallback(
    (paletteOpen: boolean) =>
      setSession({
        paletteOpen,
        panels: page.panels,
        phoneOrder: page.phoneOrder,
        colors,
        refused: null,
        removed: null,
        held: store.held(),
        arrived: null,
        placed: null,
      }),
    [page.panels, page.phoneOrder, colors, store],
  )

  const add = useCallback((type: PanelType) => {
    setSession((current) => {
      if (!current) return current
      const outcome = addPanel(current.panels, type)

      return outcome.status === 'added'
        ? {
            ...current,
            paletteOpen: false,
            panels: outcome.panels,
            // A panel removed in this session may have left the same id.
            phoneOrder: current.phoneOrder?.filter((id) => id !== outcome.panelId),
            refused: null,
            arrived: outcome.panelId,
          }
        : { ...current, refused: { kind: 'add', type } }
    })
  }, [])

  /** One edit from a panel's settings. */
  const editPanels = useCallback((edit: (panels: DashboardPanel[]) => DashboardPanel[]) => {
    setSession((current) => (current ? { ...current, panels: edit(current.panels) } : current))
  }, [])

  const remove = useCallback((panelId: string) => {
    setSession((current) => {
      const index = current ? current.panels.findIndex((panel) => panel.id === panelId) : -1
      if (!current || index < 0) return current

      return {
        ...current,
        paletteOpen: false,
        panels: removePanel(current.panels, panelId),
        // A refusal answers the latest attempt, and this removal is a later
        // one that worked. Kept, it would also outrank the Undo line, hiding
        // the one way to take this removal back.
        refused: null,
        // One step: this removal is the one Undo puts back now.
        removed: { panel: current.panels[index], index },
        arrived: null,
      }
    })
  }, [])

  const undoRemove = useCallback(() => {
    setSession((current) => {
      if (!current?.removed) return current
      const outcome = restorePanel(current.panels, current.removed)

      // Out of room keeps the removed panel, so Undo works again once the
      // operator has made space for it.
      return outcome.status === 'restored'
        ? {
            ...current,
            panels: outcome.panels,
            removed: null,
            refused: null,
            arrived: outcome.panelId,
          }
        : { ...current, refused: { kind: 'restore' } }
    })
  }, [])

  const chrome = useCallback<PanelChrome>(
    (panelId) => ({
      onRename: (title) => editPanels((panels) => renamePanel(panels, panelId, title)),
      onFormChange: (form) => editPanels((panels) => setPanelForm(panels, panelId, form)),
      onSeriesChange: (series) => editPanels((panels) => setPanelSeries(panels, panelId, series)),
      onColorChange: (seriesId, color) =>
        editPanels((panels) => setPanelColor(panels, panelId, seriesId, color)),
      onColorSpread: (seriesId) =>
        setSession((current) => current && spreadPanelColor(current, panelId, seriesId)),
      onColorReset: (seriesId) =>
        setSession((current) => current && resetSeriesColor(current, panelId, seriesId)),
      onTotalsChange: (shorten) =>
        editPanels((panels) => setPanelTotals(panels, panelId, shorten)),
      onWindowChange: (window) => editPanels((panels) => setPanelWindow(panels, panelId, window)),
      onRepoint: (binding) => editPanels((panels) => repointPanel(panels, panelId, binding)),
      onRemove: () => remove(panelId),
    }),
    [editPanels, remove],
  )

  const shown = useMemo(
    () => (session ? { ...page, panels: session.panels, phoneOrder: session.phoneOrder } : page),
    [page, session],
  )

  // A series' color is no token on `<html>`, so the session's hold in here alone.
  const shownColors = useMemo(
    () => (session ? { ...pageColors, colors: session.colors } : pageColors),
    [pageColors, session],
  )

  const save = useCallback(async () => {
    if (!session || saving) return
    setSaving(true)
    const status = await onSave(session.panels, session.colors, session.phoneOrder)
    setSaving(false)
    // A save the server did not take leaves the session open: the work is still
    // in the browser, and closing edit mode here would throw it away on the one
    // occasion the operator most needs to try again.
    if (status === 'saved') setSession(null)
  }, [session, saving, onSave])

  const refused = useMemo((): Refusal | null => {
    const request = session?.refused
    if (!request) return null
    if (request.kind === 'add') {
      return {
        kind: 'add',
        title: defaultPanelTitle(request.type),
        size: defaultPanelSize(request.type),
      }
    }
    if (request.kind === 'restore') {
      const removed = session?.removed
      if (!removed) return null
      const { w, h } = readGeometry(removed.panel.geometry)
      return { kind: 'restore', title: panelTitle(removed.panel), size: { w, h } }
    }

    const title = refusedPanelTitle(shown.panels, request.panelId)
    return title ? { kind: 'drop', title } : null
  }, [shown, session?.refused, session?.removed])

  const jumpTo = useCallback((panelId: string) => {
    const frame = gridRef.current?.querySelector<HTMLElement>(
      `[gs-id="${CSS.escape(panelId)}"] section`,
    )
    if (!frame) return
    // Only for the jump: a panel that could always take the focus would take it
    // from every click inside it.
    frame.tabIndex = -1
    frame.addEventListener('blur', () => frame.removeAttribute('tabindex'), { once: true })
    frame.focus({ preventScroll: true })
    frame.scrollIntoView({ block: 'nearest' })
  }, [])

  // An edit pauses the page, not the watch on it.
  const status = (
    <MetricsStoreContext.Provider value={store}>
      <LiveMotionContext.Provider value={true}>
        {lost ? (
          connection
        ) : (
          <PageAlarms panels={shown.panels} onJump={jumpTo} onLimitsChange={onLimitsChange} />
        )}
      </LiveMotionContext.Provider>
    </MetricsStoreContext.Provider>
  )

  const removedTitle = session?.removed ? panelTitle(session.removed.panel) : null

  return (
    // The page's selection lives here rather than in the grid, so the edit
    // bar's engine rotation steps the same selection every following panel
    // reads. It is per page because this editor is keyed by page id: a page
    // opened at another id starts from its own source, or the host's defaults,
    // again.
    //
    // Everything inside holds still while the page is being edited: no engine
    // rotation, no chart or log redrawing under a panel in flight, and no
    // target appearing in a panel's settings' own lists while the operator is
    // choosing between them.
    <PageSelectionProvider source={page.source}>
      <MetricsStoreContext.Provider value={session?.held ?? store}>
      <LiveMotionContext.Provider value={session === null}>
        <PageControls
          header={controls}
          pageName={page.name}
          editing={editing}
          dirty={dirty}
          readOnly={readOnly}
          saving={saving}
          narrow={phone}
          refused={refused}
          removed={removedTitle}
          tools={tools}
          status={phone ? null : status}
          paletteOpen={session?.paletteOpen ?? false}
          onBegin={() => begin(false)}
          onAdd={add}
          onUndoRemove={undoRemove}
          onSave={() => void save()}
          onDiscard={() => setSession(null)}
        />
        {alarmSlot && createPortal(status, alarmSlot)}

        <ColorsContext.Provider value={shownColors}>
        <div ref={gridRef} style={{ height: '100%', position: 'relative' }}>
          <GridPage
            page={shown}
            editing={session ? editingApi : undefined}
            chrome={session ? chrome : undefined}
            reveal={session?.arrived}
          />
          {shown.panels.length === 0 && (
            <EmptyPageHint editing={editing} readOnly={readOnly} onAddPanels={() => begin(true)} />
          )}
          {/* There before it says anything, or nobody would hear it. */}
          {editing && phone && (
            <p aria-live="polite" className="sr-only">
              {session.placed}
            </p>
          )}
        </div>
        </ColorsContext.Provider>
      </LiveMotionContext.Provider>
      </MetricsStoreContext.Provider>
    </PageSelectionProvider>
  )
}

/**
 * The page's controls, drawn into the header. On a phone they are there only
 * while the menu is open, so the clock that rotates the engines runs here.
 */
function PageControls({
  header,
  ...bar
}: Omit<ComponentProps<typeof EditModeBar>, 'rotation'> & { header: Element | null }) {
  const rotation = useEngineRotation()
  return header && createPortal(<EditModeBar {...bar} rotation={rotation} />, header)
}
