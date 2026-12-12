interface IconProps {
  name: string
  size?: number
}

const paths: Record<string, string> = {
  dashboard: 'M4 13h6V4H4v9Zm0 7h6v-5H4v5Zm10 0h6V11h-6v9Zm0-16v5h6V4h-6Z',
  maps: 'M9 4 3 6v15l6-2 6 2 6-2V4l-6 2-6-2Zm0 0v15m6-13v15',
  devices: 'M4 5h16v10H4V5Zm5 14h6m-3-4v4M8 9h3m2 0h3',
  services: 'M12 3v3m0 12v3M3 12h3m12 0h3M5.6 5.6l2.1 2.1m8.6 8.6 2.1 2.1m0-12.8-2.1 2.1m-8.6 8.6-2.1 2.1M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',
  security: 'M12 3 4 6v6c0 5 3.4 8 8 9 4.6-1 8-4 8-9V6l-8-3Zm0 5v5m0 3v.5',
  events: 'M5 4h14v16H5V4Zm3 4h8M8 12h8M8 16h5',
  notifications: 'M6 9a6 6 0 1 1 12 0c0 5 2 6 2 6H4s2-1 2-6Zm4 9a2 2 0 0 0 4 0',
  agents: 'M12 4v3m-4 5h8v6H8v-6Zm-3 0h3m5 0h3M10 18v2m4-2v2M12 4a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3Z',
  settings: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Zm8 3 2-1-2-3-2 .5-1.5-1L16 5h-4l-.5 2.5-1.5 1L8 8 6 11l2 1v2l-2 1 2 3 2-.5 1.5 1L12 21h4l.5-2.5 1.5-1 2 .5 2-3-2-1v-2Z',
  menu: 'M4 6h16M4 12h16M4 18h16',
  close: 'm6 6 12 12M18 6 6 18',
  sun: 'M12 4V2m0 20v-2m8-8h2M2 12h2m13.7-5.7 1.4-1.4M4.9 19.1l1.4-1.4m0-11.4L4.9 4.9m14.2 14.2-1.4-1.4M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z',
  moon: 'M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5Z',
  logout: 'M15 4h4v16h-4M10 8l-4 4 4 4m-4-4h10',
  plus: 'M12 5v14M5 12h14',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm5 12 5 5',
  trash: 'M4 7h16M9 7V4h6v3m-8 0 1 14h8l1-14M10 11v6m4-6v6',
  link: 'M10 13a5 5 0 0 0 7 0l2-2a5 5 0 0 0-7-7l-1 1m-1 6a5 5 0 0 1-7 0 5 5 0 0 1 0-7l2-2a5 5 0 0 1 7 0',
  fit: 'M4 9V4h5M20 9V4h-5M4 15v5h5m11-5v5h-5',
  undo: 'M9 7 4 12l5 5M4 12h9a7 7 0 0 1 7 7',
  redo: 'm15 7 5 5-5 5m5-5h-9a7 7 0 0 0-7 7',
  edit: 'M4 20h4L20 8l-4-4L4 16v4Zm10-14 4 4',
  operation: 'M4 12h4l2-7 4 14 2-7h4',
  fullscreen: 'M4 9V4h5M20 9V4h-5M4 15v5h5m11-5v5h-5',
  chevronLeft: 'm15 6-6 6 6 6',
  external: 'M14 4h6v6m0-6-9 9M18 14v6H4V6h6',
  shield: 'M12 3 4 6v6c0 5 3.4 8 8 9 4.6-1 8-4 8-9V6l-8-3Z',
  alert: 'M12 3 2 21h20L12 3Zm0 6v6m0 3v.5',
  globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm-9 9h18M12 3c2.5 2.4 4 5.6 4 9s-1.5 6.6-4 9c-2.5-2.4-4-5.6-4-9s1.5-6.6 4-9Z',
  check: 'm4 12 5 5L20 6',
  server: 'M4 4h16v6H4V4Zm0 10h16v6H4v-6Zm3-7h.5m-.5 10h.5',
  wifi: 'M3 9a15 15 0 0 1 18 0M6 13a10 10 0 0 1 12 0m-9 4a5 5 0 0 1 6 0M12 20h.5',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7.5 8a7.5 7.5 0 0 1 15 0',
  plug: 'M9 3v6m6-6v6M6 9h12v3a6 6 0 0 1-12 0V9Zm6 9v3',
  // Device glyphs for the map node (one per device class, picked by
  // pickDeviceIcon in flow/DeviceNode.tsx).
  devMikrotik: 'M3 15h18v4a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 19v-4ZM6 17.5h.01M9.5 17.5h.01M13 17.5h.01M18 17.5h.01M6 15V9.5M12 15V6M18 15V9.5M9.5 8.5 12 6l2.5 2.5',
  devRouter: 'M3 14h18v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4ZM7 14V7M5 9l2-2 2 2M17 7v7M15 12l2 2 2-2',
  devSwitch: 'M3 8h18v9H3V8ZM6 14h.01M9 14h.01M12 14h.01M15 14h.01M18 14h.01M8 5h8M14 3l2 2-2 2',
  devFirewall: 'M12 3 4 6v6c0 5 3.4 8 8 9 4.6-1 8-4 8-9V6l-8-3ZM12 9.5c1.4 1.3 2 2.5 2 3.6a2 2 0 1 1-4 0c0-1.1.6-2.3 2-3.6Z',
  devAp: 'M4 16h16v3a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-3Zm4.5-2.5a5 5 0 0 1 7 0M6 11a8.5 8.5 0 0 1 12 0',
  devPrinter: 'M6 9V2h12v7M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M6 14h12v8H6v-8Z',
  devServer: 'M4 4h16v6H4V4Zm0 10h16v6H4v-6ZM7 7h.01M11 7h.01M15 7h.01M7 17h.01M11 17h.01M15 17h.01',
  devDatabase: 'M5 6c0 1.66 3.13 3 7 3s7-1.34 7-3-3.13-3-7-3-7 1.34-7 3Zm0 0v6c0 1.66 3.13 3 7 3s7-1.34 7-3V6M5 12v6c0 1.66 3.13 3 7 3s7-1.34 7-3v-6',
  devNas: 'M7 3h10a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm2 5h6M9 11.5h6M9 15h6M15.5 18h.01',
  devPc: 'M4 4h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1ZM12 16v5M8 21h8',
  devCamera: 'M3 8a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8Zm13 2 5-3v10l-5-3v-4ZM8.5 12a1.5 1.5 0 1 0 3 0 1.5 1.5 0 0 0-3 0Z',
  devPhone: 'M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2Z',
  devUps: 'M6 4h12a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Zm6 4-2.5 4.5H12L11 16l3.5-5H12l0-3Z',
  devAntenna: 'M12 20v-8m-3 8h6M12 12a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM8.5 7.5a5 5 0 0 1 7 0M5.5 5a9 9 0 0 1 13 0',
  devCloud: 'M6.5 19h11a4 4 0 0 0 .9-7.9A5.5 5.5 0 0 0 7.7 8.4 4.2 4.2 0 0 0 6.5 19Z',
  devGeneric: 'M8 8h8v8H8V8ZM3 11h5M3 14h5M16 11h5M16 14h5M11 3v5M14 3v5M11 16v5M14 16v5',
  refresh: 'M20 11a8 8 0 0 0-14.5-4.5L3 9m0-5v5h5M4 13a8 8 0 0 0 14.5 4.5L21 15m0 5v-5h-5',
  expand: 'M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7',
  collapse: 'M4 14h6v6M20 10h-6V4M14 10l7-7M10 14l-7 7',
  cpu: 'M9 9h6v6H9V9ZM4 9h2M4 15h2M18 9h2M18 15h2M9 4v2M15 4v2M9 18v2M15 18v2M6 6h12v12H6V6Z',
  network: 'M12 3v5m0 0a3 3 0 1 0 0 6 3 3 0 0 0 0-6Zm-7 8h14M5 16v3m7-5v5m7-3v3',
}

export function Icon({ name, size = 18 }: IconProps) {
  const path = paths[name] ?? paths.dashboard
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={path} />
    </svg>
  )
}
