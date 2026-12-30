import { describe, it, expect } from 'vitest'
import {
  DASHBOARD_MIGRATION_PATH,
  runMigrations,
  type DashboardMigration,
  type MigrationPath,
} from './migrations'
import { shownSeries } from './forms'
import { DASHBOARD_SCHEMA_VERSION, parseDashboardDocument } from './schema'

/**
 * One real document in a superseded format, and what it has to become.
 *
 * Every registered migration needs an entry here — the coverage spec below
 * fails otherwise. Adding the first migration means appending a case, not
 * building a harness: paste the document as it was actually written by the
 * older build, and assert the panels the operator should still see.
 */
interface MigrationFixture {
  name: string
  /** The document exactly as the older build persisted it. */
  stored: unknown
  /** The version `stored` declares — the same number as the migration's `from`. */
  from: number
  /** What the migrated document must contain, checked after a full parse. */
  expect: (document: NonNullable<ReturnType<typeof parseDashboardDocument>>) => void
}

const MIGRATION_FIXTURES: MigrationFixture[] = [
  {
    name: 'a v1 document, from before the per-page source',
    // As the v1 build's serializer actually wrote it: full geometry, explicit
    // binding and window, no `source` anywhere.
    stored: {
      version: 1,
      pages: [
        {
          id: 'overview',
          name: 'Overview',
          panels: [
            {
              id: 'decode',
              type: 'engine-decode-throughput',
              geometry: { x: 0, y: 0, w: 6, h: 3 },
              binding: { kind: 'follow' },
              window: '5m',
            },
            {
              id: 'pinned',
              type: 'gpu-utilization',
              title: 'My GPU',
              geometry: { x: 6, y: 0, w: 3, h: 3 },
              binding: { kind: 'gpu', index: 1 },
              window: '15m',
            },
          ],
        },
      ],
    },
    from: 1,
    expect: (document) => {
      // The addition was the optional source, so a v1 page comes through
      // whole and without one — absent is automatic, which is what it was.
      expect(document.pages).toHaveLength(1)
      expect(document.pages[0].source).toBeUndefined()
      expect(document.pages[0].panels.map((panel) => panel.id)).toEqual(['decode', 'pinned'])
      expect(document.pages[0].panels[1].binding).toEqual({ kind: 'gpu', index: 1 })
    },
  },
  {
    name: 'a v2 document, from before a panel’s chart type and series',
    stored: {
      version: 2,
      pages: [
        {
          id: 'overview',
          name: 'Overview',
          source: { kind: 'all' },
          panels: [
            {
              id: 'latency',
              type: 'engine-latency',
              title: 'Tail',
              geometry: { x: 0, y: 0, w: 6, h: 3 },
              binding: { kind: 'engine', endpoint: 'http://localhost:8000' },
              window: '10m',
            },
          ],
        },
      ],
    },
    from: 2,
    expect: (document) => {
      // Neither key: automatic, with every series, which is what it was.
      expect(document.pages[0].source).toEqual({ kind: 'all' })
      expect(document.pages[0].panels).toEqual([
        {
          id: 'latency',
          type: 'engine-latency',
          title: 'Tail',
          geometry: { x: 0, y: 0, w: 6, h: 3 },
          binding: { kind: 'engine', endpoint: 'http://localhost:8000' },
          window: '10m',
        },
      ])
    },
  },
  {
    name: 'a v3 document, from before the colors',
    stored: {
      version: 3,
      pages: [
        {
          id: 'overview',
          name: 'Overview',
          panels: [
            {
              id: 'latency',
              type: 'engine-latency',
              geometry: { x: 0, y: 0, w: 6, h: 3 },
              binding: { kind: 'follow' },
              window: '5m',
              form: 'area',
              series: ['ttft', 'queue'],
            },
          ],
        },
      ],
    },
    from: 3,
    expect: (document) => {
      // Neither key: the default preset, and nothing else about it changes.
      expect(document).not.toHaveProperty('colors')
      expect(document.pages[0].panels).toEqual([
        {
          id: 'latency',
          type: 'engine-latency',
          geometry: { x: 0, y: 0, w: 6, h: 3 },
          binding: { kind: 'follow' },
          window: '5m',
          form: 'area',
          series: ['ttft', 'queue'],
        },
      ])
    },
  },
  {
    name: 'a v4 document, from before short token totals',
    stored: {
      version: 4,
      colors: { preset: 'terra' },
      pages: [
        {
          id: 'overview',
          name: 'Overview',
          phoneOrder: ['decode', 'cache'],
          panels: [
            {
              id: 'cache',
              type: 'engine-cache',
              geometry: { x: 0, y: 0, w: 6, h: 3 },
              binding: { kind: 'follow' },
              window: '5m',
            },
            {
              id: 'decode',
              type: 'engine-decode-throughput',
              geometry: { x: 6, y: 0, w: 6, h: 3 },
              binding: { kind: 'follow' },
              window: '5m',
              form: 'figure',
              series: ['live', 'total'],
              colors: { total: 3 },
            },
          ],
        },
      ],
    },
    from: 4,
    expect: (document) => {
      // No choice: in full where they fit, which is what they were.
      expect(document.colors).toEqual({ preset: 'terra' })
      expect(document.pages[0].phoneOrder).toEqual(['decode', 'cache'])
      expect(document.pages[0].panels).toEqual([
        {
          id: 'cache',
          type: 'engine-cache',
          geometry: { x: 0, y: 0, w: 6, h: 3 },
          binding: { kind: 'follow' },
          window: '5m',
        },
        {
          id: 'decode',
          type: 'engine-decode-throughput',
          geometry: { x: 6, y: 0, w: 6, h: 3 },
          binding: { kind: 'follow' },
          window: '5m',
          form: 'figure',
          series: ['live', 'total'],
          colors: { total: 3 },
        },
      ])
    },
  },
  {
    name: 'a v5 document, from before swap and memory pressure',
    stored: {
      version: 5,
      pages: [
        {
          id: 'overview',
          name: 'Overview',
          panels: [
            {
              id: 'all',
              type: 'memory',
              geometry: { x: 0, y: 0, w: 6, h: 3 },
              binding: { kind: 'follow' },
              window: '5m',
            },
            {
              id: 'some',
              type: 'memory',
              geometry: { x: 6, y: 0, w: 6, h: 3 },
              binding: { kind: 'follow' },
              window: '5m',
              form: 'table',
              series: ['used', 'free'],
            },
          ],
        },
      ],
    },
    from: 5,
    expect: (document) => {
      const [all, some] = document.pages[0].panels
      expect(shownSeries(all)).toEqual(['used', 'gpu', 'cpu', 'cache', 'free', 'swap', 'pressure'])
      expect(shownSeries(some)).toEqual(['used', 'free'])
      expect(some.form).toBe('table')
    },
  },
]

/** A stand-in migration, so the runner's chaining is covered before there is a real one. */
function stub(from: number, mark: string): DashboardMigration {
  return {
    from,
    migrate: (document) => ({ ...document, marks: [...asMarks(document.marks), mark] }),
  }
}

function asMarks(value: unknown): string[] {
  return Array.isArray(value) ? (value as string[]) : []
}

function path(migrations: DashboardMigration[], target: number): MigrationPath {
  return { migrations, target }
}

describe('runMigrations against the real migration path', () => {
  it('runs nothing against a document already at the current version', () => {
    const stored = { version: DASHBOARD_SCHEMA_VERSION, pages: [] }
    const outcome = runMigrations(stored, DASHBOARD_SCHEMA_VERSION)

    expect(outcome).toEqual({ status: 'current', document: stored })
  })

  it('has a fixture for every registered migration', () => {
    // Kept in step deliberately: a migration without a real document to prove
    // it against is a migration nobody has run.
    expect(MIGRATION_FIXTURES.map((fixture) => fixture.from).sort()).toEqual(
      DASHBOARD_MIGRATION_PATH.migrations.map((migration) => migration.from).sort(),
    )
  })

  it('targets the version this build reads', () => {
    expect(DASHBOARD_MIGRATION_PATH.target).toBe(DASHBOARD_SCHEMA_VERSION)
  })

  it('leaves no gap in the chain of registered migrations', () => {
    const froms = DASHBOARD_MIGRATION_PATH.migrations.map((migration) => migration.from)
    expect(froms).toEqual([...froms].sort((a, b) => a - b))
    froms.forEach((from, position) => {
      if (position > 0) expect(from).toBe(froms[position - 1] + 1)
    })
  })

  for (const fixture of MIGRATION_FIXTURES) {
    it(`migrates ${fixture.name} into a document that still parses`, () => {
      const outcome = runMigrations(fixture.stored, fixture.from)
      expect(outcome.status).toBe('migrated')

      const document = parseDashboardDocument(
        outcome.status === 'migrated' ? outcome.document : null,
      )
      expect(document).not.toBeNull()
      fixture.expect(document!)
    })
  }
})

describe('runMigrations chaining', () => {
  it('applies every step in order and stamps the version it reached', () => {
    const outcome = runMigrations({ version: 1 }, 1, path([stub(1, 'a'), stub(2, 'b')], 3))

    expect(outcome).toEqual({
      status: 'migrated',
      ran: 2,
      document: { version: 3, marks: ['a', 'b'] },
    })
  })

  it("starts from the document's own version rather than the beginning", () => {
    const outcome = runMigrations({ version: 2 }, 2, path([stub(1, 'a'), stub(2, 'b')], 3))

    expect(outcome).toEqual({
      status: 'migrated',
      ran: 1,
      document: { version: 3, marks: ['b'] },
    })
  })

  it('leaves the stored document untouched', () => {
    // A read path that mutated its input would be a step towards writing back
    // on load, which is exactly what must not happen to a shared document.
    const stored = { version: 1, marks: ['original'] }
    runMigrations(stored, 1, path([stub(1, 'a')], 2))

    expect(stored).toEqual({ version: 1, marks: ['original'] })
  })

  it('refuses a version with no migration to run', () => {
    // A document older than the oldest migration cannot be brought forward.
    expect(runMigrations({ version: 0 }, 0, path([stub(1, 'a')], 2))).toEqual({
      status: 'unmigratable',
      from: 0,
    })
  })

  it('refuses a version from the future rather than looping', () => {
    expect(runMigrations({ version: 9 }, 9, path([stub(1, 'a')], 2))).toEqual({
      status: 'unmigratable',
      from: 9,
    })
  })

  it('refuses a chain that stops short of the target', () => {
    // Registering 1→2 while the build reads version 3 is a programming error,
    // and silently handing back a half-migrated document would hide it.
    expect(runMigrations({ version: 1 }, 1, path([stub(1, 'a')], 3))).toEqual({
      status: 'unmigratable',
      from: 1,
    })
  })
})
