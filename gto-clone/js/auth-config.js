// Identifiants publics des applications de connexion (ce ne sont pas des secrets).
// Tant qu'un identifiant est vide, le bouton correspondant affiche « pas encore activée ».
//
// Google   : console.cloud.google.com > API et services > Identifiants > ID client OAuth (Application Web).
//            Origines JavaScript autorisées : https://medapex55-coder.github.io et http://localhost:8844
// Microsoft: entra.microsoft.com > Inscriptions d'applications > Nouvelle inscription
//            (comptes de toute organisation + comptes Microsoft personnels).
//            URI de redirection, type « Application monopage » :
//            https://medapex55-coder.github.io/raisemypoker/gto-clone/auth.html et http://localhost:8844/auth.html
export const AUTH_CONFIG = {
  googleClientId: '',
  microsoftClientId: '',
};
