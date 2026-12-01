// Line icons (24px grid, 1.8 stroke) so every control shares one visual language.
const s = d => `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
export const ICON = {
  grid: s('<rect x="3.5" y="3.5" width="17" height="17" rx="2.5"/><path d="M9.2 3.5v17M14.8 3.5v17M3.5 9.2h17M3.5 14.8h17"/>'),
  bolt: s('<path d="M13 2.5 4.5 13.5h6.5l-1 8 8.5-11h-6.5z"/>'),
  wand: s('<path d="M4 20 15 9M13.5 7.5l3 3"/><path d="M17.5 2.5l.6 1.6 1.6.6-1.6.6-.6 1.6-.6-1.6-1.6-.6 1.6-.6zM20 11l.4 1 1 .4-1 .4-.4 1-.4-1-1-.4 1-.4z"/>'),
  x: s('<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>'),
  image: s('<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><circle cx="9" cy="10" r="1.8"/><path d="m20.5 15.5-4.8-4.8-9.2 8.8"/>'),
  camera: s('<path d="M4.5 8h2.8l1.9-2.6h5.6L16.7 8h2.8a1 1 0 0 1 1 1v9.5a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13.4" r="3.4"/>'),
  edit: s('<path d="M4.5 19.5h4l10.3-10.3a1.4 1.4 0 0 0 0-2L16.8 5.2a1.4 1.4 0 0 0-2 0L4.5 15.5z"/><path d="m13.5 6.5 4 4"/>'),
  crop: s('<path d="M6.5 2.5v13a2 2 0 0 0 2 2h13M2.5 6.5h13a2 2 0 0 1 2 2v13"/>'),
  rotate: s('<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M19.5 4v4.5H15"/>'),
  trash: s('<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l.9 12.5h9.2L17.5 7"/>'),
  retake: s('<path d="M4 12a8 8 0 0 1 13.7-5.6L20 8.5"/><path d="M20 4v4.5h-4.5"/><path d="M20 12a8 8 0 0 1-13.7 5.6L4 15.5"/><path d="M4 20v-4.5h4.5"/>'),
  auto: s('<path d="M5.5 19.5 12 4.5l6.5 15M8.2 13.5h7.6"/>'),
  back: s('<path d="m14.5 5.5-6.5 6.5 6.5 6.5"/>'),
  next: s('<path d="m9.5 5.5 6.5 6.5-6.5 6.5"/>'),
  prev: s('<path d="m14.5 5.5-6.5 6.5 6.5 6.5"/>'),
  check: s('<path d="m5 12.5 4.5 4.5L19 7.5"/>'),
  plus: s('<path d="M12 5v14M5 12h14"/>'),
  mic: s('<rect x="9" y="3.5" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v2.5"/>'),
  share: s('<path d="M12 3.5v11M7.5 8 12 3.5 16.5 8"/><path d="M5.5 13v5.5a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V13"/>'),
  folder: s('<path d="M3.5 7.5a2 2 0 0 1 2-2h3.8l2 2h7.2a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>'),
  doc: s('<path d="M6.5 3.5h7.5l3.5 3.5v13.5h-11z"/><path d="M14 3.5V7h3.5M9 12h6M9 15.5h6"/>'),
  sliders: s('<path d="M4 7h9M17 7h3M4 12h3M11 12h9M4 17h11M19 17h1"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="17" r="2"/>'),
  search: s('<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>'),
  scan: s('<path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16"/><path d="M7.5 12h9"/>'),
};
/** Fill every element carrying data-icon="name" (icon goes before its text). */
export function paintIcons(root = document) {
  root.querySelectorAll('[data-icon]').forEach(el => {
    if (!el.querySelector(':scope > svg.ic')) el.insertAdjacentHTML('afterbegin', ICON[el.dataset.icon] || '');
  });
}
