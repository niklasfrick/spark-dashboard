# A phone has its own order, not its own layout

**Status:** accepted (2026-12)

At 640 px or less a page is one column of full-width panels in desktop reading
order. Until now nothing about that column could be changed, so on a phone no
panel could be moved. The operator tried, and reported it as a fault.

**A page can hold a second order of its panels, for the column alone.** It is an
optional list of panel ids, `phoneOrder`, beside `panels`. Moving a panel on a
phone writes the list and never a cell. No desktop reads it. A page without the
list looks as it always did.

This narrows a decision rather than reversing it. Hand-authored phone layouts stay
out of scope: size, settings and which panels are on a page are the same
everywhere.

## How the list is read

- **It does not have to match the page.** Panels come and go on a desktop, which does
  not show the list. An id the page does not have is ignored and goes with the next
  save. A panel the list does not name comes right after the panel it follows in
  reading order.
- **It is there only when somebody moved something.** Moving the panels back into
  reading order removes it. The column then follows the desktop again. There is no
  separate control for that.

## The schema version stays at 4

Every change to what the document can hold has raised the version so far. This one
does not. An older build that meets a newer version leaves the document alone and
shows the default page instead, with every page of the operator out of reach until
the upgrade. An older build that meets an unknown field ignores it, and drops it
when somebody saves.

For the phone order the second is much the smaller loss. v0.22 opens the document
with every page as it was, and stacks the column in reading order as it always did.
If somebody saves there, the phone order is gone and nothing else is.

The rule stands for every other field. Dropping a panel's form, series or color
would lose something the older build cannot derive.

## Considered options

- **A drag on a phone moves the panel on the desktop too.** One order, nothing new to
  store. But a column has no cells, so each move would have to invent some, and a
  thumb on a phone would rearrange the wall display.
- **A whole second layout for phones.** Every edit would have to say which of the two
  it is for, and a panel added on one would be missing on the other.
- **A place number on each panel.** The same information, but one move rewrites every
  panel, and two panels can claim the same place.
- **Version 5.** Nothing is ever dropped by an older build, at the price above.

## Consequences

- An order made on a phone can be lost by one save from a build before this one.
- `lib/dashboard/phoneOrder.ts` holds every rule about the list, and
  `components/grid/column.ts` the drag. Gridstack has no part in either. It sorts its
  elements by their cells after each change of its own, so `GridPage` puts them back
  in the order of the column while the page is stacked.
