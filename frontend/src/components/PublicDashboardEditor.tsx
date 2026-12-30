import { ArrowLeft, ExternalLink, Globe } from 'lucide-react'
import { useDashboardConfiguration } from '@/hooks/useDashboardConfiguration'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { PRIVATE_SITE } from '@/lib/site'
import { EditedDashboard } from './EditedDashboard'
import { PHONE } from './grid/breakpoint'
import { PageMessage } from './PageMessage'
import { IconOrRowLink } from './ui/controls'

/** A page load, so that nothing kept of one feed is there for the other. */
const PRIVATE_HREF = `${PRIVATE_SITE.basePath}/`
const BACK = 'Back to private dashboard'
const OPEN = 'Open public address'

/**
 * Where the operator changes what visitors of the public address see.
 *
 * It looks like their own dashboard, so for as long as it is open a banner says
 * which one it is. The links out of it are in that banner, or in the menu of a
 * phone, where the banner has no room for them.
 */
export function PublicDashboardEditor({ pageId }: { pageId: string | null }) {
  const configuration = useDashboardConfiguration()
  const { publicPort } = configuration
  const phone = useMediaQuery(PHONE)

  if (publicPort === null) return <PublicDashboardOff />

  // Not known while it loads, nor where the server cannot be reached.
  const open = publicPort && {
    href: `http://${window.location.hostname}:${publicPort}/`,
    target: '_blank',
    rel: 'noreferrer',
  }
  return (
    <EditedDashboard
      pageId={pageId}
      configuration={configuration}
      banner={
        <div className="mx-2 mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-sm bg-panel px-3 py-[7px] phone:text-xs">
          <p className="flex min-w-0 flex-1 gap-2">
            <Globe aria-hidden className="mt-px shrink-0" />
            <span>
              <strong>Public dashboard.</strong> Anyone can see it
              {publicPort && ` on port ${publicPort}`}.
            </span>
          </p>
          {!phone && (
            <>
              {open && (
                <a {...open} className={BANNER_LINK}>
                  {OPEN}
                  <ExternalLink aria-hidden />
                </a>
              )}
              <a href={PRIVATE_HREF} className={BANNER_LINK}>
                {BACK}
              </a>
            </>
          )}
        </div>
      }
      tools={
        phone && (
          <>
            <IconOrRowLink label={BACK} href={PRIVATE_HREF}>
              <ArrowLeft aria-hidden />
            </IconOrRowLink>
            {open && (
              <IconOrRowLink label={OPEN} {...open}>
                <ExternalLink aria-hidden />
              </IconOrRowLink>
            )}
          </>
        )
      }
    />
  )
}

const BANNER_LINK = 'inline-flex items-center gap-1.5 underline underline-offset-2'

/** The server was started without one, and then has no feed for it either. */
function PublicDashboardOff() {
  return (
    <main className="h-dvh">
      <PageMessage title="The public dashboard is off">
        <p className="text-ink-2">
          Start the server with <code>--public-port</code> and a port.
        </p>
        <p>
          <a href={PRIVATE_HREF} className="underline underline-offset-2">
            {BACK}
          </a>
        </p>
      </PageMessage>
    </main>
  )
}
