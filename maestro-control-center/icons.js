// Icons for buttons: 20×20 SVG drawn in the button's text color, so they follow its hover and
// disabled colors. A glyph is SVG markup; solid shapes take the svg's fill, outlines use OUTLINE.

const OUTLINE = 'fill="none" stroke="currentColor" stroke-width="1.7"';

export const ICONS = {
  // The Script tab's run buttons.
  upload: '<path d="M10 2l5 5.5h-3.2V13H8.2V7.5H5z"/><rect x="3" y="15" width="14" height="2.5" rx="1"/>',
  run: '<path d="M6 4l10 6-10 6z"/>',
  stop: '<rect x="5" y="5" width="10" height="10" rx="1"/>',
  step: '<path d="M4 4l8 6-8 6z"/><rect x="13" y="4" width="3" height="12" rx="1"/>',
  resume: '<rect x="4" y="4" width="3" height="12" rx="1"/><path d="M8.5 4l8 6-8 6z"/>',
  // Editing and moving things.
  add: '<path d="M8.75 3h2.5v5.75H17v2.5h-5.75V17h-2.5v-5.75H3v-2.5h5.75z"/>',
  trash: '<rect x="3" y="4" width="14" height="2" rx=".5"/><rect x="7.5" y="2" width="5" height="2.5" rx=".5"/>' +
    '<path d="M4.5 7.5h11l-.9 9.6a1 1 0 0 1-1 .9H6.4a1 1 0 0 1-1-.9z"/>',
  copy: `<rect x="2.5" y="2.5" width="10" height="11" rx="1.5" ${OUTLINE}/><rect x="7" y="6.5" width="10.5" height="11.5" rx="1.5"/>`,
  paste: `<rect x="3.5" y="4" width="13" height="14" rx="1.5" ${OUTLINE}/><rect x="6.5" y="2" width="7" height="4" rx="1"/>`,
  save: '<path d="M8.2 2h3.6v6.5H15L10 14 5 8.5h3.2z"/><rect x="3" y="15.5" width="14" height="2.5" rx="1"/>',
  open: '<path d="M2 5a1.5 1.5 0 0 1 1.5-1.5h4l2 2h7A1.5 1.5 0 0 1 18 7v8.5a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 2 15.5z"/>',
  // What a Sequences button acts on: one frame, a row of frames, a sequence (an outline of its
  // frames, one per line).
  frame: '<rect x="5" y="5" width="10" height="10" rx="1.5"/>',
  frames: '<rect x="1" y="6.5" width="5" height="7" rx="1"/><rect x="7.5" y="6.5" width="5" height="7" rx="1"/>' +
    '<rect x="14" y="6.5" width="5" height="7" rx="1"/>',
  sequence: `<rect x="3.5" y="2.5" width="13" height="15" rx="1.5" ${OUTLINE}/>` +
    `<path d="M6.5 7h7M6.5 10h7M6.5 13h4.5" ${OUTLINE}/>`,
};

const svg = (glyph, size) =>
  `<svg viewBox="0 0 20 20" width="${size}" height="${size}" aria-hidden="true" fill="currentColor">${glyph}</svg>`;

// A button showing only an icon: the label is its tooltip and what screen readers announce.
export const iconButton = (id, label, icon, { cls = "icon", size = 18, disabled = false } = {}) =>
  `<button id="${id}" class="${cls}" title="${label}" aria-label="${label}"${disabled ? " disabled" : ""}>` +
  `${svg(icon, size)}</button>`;

// Icons drawn side by side before a label: [ICONS.copy, ICONS.frames] reads "copy frames".
export const glyphs = (icons) => `<span class="glyphs">${icons.map(g => svg(g, 16)).join("")}</span>`;

// A slim button with icons before its text. The text is in a .label span, so code that
// changes it (a "Click again" confirmation) leaves the icons alone.
export const labeledButton = (id, icons, text, { title = "", disabled = false } = {}) =>
  `<button id="${id}" class="slim with-icon"${title ? ` title="${title}"` : ""}${disabled ? " disabled" : ""}>` +
  `${glyphs(icons)}<span class="label">${text}</span></button>`;
