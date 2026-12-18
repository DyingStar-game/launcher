import { useTranslation } from 'react-i18next'
import { ExternalLinkIcon } from 'lucide-react'
import type { ServerStatusValue, StatusComponent } from '@shared/types/game'
import { STATUS_COMPONENTS, summarizeUniverse } from '@lib/universeStatus'
import ServerStatus from '@components/molecules/ServerStatus'
import LabelTooltip from '@components/molecules/LabelTooltip'

export type ServerStatusLinkProps = {
  components: Record<StatusComponent, ServerStatusValue>
  /** Players online, null when not known. */
  players: number | null
  /** The universe itself cannot be reached, whatever its components say. */
  unreachable?: boolean
  /** The status page; without it the summary is plain text. */
  href?: string
}

/**
 * A universe's status: whether it is available, opening the status page, with the players online,
 * then its components in two columns (ADR 0055).
 */
export default function ServerStatusLink({
  components,
  players,
  unreachable = false,
  href
}: ServerStatusLinkProps): React.JSX.Element {
  const { t } = useTranslation()
  const summary = unreachable ? 'unavailable' : summarizeUniverse(components)
  const label = t(`universe.server.summary.${summary}`)

  return (
    <div className="flex shrink-0 flex-col gap-1.5">
      <div className="flex items-center gap-1.5 text-sm whitespace-nowrap">
        {href ? (
          <LabelTooltip label={t('universe.server.openStatus')} side="top">
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex w-fit items-center gap-1.5 rounded-sm text-ds-text outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {label}
              <span className="inline-flex text-ds-muted">
                <ExternalLinkIcon className="size-3" aria-hidden="true" />
              </span>
            </a>
          </LabelTooltip>
        ) : (
          <span className="text-ds-text">{label}</span>
        )}
        {players !== null && summary !== 'unavailable' && (
          <span className="text-ds-muted">· {t('universe.game.players', { count: players })}</span>
        )}
      </div>
      <ul className="grid grid-flow-col grid-rows-3 gap-x-4 gap-y-0.5 text-xs text-ds-muted">
        {STATUS_COMPONENTS.map((component) => {
          const state = t(`universe.game.status.${components[component]}`)
          return (
            <li key={component} className="flex">
              <LabelTooltip label={state} side="top">
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                  <ServerStatus status={components[component]} />
                  {t(`universe.server.components.${component}`)}
                  <span className="sr-only">: {state}</span>
                </span>
              </LabelTooltip>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
