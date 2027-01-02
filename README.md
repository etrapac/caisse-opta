# Caisse OPTA v3.0.1 — Synchronisation Cloud Temps Réel (Supabase) + Hors-Ligne

Application coopérative de gestion des membres, de l’épargne et du crédit en **HTG** et **USD** (comptes strictement séparés), **pré-configurée** avec le projet Supabase **`jwrodcsklwgpkmxjtylf`** (`https://jwrodcsklwgpkmxjtylf.supabase.co`).

## Téléchargements & accès directs (HTTPS)
- **PWA installable (Android / tablette / iOS / Windows)** : https://etrapac.github.io/caisse-opta/
- **APK Android v3.0.1 (371 Ko · Android 7.0 à 15)** : https://etrapac.github.io/caisse-opta/download/caisse-opta-v3.0.1.apk
- **Package Windows 10/11 v3.0.1 (309 Ko)** : https://etrapac.github.io/caisse-opta/download/caisse-opta-windows-v3.0.1.zip
- **Script SQL Supabase (à exécuter 1 fois)** : [`supabase/schema.sql`](./supabase/schema.sql)

## Nouveautés v3.0.1
- **Pré-configuration Supabase intégrée** dans [`config.js`](./config.js) (URL + clé publique `sb_publishable_...`, protégée côté serveur par RLS) : **aucune saisie manuelle requise** sur les téléphones, tablettes ou PC.
- **Correction `testConnection()`** compatible avec les nouvelles clés publiques Supabase (`sb_publishable_...`) via `/auth/v1/settings` + détection automatique si `schema.sql` n’a pas encore été exécuté.
- **Chargement instantané au 1er lancement** dans `db.js` (`createEmptyState()` lit `OPTA_CLOUD_CONFIG` immédiatement).
- **APK v3.0.1** (`versionCode 4`) signé avec la même clé que v2/v3 (mise à jour sur place sans perte de données locales).

## Finaliser l’activation côté Supabase (2 actions rapides)
1. Ouvrez votre projet Supabase **`jwrodcsklwgpkmxjtylf`** → **SQL Editor → New query**, collez le contenu de [`supabase/schema.sql`](./supabase/schema.sql) et cliquez sur **Run**.
2. Allez dans **Authentication → Users → Add user** et créez votre premier compte e-mail/mot de passe (il reçoit automatiquement le rôle **Administrateur**).
3. Ouvrez Caisse OPTA → onglet **Cloud Supabase** → connectez-vous avec cet e-mail/mot de passe !

> **Mode local conservé** : l’onglet **Mode local** reste disponible (`admin` / `OPTA-ChangeMe-2026`). Une fois connecté en Cloud, cliquez sur **Paramètres → Migrer local → Cloud** pour transférer vos données existantes sans doublon.
