/**
 * What the operator is told when the dashboard is not showing their saved
 * configuration, or cannot save a new one.
 *
 * These exist because the alternative failure modes are all silent: a blank
 * screen, a preset that looks like someone deleted the layout, or edits that
 * vanish on the next reload. Each notice names the problem and says what is
 * being shown instead, so the dashboard is still worth reading while it is
 * degraded.
 */

import { Info } from 'lucide-react'
import type { ConfigurationNotice } from '@/lib/dashboard/notices'

export function ConfigurationNotices({ notices }: { notices: ConfigurationNotice[] }) {
  if (notices.length === 0) return null

  return (
    <div className="mx-2 mb-2 flex shrink-0 flex-col gap-1">
      {notices.map((notice) => {
        const { title, detail } = describe(notice)
        return (
          <div
            key={notice.kind}
            role="alert"
            className="flex gap-2 rounded-sm bg-panel px-3 py-[7px]"
          >
            <Info aria-hidden className="mt-px" />
            <p>
              <strong>{title}</strong> {detail}
            </p>
          </div>
        )
      })}
    </div>
  )
}

interface NoticeText {
  title: string
  detail: string
}

function describe(notice: ConfigurationNotice): NoticeText {
  switch (notice.kind) {
    case 'newer-version':
      return {
        title: 'Saved dashboard configuration is from a newer version.',
        detail:
          `It was written at configuration version ${notice.documentVersion}, and this build ` +
          `reads version ${notice.supportedVersion}. The default dashboard is shown instead. ` +
          'Saving replaces the stored configuration.',
      }
    case 'unsupported-version':
      return {
        title: 'Saved dashboard configuration is too old to read.',
        detail:
          `It is at configuration version ${notice.documentVersion}, which this build ` +
          `(version ${notice.supportedVersion}) can no longer bring forward. The default ` +
          'dashboard is shown instead.',
      }
    case 'unreadable':
      return {
        title: 'Saved dashboard configuration could not be read.',
        detail:
          'The server could not read the stored document, or it is damaged. The default ' +
          'dashboard is shown instead, and saving replaces the stored configuration.',
      }
    case 'unavailable':
      return {
        title: 'Saved dashboard configuration could not be loaded.',
        detail:
          'The server did not return it. The default dashboard is shown instead, so this is ' +
          'not the layout that is stored.',
      }
    case 'read-only':
      return {
        title: 'The dashboard is read-only.',
        detail:
          "The server's state directory is not writable, so layout changes cannot be saved.",
      }
    case 'save-failed':
      return {
        title: 'Saving the dashboard configuration failed.',
        detail: 'Your changes were not stored. Try saving again.',
      }
    case 'too-large':
      return {
        title: 'The dashboard configuration is too large to save.',
        detail: 'The server refused it for its size. Remove some panels or pages and save again.',
      }
    case 'reset-failed':
      return {
        title: 'Resetting the dashboard configuration failed.',
        detail: 'The stored configuration is still there, and nothing was removed. Try again.',
      }
  }
}
