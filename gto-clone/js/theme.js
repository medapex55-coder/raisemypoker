// Les trois palettes du site (css/themes.css). La première est celle de
// css/tokens.css et css/app.css ; les deux autres la remplacent.
export const THEMES = [
  { id: 'or', name: 'Marron & or', colors: ['#160f0a', '#ffc933', '#5c3d24'] },
  { id: 'violet', name: 'Nuit violette', colors: ['#0e0b24', '#a78bfa', '#f472b6'] },
  { id: 'emeraude', name: 'Émeraude', colors: ['#07130f', '#34d399', '#1d5a4b'] },
];
export const themeOf = (id) => THEMES.find((t) => t.id === id) || THEMES[0];
export function applyTheme(id) {
  document.documentElement.dataset.theme = themeOf(id).id;
}
