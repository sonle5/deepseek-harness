/** More menu rows: folded Conversation Views, or region entries followed by plugin discovery and creation. */
import { useCallback } from 'react'
import {
  Button, IconCheckOutlineRegular, IconPinOutlineRegular, IconPluginPinwheelOutlineRegular, IconPlusOutlineRegular, MenuItemButton, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import css from './EntryMenu.module.css'

/** Navigation region whose More menu ends with plugin discovery and creation. */
export type EntryRegion = 'sidebar' | 'rightbar'

/** Region identity and footer actions injected into each registration. */
export interface EntryMenuInjected {
  /** Region of this registration; selects analytics attributes and the Creator prompt. */
  readonly region: EntryRegion
  readonly hooks: {
    /** Whether the Plugins page navigation service is present; the discovery row shows only while it is. */
    readonly pluginNavigation: HostObservable<boolean>
  }
  /** Open the Plugins main list. */
  readonly browsePlugins: () => void
  /** Start a Creator draft with this region's prompt without sending it. */
  readonly createPlugin: () => void
}

/** A folded View row's fields; the Conversation header owns the list and the callbacks. */
type ViewMenuContentProps = Pick<PropsRuntime<'conversation.session.header.views.actions'>, 'entries' | 'onOpen' | 'onDismiss'>

/** One entry the Conversation header folds into its More menu. */
type ViewMenuEntry = ViewMenuContentProps['entries'][number]

/**
 * Render one folded View row with its open action bound to the entry.
 * @param props - the entry and the Conversation header's open and dismissal callbacks.
 * @returns the View menu row.
 */
function ViewMenuRow({ entry, onOpen, onDismiss }: {
  readonly entry: ViewMenuEntry
  readonly onOpen: ViewMenuContentProps['onOpen']
  readonly onDismiss: ViewMenuContentProps['onDismiss']
}) {
  const select = useCallback((): void => { onDismiss(); onOpen(entry.id) }, [entry.id, onDismiss, onOpen])
  return <MenuItemButton current={entry.active === true} onSelect={select}>
    <span className={css.entryName}>
      <span className={css.entryTitle}>{entry.label}</span>
      {entry.active === true && <IconCheckOutlineRegular size={16} className={css.activeMark} />}
    </span>
  </MenuItemButton>
}

/**
 * Render the Views folded out of the Conversation header, marking the active one.
 * @param props - Folded Views, selection, and dismissal from the header.
 * @returns One menu row per folded View.
 */
export function ViewMenuContent({ entries, onOpen, onDismiss }: ViewMenuContentProps) {
  return <>
    {entries.map(entry => <ViewMenuRow key={entry.id} entry={entry} onOpen={onOpen} onDismiss={onDismiss} />)}
  </>
}

// The two region owners declare the same fields; the sidebar's slot names them.
type EntryMenuContentProps = PropsRuntime<'sidebar.panellist.actions'>
  & PropsRenderFactories & PropsLocale<'entryCustomization'> & InjectFace<EntryMenuInjected>

/** One entry the region's More menu lists. */
type EntryMenuEntry = EntryMenuContentProps['entries'][number]

/**
 * Render one listed entry with its open and pin actions bound to that entry.
 * @param props - the entry, its region, and the region's dismissal, open, pin, and icon rendering.
 * @returns the entry row.
 */
function EntryMenuRow({ entry, region, onDismiss, onOpen, onPinnedChange, t, renderFactorySlot }: {
  readonly entry: EntryMenuEntry
  readonly region: EntryRegion
  readonly onDismiss: EntryMenuContentProps['onDismiss']
  readonly onOpen: EntryMenuContentProps['onOpen']
  readonly onPinnedChange: EntryMenuContentProps['onPinnedChange']
  readonly t: EntryMenuContentProps['t']
  readonly renderFactorySlot: EntryMenuContentProps['renderFactorySlot']
}) {
  const open = useCallback((): void => { onDismiss(); onOpen(entry.id) }, [entry.id, onDismiss, onOpen])
  const pin = useCallback((): void => { onDismiss(); onPinnedChange(entry.id, true) }, [entry.id, onDismiss, onPinnedChange])
  return <div className={region === 'sidebar' ? css.sidebarEntry : undefined}>
    <MenuItemButton current={entry.active === true} icon={region === 'sidebar' ? (
      <span className={css.entryIcon} aria-hidden="true">
        {renderFactorySlot('sidebar.panel.icon', { id: entry.id, size: 16, active: entry.active === true })}
      </span>
    ) : undefined}
    onSelect={open}>
      <span className={css.entryName}>
        <span className={css.entryTitle}>{entry.label}</span>
        {entry.active === true && <IconCheckOutlineRegular size={16} className={css.activeMark} />}
      </span>
    </MenuItemButton>
    {region === 'sidebar' && <span className={css.pinAnchor}>
      <Tooltip label={t('pinTooltip')} side="bottom" align="end" delayMs={500} portal>
        <Button size="sm" role="menuitem" className={css.pinButton} aria-label={t('pin', { name: entry.label })}
          onClick={pin}>
          <IconPinOutlineRegular size={14} />
        </Button>
      </Tooltip>
    </span>}
  </div>
}

/**
 * Render unpinned sidebar entries, followed by discovery and Creator actions.
 * @param props - Owner dismissal callback, injected actions, and localized copy.
 * @returns Menu rows for the region's More menu.
 */
export function EntryMenuContent({
  entries, onOpen, onPinnedChange, region, onDismiss, usePluginNavigation, browsePlugins, createPlugin, t, renderFactorySlot,
}: EntryMenuContentProps) {
  const moreEntries = region === 'sidebar' ? entries.filter(entry => !entry.pinned) : []
  const browsable = usePluginNavigation(present => present)
  const install = useCallback((): void => { onDismiss(); browsePlugins() }, [browsePlugins, onDismiss])
  const create = useCallback((): void => { onDismiss(); createPlugin() }, [createPlugin, onDismiss])
  return <>
    {moreEntries.map(entry => <EntryMenuRow key={entry.id} entry={entry} region={region} onDismiss={onDismiss}
      onOpen={onOpen} onPinnedChange={onPinnedChange} t={t} renderFactorySlot={renderFactorySlot} />)}
    {browsable && <MenuItemButton separatorBefore={moreEntries.length > 0} icon={<IconPluginPinwheelOutlineRegular size={16} />}
      onSelect={install}>
      {t('install')}
    </MenuItemButton>}
    <MenuItemButton icon={<IconPlusOutlineRegular size={16} />} separatorBefore={!browsable && moreEntries.length > 0}
      onSelect={create}>
      {t('create')}
    </MenuItemButton>
  </>
}
