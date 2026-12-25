# Caisse OPTA — PWA & APK Android de gestion coopérative

Application de gestion des membres, de l’épargne et du crédit en **HTG** et **USD** (comptes strictement séparés), fonctionnant **100 % hors-ligne**.

- **PWA installable (HTTPS — Android / iOS / PC)** : https://etrapac.github.io/caisse-opta/
- **Télécharger l’APK Android (v2.0.0 — 303 Ko, Android 7.0+)** : https://etrapac.github.io/caisse-opta/download/caisse-opta-v2.0.0.apk

## Compte initial
- **Identifiant** : `admin`
- **Mot de passe** : `OPTA-ChangeMe-2026`

> Pensez à changer le mot de passe dès la première connexion dans **Paramètres → Sécurité du compte**.

## Nouveautés v2.0.0
- **APK Android autonome** : WebView native hors-ligne avec icône adaptative, sélecteur de fichiers natif, sauvegardes dans *Téléchargements/CaisseOPTA/* et impression native des reçus.
- **Identité & thème personnalisables** : nom, slogan, téléphone, adresse, logo personnalisé et couleur principale.
- **Utilisateurs & rôles** : *Administrateur*, *Trésorier*, *Caissier* et *Comité de crédit*.
- **Intérêts dégressifs** : choix entre **intérêt fixe** et **intérêt dégressif mensuel** (annuité constante) avec échéancier adapté.
- **Synchronisation multi-appareils** : fusion intelligente de sauvegardes JSON + connecteur optionnel REST / Supabase.

## Installer sur téléphone ou ordinateur
- **Android (APK)** : téléchargez `caisse-opta-v2.0.0.apk`, ouvrez-le et autorisez *Installer depuis cette source* si demandé.
- **Android (PWA)** : ouvrez https://etrapac.github.io/caisse-opta/ → **Installer l’application**.
- **iPhone / iPad (Safari)** : ouvrez le lien → **Partager** → **Sur l’écran d’accueil**.
- **PC (Chrome / Edge)** : cliquez sur l’icône d’installation dans la barre d’adresse.

## Notes avant mise en production
- Les données sont stockées localement sur chaque appareil (IndexedDB / localStorage). Utilisez **Paramètres → Fusion intelligente JSON** ou le connecteur Cloud REST/Supabase pour synchroniser plusieurs appareils.
- Pensez à faire des sauvegardes régulières via **Sauvegarder (JSON)**.
