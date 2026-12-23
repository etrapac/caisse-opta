# Caisse OPTA — Application PWA de gestion coopérative

Application web progressive (**PWA**) hors-ligne pour la gestion des membres, de l’épargne et du crédit en **HTG** et **USD** (comptes strictement séparés).

- **URL d’installation (HTTPS)** : https://etrapac.github.io/caisse-opta/

## Compte initial
- **Identifiant** : `admin`
- **Mot de passe** : `OPTA-ChangeMe-2026`

> Pensez à changer le mot de passe dès la première connexion dans **Paramètres → Sécurité du compte**.

## Installer sur téléphone ou ordinateur
- **Android (Chrome / Edge)** : ouvrez le lien HTTPS, puis appuyez sur **Installer l’application** dans la barre latérale (ou menu `⋮` → *Installer l’application*).
- **iPhone / iPad (Safari)** : ouvrez le lien HTTPS → **Partager** → **Sur l’écran d’accueil**.
- **PC (Chrome / Edge)** : cliquez sur l’icône d’installation dans la barre d’adresse ou sur **Installer l’application** dans le menu.

## Structure du projet
- `index.html` — Structure sémantique complète (connexion, tableau de bord, membres, épargne, crédits, audit, paramètres, fiches, reçus imprimables).
- `style.css` — Design responsive (desktop, tablette, mobile avec barre de navigation basse) et feuille d’impression propre (`@media print`).
- `db.js` — Stockage local persistant (**IndexedDB** avec fallback `localStorage` et mémoire), hachage SHA-256 salé des mots de passe, validation des sauvegardes et jeu de données de démonstration.
- `app.js` — Logique métier complète (soldes HTG/USD séparés, contrôle des retraits, échéancier, calcul des 4 types de pénalités de retard, imputation des remboursements, graphiques SVG, exports CSV, sauvegarde/restauration JSON, journal d’audit).
- `manifest.json`, `.nojekyll` & `icons/` — Manifeste PWA installable sur Android, iOS et bureau.
- `sw.js` — Service Worker *cache-first* permettant un fonctionnement 100 % hors-ligne.

## Lancer en local
```bash
python3 -m http.server 8080
```
Ouvrez ensuite `http://localhost:8080`.

## Notes avant mise en production
- Cette version fonctionne en **mode local sur un seul appareil** (IndexedDB). Pour un usage multi-agents synchronisé entre plusieurs appareils, un backend sécurisé (API + base de données centralisée) sera nécessaire.
- Validez avec le comité de crédit la formule de calcul des intérêts (intérêt fixe vs dégressif) et l’ordre d’imputation des remboursements (pénalité → intérêt → capital).
- Effectuez régulièrement des sauvegardes via **Sauvegarder (JSON)**.
