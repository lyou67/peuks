/** Icônes au trait de l'écran (SVG en ligne, couleur du texte). Aucun emoji dans l'interface. */
const svg = (paths: string) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;

export const ICONS = {
  calendar: svg('<rect x="3.5" y="5" width="17" height="15.5" rx="3.5"/><path d="M8 3v4M16 3v4M3.5 10.5h17"/>'),
  users: svg('<circle cx="9" cy="8.5" r="3.5"/><path d="M3 19.5c.3-3.400 2.700-5.500 6-5.500s5.700 2.100 6 5.500M15.5 5.200a3.500 3.500 0 0 1 0 6.600M17.500 14.500c2.100.700 3.300 2.500 3.500 5"/>'),
  store: svg('<path d="M5 11v7.500a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V11M3.500 9l1.700-4.300a2 2 0 0 1 1.900-1.200h9.800a2 2 0 0 1 1.900 1.200L20.500 9a2.800 2.800 0 0 1-5.700 0 2.800 2.800 0 0 1-5.600 0 2.800 2.800 0 0 1-5.700 0z"/><path d="M10 20.500V16a2 2 0 0 1 4 0v4.500"/>'),
  chart: svg('<path d="M5 20v-7M12 20V4M19 20v-11"/>'),
  settings: svg('<path d="M4 7.500h9M18.500 7.500H20M4 16.500h1.500M11 16.500h9"/><circle cx="15.750" cy="7.500" r="2.750"/><circle cx="8.250" cy="16.500" r="2.750"/>'),
  monitor: svg('<rect x="3" y="4.500" width="18" height="12.500" rx="2.500"/><path d="M8.500 20.500h7M12 17v3.500"/>'),
  sun: svg('<circle cx="12" cy="12" r="4"/><path d="M12 3v1.500M12 19.500V21M3 12h1.500M19.500 12H21M5.600 5.600l1.100 1.100M17.300 17.300l1.100 1.100M18.400 5.600l-1.100 1.100M6.700 17.300l-1.100 1.100"/>'),
  moon: svg('<path d="M20 14.300A8.200 8.200 0 0 1 9.700 4a8.200 8.200 0 1 0 10.300 10.300z"/>'),
  left: svg('<path d="M14.500 5.500 8 12l6.500 6.500"/>'),
  right: svg('<path d="M9.500 5.500 16 12l-6.500 6.500"/>'),
  check: svg('<path d="M5 12.500l4.500 4.500L19 7"/>'),
  close: svg('<path d="M6.500 6.500l11 11M17.500 6.500l-11 11"/>'),
};
