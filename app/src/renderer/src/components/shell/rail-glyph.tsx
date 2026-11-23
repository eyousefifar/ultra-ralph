import type { ReactNode } from 'react'
import type { TabId } from './tab-ids'

// Inline SVG glyphs traced from design/ui. Shared by the icon rail and the wordmark.
export function Glyph({ id }: { id: TabId }): ReactNode {
  const common = {
    width: 18,
    height: 18,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.6,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
  } as const
  switch (id) {
    case 'chat':
      return (
        <svg {...common}>
          <path d="M5.5 16.2 4 19.2V7.4A2.4 2.4 0 0 1 6.4 5h11.2A2.4 2.4 0 0 1 20 7.4v6.4a2.4 2.4 0 0 1-2.4 2.4H5.5z" />
        </svg>
      )
    case 'graph':
      return (
        <svg {...common}>
          <circle cx="6.5" cy="12" r="2.2" />
          <circle cx="17" cy="5.5" r="2.2" />
          <circle cx="17" cy="18.5" r="2.2" />
          <path d="M8.4 10.9l6.5-4.1M8.4 13.1l6.5 4.1" />
        </svg>
      )
    case 'timeline':
      return (
        <svg {...common}>
          <path d="M4 7h16M4 12h16M4 17h16" />
          <circle cx="15" cy="7" r="1.9" />
          <circle cx="15" cy="12" r="1.9" />
          <circle cx="9" cy="17" r="1.9" fill="currentColor" stroke="none" />
        </svg>
      )
    case 'execution':
      return (
        <svg {...common}>
          <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
          <path d="M7.5 9.5l3.5 2.8-3.5 2.8M12.8 15.4h4" />
        </svg>
      )
    case 'studio':
      return (
        <svg {...common}>
          <path d="M7 17l.8-3.2 7.4-7.4a1.8 1.8 0 0 1 2.6 2.6L10.2 16.2 7 17z" />
          <path d="M13.5 8l2.5 2.5" />
        </svg>
      )
    case 'memory':
      return (
        <svg {...common}>
          <ellipse cx="12" cy="7" rx="6.5" ry="2.2" />
          <path d="M5.5 7v9.5c0 1.3 2.9 2.3 6.5 2.3s6.5-1 6.5-2.3V7" />
          <path d="M5.5 11.8c0 1.3 2.9 2.3 6.5 2.3s6.5-1 6.5-2.3" />
        </svg>
      )
  }
}
