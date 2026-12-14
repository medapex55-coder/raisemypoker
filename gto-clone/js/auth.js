// Comptes du site, sans serveur : tout est gardé dans ce navigateur.
// - E-mail + mot de passe (le mot de passe n'est jamais stocké, seulement son empreinte) ;
// - Google ou Microsoft (Outlook) quand leurs identifiants sont renseignés ;
// - « sans compte », qui utilise les données déjà présentes dans ce navigateur.
// Chaque compte a ses propres données : les modules de stockage ajoutent SUFFIX
// à leurs noms. SUFFIX est fixé au chargement, donc on recharge la page après
// une connexion ou une déconnexion.
// Ce n'est pas une barrière de sécurité : qui a accès à ce navigateur peut lire les données.
// La suite de tests charge l'app avec ?test=1 et passe sans connexion.
import { AUTH_CONFIG } from './auth-config.js';

const KEY = 'rmp.auth';
const ACCOUNTS_KEY = 'rmp.accounts';
const TEST = /[?&]test=1/.test(globalThis.location?.search || '');
const GOOGLE_SDK = 'https://accounts.google.com/gsi/client';
const MSAL_SDK = 'https://cdn.jsdelivr.net/npm/@azure/msal-browser@2.38.3/lib/msal-browser.min.js';

function load(key) {
  try { return JSON.parse(localStorage.getItem(key)) || null; } catch { return null; }
}
let user = load(KEY);

export const normalizeEmail = (s) => String(s || '').trim().toLowerCase();
export const SUFFIX = !TEST && user && user.provider !== 'guest' && user.email ? ':' + normalizeEmail(user.email) : '';

function remember(u) {
  try { localStorage.setItem(KEY, JSON.stringify(u)); } catch { throw new Error('Le navigateur bloque le stockage : impossible de se connecter.'); }
  user = u;
  return u;
}

export const getUser = () => user;
export const needsSignIn = () => !TEST && !user;
export const isConfigured = (provider) => !!AUTH_CONFIG[provider + 'ClientId'];
export const continueAsGuest = () => remember({ provider: 'guest', name: 'Invité' });
export function signOut() {
  user = null;
  try { localStorage.removeItem(KEY); } catch { /* rien à effacer */ }
}

// ---------- compte e-mail ----------
export const MIN_PASSWORD = 8;
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
async function fingerprint(password, salt) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode(salt), iterations: 210000 }, key, 256));
}

export async function createAccount({ name, email, password }) {
  const id = normalizeEmail(email);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(id)) throw new Error('Adresse e-mail invalide.');
  if (String(password).length < MIN_PASSWORD) throw new Error(`Mot de passe trop court : ${MIN_PASSWORD} caractères minimum.`);
  const accounts = load(ACCOUNTS_KEY) || {};
  if (accounts[id]) throw new Error('Un compte existe déjà avec cet e-mail dans ce navigateur. Connecte-toi.');
  const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
  accounts[id] = { name: String(name || '').trim() || id.split('@')[0], salt, hash: await fingerprint(password, salt), createdAt: new Date().toISOString() };
  try { localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(accounts)); } catch { throw new Error('Stockage du navigateur plein ou bloqué : le compte n\'a pas été créé.'); }
  return remember({ provider: 'email', name: accounts[id].name, email: id });
}

export async function signInEmail({ email, password }) {
  const id = normalizeEmail(email);
  const account = (load(ACCOUNTS_KEY) || {})[id];
  if (!account) throw new Error('Aucun compte avec cet e-mail dans ce navigateur. Crée-le avec « Créer un compte ».');
  if ((await fingerprint(password, account.salt)) !== account.hash) throw new Error('Mot de passe incorrect.');
  return remember({ provider: 'email', name: account.name, email: id });
}

// ---------- Google et Microsoft ----------
const scripts = new Map();
function loadScript(src) {
  if (!scripts.has(src)) {
    scripts.set(src, new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = resolve;
      s.onerror = () => { scripts.delete(src); reject(new Error('Impossible de joindre le service de connexion. Vérifie ta connexion internet.')); };
      document.head.append(s);
    }));
  }
  return scripts.get(src);
}

// Charge les SDK dès l'affichage de la page : la fenêtre de connexion doit s'ouvrir
// directement au clic, sinon le navigateur la bloque.
export function preload() {
  if (isConfigured('google')) loadScript(GOOGLE_SDK).catch(() => {});
  if (isConfigured('microsoft')) loadScript(MSAL_SDK).catch(() => {});
}

// Renvoie l'utilisateur connecté, ou null si la fenêtre a été fermée sans choisir de compte.
export async function signIn(provider) {
  if (!isConfigured(provider)) throw new Error(`La connexion ${provider === 'google' ? 'Google' : 'Outlook'} n'est pas encore activée sur ce site.`);
  return provider === 'google' ? signInGoogle() : signInMicrosoft();
}

async function signInGoogle() {
  await loadScript(GOOGLE_SDK);
  const token = await new Promise((resolve, reject) => {
    window.google.accounts.oauth2.initTokenClient({
      client_id: AUTH_CONFIG.googleClientId,
      scope: 'openid email profile',
      prompt: 'select_account',
      callback: (r) => (r.error ? (r.error === 'access_denied' ? resolve(null) : reject(new Error(r.error_description || r.error))) : resolve(r.access_token)),
      error_callback: (e) => (e.type === 'popup_closed' ? resolve(null) : reject(new Error(e.type === 'popup_failed_to_open' ? 'Le navigateur a bloqué la fenêtre de connexion. Autorise les pop-ups pour ce site.' : e.message || e.type))),
    }).requestAccessToken();
  });
  if (!token) return null;
  const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error('Google n\'a pas renvoyé le profil. Réessaie.');
  const p = await res.json();
  return remember({ provider: 'google', name: p.name || p.email, email: p.email, picture: p.picture });
}

async function signInMicrosoft() {
  await loadScript(MSAL_SDK);
  const pca = new window.msal.PublicClientApplication({
    auth: {
      clientId: AUTH_CONFIG.microsoftClientId,
      authority: 'https://login.microsoftonline.com/common',
      redirectUri: new URL('auth.html', location.href).href,
    },
    cache: { cacheLocation: 'sessionStorage' },
  });
  try {
    const res = await pca.loginPopup({ scopes: ['openid', 'profile', 'email'], prompt: 'select_account' });
    return remember({ provider: 'microsoft', name: res.account.name || res.account.username, email: res.account.username });
  } catch (e) {
    if (e.errorCode === 'user_cancelled') return null;
    if (e.errorCode === 'popup_window_error' || e.errorCode === 'empty_window_error') throw new Error('Le navigateur a bloqué la fenêtre de connexion. Autorise les pop-ups pour ce site.');
    throw new Error(e.errorMessage || e.message || 'La connexion Outlook a échoué.');
  }
}
