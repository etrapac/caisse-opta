# Caisse OPTA v3.0.0 — Synchronisation Cloud Temps Réel (Supabase) + Hors-Ligne

Application coopérative de gestion des membres, de l’épargne et du crédit en **HTG** et **USD** (comptes strictement séparés), avec **synchronisation temps réel multi-appareils** via **Supabase (PostgreSQL + Realtime)** et fonctionnement **offline-first** (Android, tablette, Windows, PWA).

## Téléchargements & accès directs (HTTPS)
- **PWA installable (Android / iOS / Windows)** : https://etrapac.github.io/caisse-opta/
- **APK Android v3.0.0 (371 Ko · Android 7.0 à 15)** : https://etrapac.github.io/caisse-opta/download/caisse-opta-v3.0.0.apk
- **Package Windows 10/11 v3.0.0 (308 Ko)** : https://etrapac.github.io/caisse-opta/download/caisse-opta-windows-v3.0.0.zip
- **Script SQL Supabase (schéma + RLS + RPC atomiques + Realtime)** : [`supabase/schema.sql`](./supabase/schema.sql)

## Nouveautés v3.0.0
- **Synchronisation Cloud automatique en temps réel (Supabase PostgreSQL + Realtime)** : toute opération (membres, dépôts, retraits, épargne, prêts, remboursements, paramètres) se réplique automatiquement sur tous les appareils autorisés sans action manuelle.
- **Offline-first avec file d’attente sécurisée (outbox)** : les opérations hors connexion sont enregistrées localement (IndexedDB) avec clé d’idempotence unique et envoyées automatiquement dès le retour d’Internet (avec `ConnectivityManager.NetworkCallback` natif sur Android).
- **Transactions financières atomiques côté serveur (`FOR UPDATE`)** : blocage concurrent des retraits insuffisants, déduplication idempotente anti-doublon et clôture automatique des crédits soldés.
- **Sécurité & RLS** : authentification Supabase Auth (`email` + mot de passe), isolation par organisation (`org_id`), rôles (`Administrateur`, `Trésorier`, `Caissier`, `Comité de crédit`) et tables de grand livre *append-only*.
- **Gestion explicite des conflits** : indicateur live dans la barre supérieure + **Centre de synchronisation** (*Garder serveur* ou *Forcer local*).
- **Client `@supabase/supabase-js` v2 embarqué localement** (`vendor/supabase.min.js`) : fonctionne sans CDN externe.
- **Migration sans perte** : bouton **Migrer local → Cloud** pour transférer les données v2.0.0 existantes sans doublons.
- **APK v3.0.0** signé avec la même clé que v2.0.0 (mise à jour sur place sans perdre les données locales).
- **Package Windows** avec lanceur fenêtre desktop autonome (`Lancer-Caisse-OPTA.bat`), mode local hors-ligne (`Lancer-Hors-Ligne-Local.bat`), icône `.ico` et script de raccourci Bureau (`Installer-Raccourci-Bureau.ps1`).

## Activer la synchronisation Supabase en 4 étapes
1. Créez un projet gratuit sur [supabase.com](https://supabase.com).
2. Ouvrez **SQL Editor → New query**, collez [`supabase/schema.sql`](./supabase/schema.sql) et cliquez sur **Run**.
3. Créez les comptes autorisés dans **Authentication → Users** (le **premier utilisateur** créé reçoit automatiquement le rôle **Administrateur**).
4. Dans Caisse OPTA (**Paramètres → Synchronisation Cloud temps réel**), renseignez l’**URL du projet** et la **clé publique (`anon` / publishable key)**, cliquez sur **Tester**, puis **Activer Supabase**. Déconnectez-vous et connectez-vous via l’onglet **Cloud Supabase**.

> **Important** : ne mettez **jamais** la clé `service_role` dans `config.js` ni dans l’application cliente. Utilisez uniquement la clé publique (`anon key`).

## Connexion initiale (Mode local conservé)
- **Identifiant** : `admin`
- **Mot de passe** : `OPTA-ChangeMe-2026` *(à changer dès la première connexion dans **Paramètres → Sécurité du compte**)*
