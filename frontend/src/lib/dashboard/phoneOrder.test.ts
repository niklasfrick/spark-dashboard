import { describe, expect, it } from 'vitest'
import type { PanelGeometry } from './grid'
import {
  columnOrder,
  landingPlace,
  moveInColumn,
  readPhoneOrder,
  samePhoneOrder,
  type ColumnBox,
} from './phoneOrder'

const at = (x: number, y: number): PanelGeometry => ({ x, y, w: 3, h: 2 })

/** Read as cpu, mem, gpu, disk, and stored in another order, as edits leave a page. */
const PANELS = [
  { id: 'disk', geometry: at(0, 4) },
  { id: 'mem', geometry: at(3, 0) },
  { id: 'gpu', geometry: at(0, 2) },
  { id: 'cpu', geometry: at(0, 0) },
]

const ids = (panels: readonly { id: string }[]) => panels.map(({ id }) => id)
const column = (phoneOrder: string[] | undefined, panels = PANELS) =>
  ids(columnOrder(panels, phoneOrder))

describe('the panels of the stacked column', () => {
  it('are in reading order while the page has no phone order', () => {
    expect(column(undefined)).toEqual(['cpu', 'mem', 'gpu', 'disk'])
  })

  it('are in the phone order, whatever their cells say', () => {
    expect(column(['disk', 'gpu', 'mem', 'cpu'])).toEqual(['disk', 'gpu', 'mem', 'cpu'])
  })

  it('are each there once, though the order names gone panels and names some twice', () => {
    expect(column(['disk', 'gone', 'cpu', 'disk', 'mem', 'gpu', 'cpu'])).toEqual([
      'disk',
      'cpu',
      'mem',
      'gpu',
    ])
  })

  it.each([
    ['after the panel it follows on a desktop', 'gpu', ['disk', 'mem', 'gpu', 'cpu']],
    ['first when it is the first on a desktop', 'cpu', ['cpu', 'disk', 'gpu', 'mem']],
  ])('take in one the order does not name: %s', (_, added, expected) => {
    const order = ['disk', 'gpu', 'mem', 'cpu'].filter((id) => id !== added)

    expect(column(order)).toEqual(expected)
  })

  it('take in several in a row that the order does not name', () => {
    expect(column(['disk', 'cpu'])).toEqual(['disk', 'cpu', 'mem', 'gpu'])
  })

  it('are in reading order when the order names none of them', () => {
    expect(column(['gone'])).toEqual(['cpu', 'mem', 'gpu', 'disk'])
  })

  it('leaves the page’s own list alone', () => {
    const before = ids(PANELS)
    column(['disk', 'gpu', 'mem', 'cpu'])

    expect(ids(PANELS)).toEqual(before)
  })
})

describe('moving a panel in the column', () => {
  it('names every panel in its new order, the ones that did not move too', () => {
    expect(moveInColumn(PANELS, undefined, 'disk', 0)).toEqual(['disk', 'cpu', 'mem', 'gpu'])
    expect(moveInColumn(PANELS, undefined, 'cpu', 2)).toEqual(['mem', 'gpu', 'cpu', 'disk'])
  })

  it('starts from the order the operator last gave', () => {
    const once = moveInColumn(PANELS, undefined, 'disk', 0)

    expect(moveInColumn(PANELS, once, 'gpu', 1)).toEqual(['disk', 'gpu', 'cpu', 'mem'])
  })

  it('leaves no phone order once the panels are back in reading order', () => {
    const away = moveInColumn(PANELS, undefined, 'cpu', 1)

    expect(moveInColumn(PANELS, away, 'cpu', 0)).toBeUndefined()
  })
})

describe('reading a stored phone order', () => {
  it('takes the panels the page has, each once', () => {
    expect(readPhoneOrder(['disk', 7, 'gone', null, 'cpu', 'disk'], PANELS)).toEqual(['disk', 'cpu'])
  })

  it.each([
    ['nothing', undefined],
    ['null', null],
    ['no list', 'cpu'],
    ['an object', { 0: 'cpu' }],
    ['an empty list', []],
    ['a list of gone panels', ['gone']],
  ])('is none for %s', (_, raw) => {
    expect(readPhoneOrder(raw, PANELS)).toBeUndefined()
  })
})

describe('comparing two phone orders', () => {
  it.each([
    [undefined, undefined, true],
    [['a', 'b'], ['a', 'b'], true],
    [['a', 'b'], ['b', 'a'], false],
    [['a', 'b'], ['a'], false],
    [['a'], undefined, false],
    [undefined, ['a'], false],
  ])('%j and %j: %s', (a, b, same) => {
    expect(samePhoneOrder(a, b)).toBe(same)
  })
})

describe('where a dragged panel lands', () => {
  /** A low panel, a tall one, and another low one. */
  const BOXES: ColumnBox[] = [
    { top: 0, height: 100 },
    { top: 106, height: 300 },
    { top: 412, height: 100 },
  ]

  it.each([
    ['not moved', 0, 0, 0],
    ['down, its lower edge just short of the middle of the next', 0, 156, 0],
    ['down, its lower edge just past it', 0, 157, 1],
    ['down past both', 0, 412, 2],
    ['up, its upper edge just short of the middle of the one before', 2, -156, 2],
    ['up, its upper edge just past it', 2, -157, 1],
    ['up past both', 2, -412, 0],
    ['the tall one down past the low one', 1, 57, 2],
    ['the tall one up past the low one', 1, -57, 0],
  ])('%s', (_, from, offset, place) => {
    expect(landingPlace(BOXES, from, offset)).toBe(place)
  })
})
