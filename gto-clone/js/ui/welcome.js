// Après la création d'un compte : choix du format de table et des couleurs.
// Les deux réglages restent modifiables dans « Mon compte ».
import { h, mount } from './dom.js';
import { THEMES, themeOf, applyTheme } from '../theme.js';
import { getSettings, setSetting } from '../store.js';

export const FORMATS = [
  { value: 6, label: '6-max', text: 'Six joueurs' },
  { value: 8, label: '8-max', text: 'Huit joueurs' },
  { value: 9, label: 'Full ring', text: 'Neuf joueurs' },
  { value: 3, label: '3-max', text: 'BTN, SB et BB' },
];

function choice(on, pick, ...content) {
  return h('button.choice' + (on ? '.on' : ''), { type: 'button', 'aria-pressed': String(on), on: { click: pick } }, ...content);
}

export function formatPicker(redraw) {
  const size = getSettings().tableSize;
  const current = FORMATS.find((f) => f.value === size) || FORMATS[0];
  return h('div',
    h('div.choice-grid', { role: 'group', 'aria-label': 'Format de table' }, FORMATS.map((f) => choice(f === current, () => { setSetting('tableSize', f.value); redraw(); },
      h('strong', f.label), h('span.muted.small', f.text)))),
    current.value > 6 ? h('p.small.muted', 'Les positions avant le LJ n\'ont pas de charts : elles ouvrent la range LJ en plus serré. Le tournoi et l\'analyse de tes mains restent en 6-max.') : null);
}

export function themePicker(redraw) {
  const current = themeOf(getSettings().theme);
  return h('div.choice-grid', { role: 'group', 'aria-label': 'Couleurs du site' }, THEMES.map((t) => choice(t === current, () => { setSetting('theme', t.id); applyTheme(t.id); redraw(); },
    h('span.swatches', { 'aria-hidden': 'true' }, t.colors.map((c) => h('i', { style: { '--c': c } }))), h('strong', t.name))));
}

export function renderWelcome(el) {
  const draw = () => mount(el, h('div.welcome',
    h('h1', 'Bienvenue !'),
    h('p.muted', 'Deux choix pour régler le site à ta façon. Tu pourras les changer dans « Mon compte ».'),
    h('section.panel', h('div.panel-title', '1. Ton format'), formatPicker(draw)),
    h('section.panel', h('div.panel-title', '2. Tes couleurs'), themePicker(draw)),
    h('div.row.end', h('a.btn.primary.lg', { href: '#/account' }, 'Continuer'))));
  draw();
}
