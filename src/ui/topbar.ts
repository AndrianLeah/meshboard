// Top bars: the board (home, title, board menu) on the left; people and Share on the right.
import { h, iconButton, button, logo, avatar, avatarStack, input, showMenu } from './ds/index.ts'
import { DEFAULT_TITLE } from '../core/schema.ts'
import { initials, userColor } from '../core/identity.ts'
import type { Commands } from '../commands/registry.ts'

const MAX_AVATARS = 5

export function createTopbar({ commands, onTitle }: { commands: Commands; onTitle: (title: string) => void }) {
  const home = h(
    'button',
    {
      type: 'button',
      class: 'topbar__home',
      'aria-label': 'All boards',
      'data-tooltip': 'All boards',
      onClick: () => commands.run('home'),
    },
    logo(28),
  )
  const title = input({
    quiet: true,
    class: 'topbar__title',
    maxlength: 80,
    'aria-label': 'Board title',
    placeholder: DEFAULT_TITLE,
  })
  title.addEventListener('change', () => onTitle(title.value))
  title.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === 'Escape') title.blur()
  })
  const more = iconButton({ icon: 'more', label: 'Board menu', compact: true, 'aria-haspopup': 'menu' })
  more.addEventListener('click', () =>
    showMenu(
      [
        commands.menuItem('export'),
        commands.menuItem('import'),
        'separator',
        commands.menuItem('rename'),
        commands.menuItem('shortcuts'),
        commands.isEnabled('install') && commands.menuItem('install'),
        'separator',
        commands.menuItem('home'),
      ],
      { anchor: more, placement: 'bottom', align: 'start', label: 'Board menu' },
    ),
  )

  const people = h('div', { class: 'topbar__people' })
  const badge = h('span', { class: 'topbar__badge ds-caption', hidden: true })
  const setBadge = (text: string, title: string) => {
    badge.textContent = text
    badge.title = title
    badge.hidden = false
  }
  const live = h('span', { class: 'ds-visually-hidden', role: 'status' })
  const share = button({
    label: 'Share',
    icon: 'link',
    variant: 'primary',
    collapsible: true,
    onClick: () => commands.run('share'),
  })

  const root = h(
    'header',
    { class: 'topbar' },
    h('div', { class: 'ds-panel ds-bar topbar__board' }, home, title, more),
    h('div', { class: 'ds-panel ds-bar ds-bar--spaced topbar__share' }, badge, people, live, share),
  )

  return {
    root,
    /** A word about this board next to who's here, for as long as it's true. */
    setBadge,
    /** A viewer's board: the title can't be changed and a badge says so. */
    setReadOnly() {
      title.disabled = true
      setBadge('View only', 'You can look at this board but not change it')
    },
    setTitle(t: string) {
      if (document.activeElement !== title) title.value = t === DEFAULT_TITLE ? '' : t
    },
    /** Who's here (user id → name, me first). */
    setPeople(people_: Map<string, string>, meId: string) {
      const list = [...people_]
      const shown = list.slice(0, MAX_AVATARS).map(([uid, name]) =>
        avatar({
          initials: initials(name),
          color: userColor(uid),
          title: uid === meId ? `${name} (you)` : name || 'Anonymous',
        }),
      )
      if (list.length > MAX_AVATARS)
        shown.push(avatar({ initials: `+${list.length - MAX_AVATARS}`, title: `${list.length - MAX_AVATARS} more` }))
      people.replaceChildren(avatarStack(shown))
      live.textContent = list.length > 1 ? `${list.length} online` : 'Just you'
      root.classList.toggle('is-live', list.length > 1)
    },
  }
}
