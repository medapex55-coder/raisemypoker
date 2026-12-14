// Page d'accueil affichée tant que le joueur n'est pas connecté.
import { h, mount } from './dom.js';
import { Logo } from './components.js';
import { signIn, signInEmail, createAccount, continueAsGuest, isConfigured, preload, MIN_PASSWORD } from '../auth.js';

const GOOGLE_ICON = '<svg viewBox="0 0 48 48" width="20" height="20"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.2C12.4 13.7 17.7 9.5 24 9.5z"/><path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.500-4.800 7.200l7.600 5.900c4.400-4.100 7-10.100 7-17.600z"/><path fill="#FBBC05" d="M10.500 28.600c-.500-1.500-.800-3-.800-4.600s.3-3.100.8-4.600l-7.900-6.200C1 16.500 0 20.100 0 24s1 7.500 2.600 10.800l7.900-6.200z"/><path fill="#34A853" d="M24 48c6.500 0 11.900-2.100 15.900-5.800l-7.600-5.900c-2.100 1.400-4.900 2.300-8.300 2.300-6.300 0-11.600-4.200-13.500-9.900l-7.900 6.200C6.500 42.600 14.600 48 24 48z"/></svg>';
const MICROSOFT_ICON = '<svg viewBox="0 0 21 21" width="20" height="20"><rect x="1" y="1" width="9" height="9" fill="#F25022"/><rect x="11" y="1" width="9" height="9" fill="#7FBA00"/><rect x="1" y="11" width="9" height="9" fill="#00A4EF"/><rect x="11" y="11" width="9" height="9" fill="#FFB900"/></svg>';

const FEATURES = [
  { icon: '📚', title: 'Étudie les ranges', text: 'Les stratégies préflop et postflop sur une grille 13×13, spot par spot.' },
  { icon: '🎮', title: 'Entraîne-toi', text: 'Des mains à jouer, en cash ou en tournoi, corrigées décision par décision.' },
  { icon: '🔍', title: 'Trouve tes leaks', text: 'Importe tes mains : le Leakfinder repère les spots à travailler en priorité.' },
];

// onSignedIn(isNew) : l'app recharge la page avec les données du compte.
export function renderLanding(app, onSignedIn) {
  preload();
  let mode = 'login';
  // The password is kept by the browser's own password manager, never by the site.
  const canSave = !!window.PasswordCredential;
  let savePassword = true;
  const card = h('section.landing-card', { 'aria-labelledby': 'landing-signin' });
  const emailInput = h('input.text-input', { type: 'email', name: 'email', id: 'landing-email', autocomplete: 'username', required: true, placeholder: 'toi@exemple.com' });

  const draw = () => {
    const create = mode === 'create';
    const error = h('p.landing-error', { role: 'alert' });
    const name = h('input.text-input', { type: 'text', name: 'name', id: 'landing-name', autocomplete: 'nickname', placeholder: 'Ton prénom ou pseudo' });
    const password = h('input.text-input', { type: 'password', name: 'password', id: 'landing-password', autocomplete: create ? 'new-password' : 'current-password', required: true, minlength: create ? String(MIN_PASSWORD) : null });
    const submit = h('button.btn.primary.lg', { type: 'submit' }, create ? 'Créer mon compte' : 'Se connecter');
    const fail = (e) => { error.textContent = e.message; card.querySelectorAll('button').forEach((b) => { b.disabled = false; }); };
    const busy = () => { error.textContent = ''; card.querySelectorAll('button').forEach((b) => { b.disabled = true; }); };
    const field = (label, input) => h('label.landing-field', { for: input.id }, h('span', label), input);
    const tab = (id, label) => h('button' + (mode === id ? '.on' : ''), { type: 'button', 'aria-pressed': String(mode === id), on: { click: () => { mode = id; draw(); card.querySelector('input')?.focus(); } } }, label);

    const form = h('form.landing-form', { on: { submit: async (e) => {
      e.preventDefault();
      busy();
      const values = { name: name.value, email: emailInput.value, password: password.value };
      try {
        const user = await (create ? createAccount(values) : signInEmail(values));
        if (canSave && savePassword) {
          try { await navigator.credentials.store(new window.PasswordCredential({ id: user.email, password: values.password, name: user.name })); } catch { /* refused: signed in all the same */ }
        }
        onSignedIn(create);
      } catch (err) { fail(err); }
    } } },
      create ? field('Nom', name) : null,
      field('E-mail', emailInput),
      field(create ? `Mot de passe (${MIN_PASSWORD} caractères minimum)` : 'Mot de passe', password),
      canSave
        ? h('label.landing-check', h('input', { type: 'checkbox', checked: savePassword, on: { change: (e) => { savePassword = e.target.checked; } } }), 'Enregistrer mon mot de passe')
        : h('p.muted.small', 'Ton navigateur peut enregistrer ce mot de passe : accepte sa proposition après la connexion.'),
      error,
      submit);

    // Google et Outlook n'apparaissent qu'une fois leurs identifiants renseignés.
    const providers = [['google', GOOGLE_ICON, 'Continuer avec Google'], ['microsoft', MICROSOFT_ICON, 'Continuer avec Outlook']]
      .filter(([p]) => isConfigured(p))
      .map(([p, icon, label]) => h('button.provider-btn', { type: 'button', on: { click: async () => {
        busy();
        try { if (await signIn(p)) return onSignedIn(false); } catch (err) { return fail(err); }
        card.querySelectorAll('button').forEach((b) => { b.disabled = false; });
      } } }, h('span.provider-icon', { 'aria-hidden': 'true', html: icon }), h('span', label)));

    mount(card,
      h('h2#landing-signin', create ? 'Créer un compte' : 'Connexion'),
      h('div.segmented.landing-tabs', tab('login', 'Se connecter'), tab('create', 'Créer un compte')),
      create ? h('p.muted.small', 'Ton compte démarre vide : tu ajoutes ensuite tes charts, tes pseudos et tes mains.') : null,
      form,
      providers.length ? [h('div.landing-or', h('span', 'ou')), providers] : null,
      h('div.landing-or', h('span', 'ou')),
      h('button.btn.ghost.landing-guest', { type: 'button', on: { click: () => { continueAsGuest(); onSignedIn(false); } } }, 'Continuer sans compte'),
      h('p.landing-note.muted.small', 'Le compte et ses données restent dans ce navigateur, sur cet appareil. Un mot de passe oublié ne peut pas être récupéré.'));
  };
  draw();

  mount(app, h('div.landing',
    h('header.landing-head', h('span.brand', Logo(), h('span', 'RaiseMyPoker'))),
    h('main.landing-main',
      h('section.landing-hero',
        h('h1.landing-title', 'Progresse au poker, ', h('em', 'un spot à la fois.')),
        h('p.landing-lead', 'Étudie les ranges, entraîne-toi sur des mains corrigées et repère tes leaks. Tout au même endroit.'),
        h('ul.landing-features', FEATURES.map((f) =>
          h('li', h('span.landing-feature-icon', { 'aria-hidden': 'true' }, f.icon), h('div', h('strong', f.title), h('span', f.text)))))),
      card)));
  document.title = 'Connexion · RaiseMyPoker';
}
