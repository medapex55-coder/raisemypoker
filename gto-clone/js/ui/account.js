// « Mon compte » : tout ce qui se configure pour le compte connecté (charts,
// récupération des mains, pseudos). Chaque compte a ses propres réglages.
import { h, mount, toast } from './dom.js';
import { Segmented } from './components.js';
import { gatewayPanel } from './mydata.js';
import { openChartImport } from './chart-import.js';
import { formatPicker, themePicker } from './welcome.js';
import { getUser } from '../auth.js';
import { getSettings, setSetting } from '../store.js';
import { getScreenNames, setScreenNames } from '../data/datastore.js';
import { getUserCharts, userChartsReady } from '../data/user-charts.js';
import { setSiteCharts } from '../engine/strategy.js';

export function renderAccount(el) {
  const u = getUser();
  const draw = () => {
    if (!el.isConnected) return;
    const count = getUserCharts().length;
    mount(el, h('div.data-page.account-page',
      h('h1', 'Mon compte'),
      h('p.muted', u?.email ? `${u.name} · ${u.email}` : 'Utilisation sans compte', '. Ces réglages et tes données restent dans ce navigateur.'),
      h('section.panel', h('div.panel-title', 'Format et couleurs'), formatPicker(draw), themePicker(draw)),
      h('section.panel', h('div.panel-title', '1. Tes charts'),
        h('p.small', count ? `${count} charte${count > 1 ? 's' : ''} importée${count > 1 ? 's' : ''}. Elles passent avant les charts de base.` : 'Aucune charte importée pour l\'instant.'),
        h('div.field', h('div.field-label', 'Charts de base'), Segmented('Charts de base', [{ value: 'mine', label: 'Génériques' }, { value: 'site', label: 'Celles du site' }], getSettings().baseCharts, (v) => { setSetting('baseCharts', v); setSiteCharts(v === 'site'); draw(); })),
        h('p.muted.small', getSettings().baseCharts === 'site'
          ? 'Les spots sans charte importée suivent les charts fournies avec le site.'
          : 'Les spots sans charte importée suivent des ranges génériques (les meilleures mains d\'abord), à remplacer par les tiennes.'),
        h('div.row.gap.wrap', h('button.btn.primary', { type: 'button', on: { click: () => openChartImport(draw) } }, 'Importer mes charts'))),
      h('section.panel', h('div.panel-title', '2. Tes pseudos en salle'),
        h('p.small.muted', 'Pour te reconnaître dans tes historiques. Sépare plusieurs pseudos par une virgule.'),
        h('input.text-input', { type: 'text', value: getScreenNames().join(', '), placeholder: 'ex. MonPseudo', 'aria-label': 'Mes pseudos', on: { change: (e) => { setScreenNames(e.target.value.split(',').map((s) => s.trim()).filter(Boolean)); toast('Pseudos enregistrés'); } } })),
      h('h2', '3. Récupération de tes mains'),
      gatewayPanel('winamax', draw),
      gatewayPanel('pokerstars', draw),
      h('div.row.gap.wrap', h('a.btn.secondary', { href: '#/data' }, 'Importer des fichiers à la main'), h('a.btn.primary', { href: '#/study' }, 'Terminé'))));
  };
  mount(el, h('p.muted', 'Chargement…'));
  userChartsReady.then(draw, draw);
}
