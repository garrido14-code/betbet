import type { SVGProps } from 'react';

type P = SVGProps<SVGSVGElement>;

const base = (props: P) => ({
  width: 22,
  height: 22,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.7,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  ...props,
});

export const IconChat = (props: P) => (
  <svg {...base(props)}>
    <path d="M20 12a8 8 0 0 1-8 8 8.4 8.4 0 0 1-3.2-.6L4 20l1.4-4.1A8 8 0 1 1 20 12Z" />
    <path d="M8.6 12h.01M12 12h.01M15.4 12h.01" />
  </svg>
);

export const IconBall = (props: P) => (
  <svg {...base(props)}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7.2 15.4 9.6 14.1 13.6H9.9L8.6 9.6Z" />
    <path d="M12 3v4.2M4.2 9.4l4.4.2M19.8 9.4l-4.4.2M7.2 20l2.7-6.4M16.8 20l-2.7-6.4" />
  </svg>
);

export const IconLive = (props: P) => (
  <svg {...base(props)}>
    <path d="M3 12h3l2.5-6 4 12 2.5-6H21" />
  </svg>
);

export const IconSlip = (props: P) => (
  <svg {...base(props)}>
    <path d="M5 4h14v5a2 2 0 0 0 0 4v7H5v-7a2 2 0 0 0 0-4Z" />
    <path d="M9 8.5h6M9 12h6M9 15.5h3" />
  </svg>
);

export const IconUser = (props: P) => (
  <svg {...base(props)}>
    <circle cx="12" cy="8.5" r="3.6" />
    <path d="M4.8 20c.8-3.6 3.8-5.4 7.2-5.4s6.4 1.8 7.2 5.4" />
  </svg>
);

export const IconTrophy = (props: P) => (
  <svg {...base(props)}>
    <path d="M7 4h10v3a5 5 0 0 1-10 0Z" />
    <path d="M7 5H4v2a3 3 0 0 0 3 3M17 5h3v2a3 3 0 0 1-3 3" />
    <path d="M12 12v4M8.5 20h7l-1-4h-5Z" />
  </svg>
);

export const IconClose = (props: P) => (
  <svg {...base(props)} width={16} height={16}>
    <path d="M6 6l12 12M18 6 6 18" />
  </svg>
);

export const IconBolt = (props: P) => (
  <svg {...base(props)} width={16} height={16} strokeWidth={2}>
    <path d="M13 2 5 13.5h5L9.5 22 19 10.5h-5.2L13 2Z" fill="currentColor" stroke="none" />
  </svg>
);

export const IconInfo = (props: P) => (
  <svg {...base(props)} width={15} height={15}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 11v5.5M12 7.6v.8" />
  </svg>
);

export const IconRefresh = (props: P) => (
  <svg {...base(props)} width={15} height={15}>
    <path d="M20 11a8 8 0 1 0-2.6 6.5" />
    <path d="M20 5v6h-6" />
  </svg>
);

export const IconTicket = (props: P) => (
  <svg {...base(props)} width={34} height={34}>
    <path d="M4 6.5h16v3.2a2.3 2.3 0 0 0 0 4.6v3.2H4v-3.2a2.3 2.3 0 0 0 0-4.6Z" />
    <path d="M9.5 8v8" strokeDasharray="1.5 2" />
  </svg>
);

export const IconBell = (props: P) => (
  <svg {...base(props)} width={17} height={17}>
    <path d="M6.5 9a5.5 5.5 0 0 1 11 0c0 3.7 1.4 5 1.9 5.5H4.6C5.1 14 6.5 12.7 6.5 9Z" />
    <path d="M10 18a2.2 2.2 0 0 0 4 0" />
  </svg>
);
