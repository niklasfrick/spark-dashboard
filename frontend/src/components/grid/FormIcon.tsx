import type { PanelForm } from '@/lib/dashboard/forms'

/** On a 24 grid with a 1.5 px stroke. DESIGN.md, "Shapes". */
const PATH: Record<PanelForm | 'auto', string> = {
  auto: 'M4 7h9M17 7h3M4 17h3M11 17h9M13 4.5v5M11 14.5v5',
  figure: 'M5 8l3-2v12M13 9a3 3 0 1 1 5 2.2L13 18h6',
  gauge: 'M5 18a9 9 0 1 1 14 0M12 13l4-4',
  level: 'M3 9h18v6H3zM3 12h11',
  line: 'M3 16l5-6 5 4 8-8',
  area: 'M3 15l5-6 5 4 8-7v13H3z',
  columns: 'M5 20v-7M10 20V8M15 20v-9M20 20V5',
  stacked: 'M3 10l6-4 6 3 6-4v14H3zM3 15l6-2 6 2 6-3',
  heatmap: 'M4 4h16v16H4zM4 9.3h16M4 14.7h16M9.3 4v16M14.7 4v16',
  cells: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  table: 'M3 5h18v14H3zM3 10h18M3 14.5h18M10 5v14',
}

/** What a chart type looks like, for the tiles it is chosen from. */
export function FormIcon({ form }: { form: PanelForm | 'auto' }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="22"
      height="22"
      aria-hidden="true"
      className="fill-none stroke-current"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={PATH[form]} />
    </svg>
  )
}
