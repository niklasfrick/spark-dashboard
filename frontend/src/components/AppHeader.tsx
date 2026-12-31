import type { ReactNode, Ref } from 'react'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { Clock } from './Clock'
import { PHONE } from './grid/breakpoint'
import { LogoMark } from './LogoMark'
import { MobileMenu } from './MobileMenu'

/**
 * The one row above the panels. It reads: what this is, which page, what is
 * wrong, and then the controls, the status dot and the time of the values.
 *
 * While a page is being edited the row is that page's edit bar and nothing
 * else. The page draws its own controls, in either mode, into the element
 * `controlsRef` is given: they belong to a session that lives with the page,
 * and there is only one row to put them in. The status is in the edit bar too,
 * except on a phone, where the bar stays at the top and has to stay low.
 *
 * On a phone everything but the page's name, the dot and the time is in the menu.
 * There, and in a window too narrow for it beside the pages and the controls, the
 * status takes a line of its own below the row, for as long as there is one to
 * see.
 *
 * What the banner says holds in every one of these, so it stays under the row
 * also while a phone's page scrolls.
 */
export function AppHeader({
  pageName,
  pages,
  status,
  statusDot,
  editing,
  controlsRef,
  menuGivesWay,
  banner,
}: {
  /** The page in view, which is all a phone's row has room to say. */
  pageName?: string
  /** Given a way to close the menu when the page list is in it. */
  pages?: (closeMenu?: () => void) => ReactNode
  /** What is outside its limits, or that the connection is gone. */
  status: ReactNode
  statusDot: ReactNode
  editing: boolean
  controlsRef: Ref<HTMLDivElement>
  /** See `MobileMenu`. */
  menuGivesWay?: boolean
  /** Which dashboard this is, where it could be taken for another. */
  banner?: ReactNode
}) {
  const phone = useMediaQuery(PHONE)
  const narrow = useMediaQuery(NARROW)
  const statusLine = <div className="mx-2 has-[button,p:not(.sr-only)]:mb-2">{status}</div>
  const time = (
    // The dot's focus ring has to stay clear of the digits.
    <div className="flex shrink-0 items-center gap-1">
      {statusDot}
      <Clock />
    </div>
  )

  if (editing) {
    return (
      <>
        <HeaderRow banner={banner}>
          <div ref={controlsRef} className="min-w-0 flex-1" />
        </HeaderRow>
        {phone && statusLine}
      </>
    )
  }

  if (phone) {
    return (
      <>
        <HeaderRow banner={banner}>
          <MobileMenu pages={pages} controlsRef={controlsRef} givesWay={menuGivesWay} />
          <h1 className="min-w-0 truncate text-[15px] font-bold">{pageName ?? 'Spark Dashboard'}</h1>
          <div className="ml-auto">{time}</div>
        </HeaderRow>
        {statusLine}
      </>
    )
  }

  return (
    <>
      <HeaderRow banner={banner}>
        {/* The page's own name matters more where not both fit, and the logo gives
            way before the product's name. Both go by the window and not by the
            room left, or a new alarm would shift the tabs. The logo is raised by
            2 px, so that the trace runs in on the line the name stands on. */}
        <h1 className="flex shrink-0 items-center gap-2 text-[15px] font-bold max-lg:sr-only">
          <LogoMark className="-translate-y-0.5 max-[1320px]:hidden" />
          Spark Dashboard
        </h1>
        {pages?.()}
        {!narrow && status}
        <div ref={controlsRef} className="ml-auto flex shrink-0 items-center gap-2" />
        {time}
      </HeaderRow>
      {narrow && statusLine}
    </>
  )
}

const NARROW = '(max-width: 1199px)'

function HeaderRow({ banner, children }: { banner: ReactNode; children: ReactNode }) {
  return (
    <header className="relative z-40 shrink-0 bg-page phone:sticky phone:top-0">
      {/* Over the banner, which the phone's menu opens across. */}
      <div className="relative z-10 flex min-h-12 items-center gap-3 px-3 whitespace-nowrap phone:min-h-14 phone:gap-1 phone:pl-1">
        {children}
      </div>
      {banner}
    </header>
  )
}
