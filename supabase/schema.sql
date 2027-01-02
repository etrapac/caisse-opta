/* ============================================================================
   CAISSE OPTA v3.0 — Schéma PostgreSQL + RLS + RPC Atomiques + Realtime
   À coller une seule fois dans : Supabase → SQL Editor → New query → Run
   Idempotent : peut être relancé sans détruire les données existantes.
   ============================================================================ */

create extension if not exists pgcrypto;

-- 1. ORGANISATIONS (isolation multi-coopérative)
create table if not exists public.organizations (
  id text primary key,
  name text not null default 'Caisse OPTA',
  created_at timestamptz not null default now()
);

insert into public.organizations (id, name)
values ('opta-main', 'Caisse OPTA')
on conflict (id) do nothing;

-- 2. PROFILS & RÔLES LIÉS À supabase auth.users
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  org_id text not null default 'opta-main' references public.organizations(id),
  username text not null,
  display_name text not null,
  role text not null default 'Caissier'
    check (role in ('Administrateur', 'Trésorier', 'Caissier', 'Comité de crédit')),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Fonctions utilitaires SECURITY DEFINER (évite les boucles RLS)
create or replace function public.current_org_id()
returns text language sql stable security definer set search_path = public as $$
  select org_id from public.profiles where id = auth.uid() and active = true limit 1;
$$;

create or replace function public.current_app_role()
returns text language sql stable security definer set search_path = public as $$
  select role from public.profiles where id = auth.uid() and active = true limit 1;
$$;

create or replace function public.is_active_member()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.profiles where id = auth.uid() and active = true
  );
$$;

create or replace function public.has_any_role(p_roles text[])
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and active = true and role = any(p_roles)
  );
$$;

-- Trigger : crée automatiquement le profil à la création d'un compte Auth
-- Le tout premier utilisateur d'une organisation devient automatiquement Administrateur.
create or replace function public.handle_new_auth_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_org_id text;
  v_has_admin boolean;
  v_role text;
  v_username text;
  v_display text;
begin
  v_org_id := coalesce(nullif(new.raw_user_meta_data->>'org_id', ''), 'opta-main');
  insert into public.organizations (id, name) values (v_org_id, 'Caisse OPTA') on conflict (id) do nothing;

  select exists(
    select 1 from public.profiles where org_id = v_org_id and role = 'Administrateur'
  ) into v_has_admin;

  if not v_has_admin then
    v_role := 'Administrateur';
  else
    v_role := coalesce(nullif(new.raw_user_meta_data->>'role', ''), 'Caissier');
    if v_role not in ('Administrateur', 'Trésorier', 'Caissier', 'Comité de crédit') then
      v_role := 'Caissier';
    end if;
  end if;

  v_username := coalesce(nullif(new.raw_user_meta_data->>'username', ''), split_part(coalesce(new.email, 'agent'), '@', 1));
  v_display := coalesce(nullif(new.raw_user_meta_data->>'display_name', ''), v_username);

  insert into public.profiles (id, org_id, username, display_name, role, active)
  values (new.id, v_org_id, lower(v_username), v_display, v_role, true)
  on conflict (id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_auth_user();

-- 3. PARAMÈTRES DE LA COOPÉRATIVE
create table if not exists public.settings (
  org_id text primary key references public.organizations(id) on delete cascade,
  org_name text not null default 'Caisse OPTA',
  org_subtitle text not null default 'Gestion coopérative',
  org_phone text not null default '+509 3700-0000',
  org_address text not null default 'Port-au-Prince, Haïti',
  theme_color text not null default '#143d2d',
  logo_data_url text not null default '',
  version int not null default 1,
  updated_by uuid references auth.users(id),
  updated_at timestamptz not null default now()
);

insert into public.settings (org_id) values ('opta-main') on conflict (org_id) do nothing;

-- 4. MEMBRES
create table if not exists public.members (
  id text primary key,
  org_id text not null default 'opta-main' references public.organizations(id),
  code text not null,
  first_name text not null,
  last_name text not null,
  phone text default '',
  id_number text default '',
  birth_date text default '',
  associate text default '',
  organization text default '',
  account_number text default '',
  address text default '',
  joined_on text not null,
  status text not null default 'Actif' check (status in ('Actif', 'Suspendu', 'Inactif')),
  version int not null default 1,
  created_by uuid references auth.users(id),
  updated_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (org_id, code)
);

-- 5. ÉPARGNE (LEDGER APPEND-ONLY)
create table if not exists public.savings (
  id text primary key,
  org_id text not null default 'opta-main' references public.organizations(id),
  member_id text not null references public.members(id),
  date text not null,
  operation text not null check (operation in ('Dépôt', 'Retrait')),
  amount numeric(14,2) not null check (amount > 0),
  currency text not null check (currency in ('HTG', 'USD')),
  reference text not null,
  note text default '',
  idempotency_key text not null unique,
  device_id text default '',
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_savings_org_member on public.savings (org_id, member_id, currency);
create index if not exists idx_savings_updated_at on public.savings (org_id, updated_at);

-- 6. CRÉDITS
create table if not exists public.loans (
  id text primary key,
  org_id text not null default 'opta-main' references public.organizations(id),
  reference text not null,
  member_id text not null references public.members(id),
  principal numeric(14,2) not null check (principal > 0),
  currency text not null check (currency in ('HTG', 'USD')),
  rate numeric(8,4) not null check (rate >= 0),
  interest_method text not null default 'flat' check (interest_method in ('flat', 'declining')),
  term_months int not null check (term_months >= 1),
  start_date text not null,
  due_date text not null,
  purpose text default '',
  penalty_type text not null default 'fixed' check (penalty_type in ('fixed', 'daily', 'percent', 'progressive')),
  grace_days int not null default 5 check (grace_days >= 0),
  penalty_amount numeric(14,2) not null default 0 check (penalty_amount >= 0),
  penalty_cap numeric(14,2),
  status text not null default 'En attente' check (status in ('En attente', 'Approuvé', 'Refusé', 'Remboursé')),
  decision_note text default '',
  decided_by text default '',
  decided_at text default '',
  idempotency_key text not null unique,
  version int not null default 1,
  created_by uuid references auth.users(id),
  updated_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, reference)
);

create index if not exists idx_loans_org_member on public.loans (org_id, member_id);
create index if not exists idx_loans_updated_at on public.loans (org_id, updated_at);

-- 7. REMBOURSEMENTS (LEDGER APPEND-ONLY)
create table if not exists public.repayments (
  id text primary key,
  org_id text not null default 'opta-main' references public.organizations(id),
  loan_id text not null references public.loans(id),
  date text not null,
  amount numeric(14,2) not null check (amount > 0),
  currency text not null check (currency in ('HTG', 'USD')),
  penalty_paid numeric(14,2) not null default 0 check (penalty_paid >= 0),
  interest_paid numeric(14,2) not null default 0 check (interest_paid >= 0),
  principal_paid numeric(14,2) not null default 0 check (principal_paid >= 0),
  reference text not null,
  note text default '',
  idempotency_key text not null unique,
  device_id text default '',
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_repayments_org_loan on public.repayments (org_id, loan_id);
create index if not exists idx_repayments_updated_at on public.repayments (org_id, updated_at);

-- 8. JOURNAL D'AUDIT (APPEND-ONLY)
create table if not exists public.audit_logs (
  id text primary key,
  org_id text not null default 'opta-main' references public.organizations(id),
  at timestamptz not null default now(),
  actor_id uuid references auth.users(id),
  actor_name text not null,
  category text not null default 'system',
  action text not null,
  details text default '',
  device_id text default '',
  idempotency_key text not null unique,
  updated_at timestamptz not null default now()
);

create index if not exists idx_audit_org_at on public.audit_logs (org_id, at desc);

-- 9. REGISTRE D'IDEMPOTENCE (PRÉVENTION DES DOUBLONS RÉSEAU / OFFLINE)
create table if not exists public.sync_idempotency (
  idempotency_key text primary key,
  org_id text not null references public.organizations(id),
  op_type text not null,
  result jsonb not null,
  created_at timestamptz not null default now()
);

-- ============================================================================
-- 10. POLITIQUES ROW-LEVEL SECURITY (RLS) STRICTES
-- ============================================================================
alter table public.organizations enable row level security;
alter table public.profiles enable row level security;
alter table public.settings enable row level security;
alter table public.members enable row level security;
alter table public.savings enable row level security;
alter table public.loans enable row level security;
alter table public.repayments enable row level security;
alter table public.audit_logs enable row level security;
alter table public.sync_idempotency enable row level security;

-- Organizations
drop policy if exists org_select on public.organizations;
create policy org_select on public.organizations for select using (id = public.current_org_id());

-- Profiles
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles for select using (org_id = public.current_org_id());
drop policy if exists profiles_admin_update on public.profiles;
create policy profiles_admin_update on public.profiles for update
  using (org_id = public.current_org_id() and public.has_any_role(array['Administrateur']));

-- Settings
drop policy if exists settings_select on public.settings;
create policy settings_select on public.settings for select using (org_id = public.current_org_id());
drop policy if exists settings_admin_write on public.settings;
create policy settings_admin_write on public.settings for update
  using (org_id = public.current_org_id() and public.has_any_role(array['Administrateur']));

-- Members
drop policy if exists members_select on public.members;
create policy members_select on public.members for select using (org_id = public.current_org_id());
drop policy if exists members_insert on public.members;
create policy members_insert on public.members for insert
  with check (org_id = public.current_org_id() and public.has_any_role(array['Administrateur','Trésorier','Caissier']));
drop policy if exists members_update on public.members;
create policy members_update on public.members for update
  using (org_id = public.current_org_id() and public.has_any_role(array['Administrateur','Trésorier','Caissier']));

-- Savings (append-only : aucune modification/suppression directe autorisée)
drop policy if exists savings_select on public.savings;
create policy savings_select on public.savings for select using (org_id = public.current_org_id());
drop policy if exists savings_insert on public.savings;
create policy savings_insert on public.savings for insert
  with check (org_id = public.current_org_id() and public.has_any_role(array['Administrateur','Trésorier','Caissier']));

-- Loans
drop policy if exists loans_select on public.loans;
create policy loans_select on public.loans for select using (org_id = public.current_org_id());
drop policy if exists loans_insert on public.loans;
create policy loans_insert on public.loans for insert
  with check (org_id = public.current_org_id() and public.has_any_role(array['Administrateur','Trésorier','Caissier','Comité de crédit']));
drop policy if exists loans_update on public.loans;
create policy loans_update on public.loans for update
  using (org_id = public.current_org_id() and public.has_any_role(array['Administrateur','Comité de crédit','Trésorier']));

-- Repayments (append-only)
drop policy if exists repayments_select on public.repayments;
create policy repayments_select on public.repayments for select using (org_id = public.current_org_id());
drop policy if exists repayments_insert on public.repayments;
create policy repayments_insert on public.repayments for insert
  with check (org_id = public.current_org_id() and public.has_any_role(array['Administrateur','Trésorier','Caissier']));

-- Audit logs (append-only)
drop policy if exists audit_select on public.audit_logs;
create policy audit_select on public.audit_logs for select
  using (org_id = public.current_org_id() and public.has_any_role(array['Administrateur','Trésorier','Comité de crédit']));
drop policy if exists audit_insert on public.audit_logs;
create policy audit_insert on public.audit_logs for insert
  with check (org_id = public.current_org_id() and public.is_active_member());

-- Sync idempotency (lecture/écriture uniquement via RPC SECURITY DEFINER)
drop policy if exists idemp_none on public.sync_idempotency;
create policy idemp_none on public.sync_idempotency for select using (false);

-- ============================================================================
-- 11. FONCTIONS RPC ATOMIQUES (VERROUS FOR UPDATE + IDEMPOTENCE + CONFLITS)
-- ============================================================================

-- Helper interne : journalise une entrée d'audit dans la même transaction
create or replace function public._write_audit(
  p_org_id text, p_category text, p_action text, p_details text,
  p_device_id text, p_idem text
) returns void language plpgsql security definer set search_path = public as $$
declare
  v_actor text;
begin
  select username into v_actor from public.profiles where id = auth.uid();
  insert into public.audit_logs (id, org_id, actor_id, actor_name, category, action, details, device_id, idempotency_key)
  values ('AUD-' || encode(gen_random_bytes(6), 'hex'), p_org_id, auth.uid(), coalesce(v_actor, 'système'),
          p_category, p_action, p_details, coalesce(p_device_id, ''), p_idem || ':audit')
  on conflict (idempotency_key) do nothing;
end;
$$;

-- RPC 1 : Bootstrap / Delta Sync complet
create or replace function public.rpc_bootstrap_sync(p_since timestamptz default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_org text := public.current_org_id();
begin
  if v_org is null then
    raise exception 'Accès refusé : utilisateur non autorisé ou inactif.' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'server_time', now(),
    'org_id', v_org,
    'profile', (select to_jsonb(p) from public.profiles p where p.id = auth.uid()),
    'profiles', (select coalesce(jsonb_agg(to_jsonb(p)), '[]'::jsonb) from public.profiles p where p.org_id = v_org),
    'settings', (select to_jsonb(s) from public.settings s where s.org_id = v_org),
    'members', (select coalesce(jsonb_agg(to_jsonb(m) order by m.created_at desc), '[]'::jsonb)
                from public.members m where m.org_id = v_org and (p_since is null or m.updated_at > p_since)),
    'savings', (select coalesce(jsonb_agg(to_jsonb(sv) order by sv.date desc, sv.created_at desc), '[]'::jsonb)
                from public.savings sv where sv.org_id = v_org and (p_since is null or sv.updated_at > p_since)),
    'loans', (select coalesce(jsonb_agg(to_jsonb(l) order by l.created_at asc), '[]'::jsonb)
              from public.loans l where l.org_id = v_org and (p_since is null or l.updated_at > p_since)),
    'repayments', (select coalesce(jsonb_agg(to_jsonb(r) order by r.date asc, r.created_at asc), '[]'::jsonb)
                   from public.repayments r where r.org_id = v_org and (p_since is null or r.updated_at > p_since)),
    'audit', (select coalesce(jsonb_agg(to_jsonb(a) order by a.at desc), '[]'::jsonb)
              from (select * from public.audit_logs where org_id = v_org and (p_since is null or updated_at > p_since) order by at desc limit 500) a)
  );
end;
$$;

-- RPC 2 : Création / Modification membre avec contrôle optimiste de version
create or replace function public.rpc_upsert_member(
  p_payload jsonb,
  p_expected_version int default null,
  p_idempotency_key text default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_org text := public.current_org_id();
  v_prev jsonb;
  v_existing public.members%rowtype;
  v_id text := p_payload->>'id';
  v_result jsonb;
  v_idem text := coalesce(nullif(p_idempotency_key, ''), 'mem-' || v_id || '-' || extract(epoch from now())::text);
begin
  if v_org is null or not public.has_any_role(array['Administrateur','Trésorier','Caissier']) then
    raise exception 'Permission insuffisante pour gérer les membres.' using errcode = '42501';
  end if;

  select result into v_prev from public.sync_idempotency where idempotency_key = v_idem;
  if v_prev is not null then
    return v_prev || jsonb_build_object('duplicate', true);
  end if;

  select * into v_existing from public.members where id = v_id and org_id = v_org for update;

  if v_existing.id is null then
    insert into public.members (
      id, org_id, code, first_name, last_name, phone, id_number, birth_date,
      associate, organization, account_number, address, joined_on, status,
      version, created_by, updated_by
    ) values (
      v_id, v_org, p_payload->>'code', p_payload->>'first_name', p_payload->>'last_name',
      coalesce(p_payload->>'phone', ''), coalesce(p_payload->>'id_number', ''),
      coalesce(p_payload->>'birth_date', ''), coalesce(p_payload->>'associate', ''),
      coalesce(p_payload->>'organization', ''), coalesce(p_payload->>'account_number', ''),
      coalesce(p_payload->>'address', ''), coalesce(p_payload->>'joined_on', to_char(now(), 'YYYY-MM-DD')),
      coalesce(p_payload->>'status', 'Actif'), 1, auth.uid(), auth.uid()
    ) returning to_jsonb(members.*) into v_result;

    perform public._write_audit(v_org, 'member', 'Nouveau membre',
      (p_payload->>'code') || ' — ' || (p_payload->>'first_name') || ' ' || (p_payload->>'last_name'),
      p_payload->>'device_id', v_idem);

    v_result := jsonb_build_object('status', 'ok', 'record', v_result);
  else
    if p_expected_version is not null and v_existing.version <> p_expected_version then
      return jsonb_build_object(
        'status', 'conflict',
        'message', 'Ce membre a été modifié sur un autre appareil (v' || v_existing.version || ' vs v' || p_expected_version || ').',
        'server_record', to_jsonb(v_existing)
      );
    end if;

    update public.members set
      first_name = coalesce(nullif(p_payload->>'first_name', ''), first_name),
      last_name = coalesce(nullif(p_payload->>'last_name', ''), last_name),
      phone = coalesce(p_payload->>'phone', phone),
      id_number = coalesce(p_payload->>'id_number', id_number),
      birth_date = coalesce(p_payload->>'birth_date', birth_date),
      associate = coalesce(p_payload->>'associate', associate),
      organization = coalesce(p_payload->>'organization', organization),
      account_number = coalesce(p_payload->>'account_number', account_number),
      address = coalesce(p_payload->>'address', address),
      joined_on = coalesce(nullif(p_payload->>'joined_on', ''), joined_on),
      status = coalesce(nullif(p_payload->>'status', ''), status),
      version = version + 1,
      updated_by = auth.uid(),
      updated_at = now()
    where id = v_id and org_id = v_org
    returning to_jsonb(members.*) into v_result;

    perform public._write_audit(v_org, 'member', 'Modification membre',
      v_existing.code || ' — ' || (p_payload->>'first_name') || ' ' || (p_payload->>'last_name'),
      p_payload->>'device_id', v_idem);

    v_result := jsonb_build_object('status', 'ok', 'record', v_result);
  end if;

  insert into public.sync_idempotency (idempotency_key, org_id, op_type, result)
  values (v_idem, v_org, 'upsert_member', v_result)
  on conflict (idempotency_key) do nothing;

  return v_result;
end;
$$;

-- RPC 3 : Dépôt / Retrait d'épargne ATOMIQUE (verrou membre + contrôle solde serveur)
create or replace function public.rpc_record_saving(
  p_payload jsonb,
  p_idempotency_key text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_org text := public.current_org_id();
  v_prev jsonb;
  v_member public.members%rowtype;
  v_op text := p_payload->>'operation';
  v_cur text := p_payload->>'currency';
  v_amt numeric(14,2) := round((p_payload->>'amount')::numeric, 2);
  v_balance numeric(14,2);
  v_record jsonb;
  v_result jsonb;
begin
  if v_org is null or not public.has_any_role(array['Administrateur','Trésorier','Caissier']) then
    raise exception 'Permission insuffisante pour enregistrer une opération d’épargne.' using errcode = '42501';
  end if;

  if p_idempotency_key is null or p_idempotency_key = '' then
    raise exception 'Clé d’idempotence obligatoire.';
  end if;

  -- Déduplication idempotente stricte
  select result into v_prev from public.sync_idempotency where idempotency_key = p_idempotency_key;
  if v_prev is not null then
    return v_prev || jsonb_build_object('duplicate', true);
  end if;

  if v_amt is null or v_amt <= 0 then
    return jsonb_build_object('status', 'rejected', 'message', 'Le montant doit être supérieur à zéro.');
  end if;

  -- Verrou exclusif sur le membre (empêche deux retraits simultanés de passer en négatif)
  select * into v_member from public.members
  where id = p_payload->>'member_id' and org_id = v_org for update;

  if v_member.id is null then
    return jsonb_build_object('status', 'rejected', 'message', 'Membre introuvable sur le serveur.');
  end if;

  if v_op = 'Retrait' then
    select coalesce(sum(case when operation = 'Dépôt' then amount else -amount end), 0)
      into v_balance
    from public.savings
    where org_id = v_org and member_id = v_member.id and currency = v_cur;

    if v_amt > v_balance then
      return jsonb_build_object(
        'status', 'conflict',
        'message', 'Solde serveur insuffisant en ' || v_cur || '. Disponible : ' || to_char(v_balance, 'FM999999990.00') || ' ' || v_cur || '.'
      );
    end if;
  end if;

  insert into public.savings (
    id, org_id, member_id, date, operation, amount, currency,
    reference, note, idempotency_key, device_id, created_by
  ) values (
    p_payload->>'id', v_org, v_member.id,
    coalesce(p_payload->>'date', to_char(now(), 'YYYY-MM-DD')),
    v_op, v_amt, v_cur,
    coalesce(nullif(p_payload->>'reference', ''), 'EP-' || encode(gen_random_bytes(3), 'hex')),
    coalesce(p_payload->>'note', ''),
    p_idempotency_key, coalesce(p_payload->>'device_id', ''), auth.uid()
  ) returning to_jsonb(savings.*) into v_record;

  perform public._write_audit(v_org, 'saving', v_op || ' épargne',
    (v_record->>'reference') || ' — ' || v_member.first_name || ' ' || v_member.last_name ||
    ' (' || (case when v_op = 'Dépôt' then '+' else '-' end) || v_amt || ' ' || v_cur || ')',
    p_payload->>'device_id', p_idempotency_key);

  v_result := jsonb_build_object('status', 'ok', 'record', v_record);
  insert into public.sync_idempotency (idempotency_key, org_id, op_type, result)
  values (p_idempotency_key, v_org, 'record_saving', v_result);

  return v_result;
end;
$$;

-- RPC 4 : Soumission d'une demande de crédit (idempotente)
create or replace function public.rpc_submit_loan(
  p_payload jsonb,
  p_idempotency_key text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_org text := public.current_org_id();
  v_prev jsonb;
  v_record jsonb;
  v_result jsonb;
begin
  if v_org is null or not public.has_any_role(array['Administrateur','Trésorier','Caissier','Comité de crédit']) then
    raise exception 'Permission insuffisante pour soumettre un crédit.' using errcode = '42501';
  end if;

  select result into v_prev from public.sync_idempotency where idempotency_key = p_idempotency_key;
  if v_prev is not null then
    return v_prev || jsonb_build_object('duplicate', true);
  end if;

  insert into public.loans (
    id, org_id, reference, member_id, principal, currency, rate, interest_method,
    term_months, start_date, due_date, purpose, penalty_type, grace_days,
    penalty_amount, penalty_cap, status, decision_note, decided_by, decided_at,
    idempotency_key, version, created_by, updated_by
  ) values (
    p_payload->>'id', v_org, p_payload->>'reference', p_payload->>'member_id',
    round((p_payload->>'principal')::numeric, 2), p_payload->>'currency',
    (p_payload->>'rate')::numeric, coalesce(p_payload->>'interest_method', 'flat'),
    (p_payload->>'term_months')::int, p_payload->>'start_date', p_payload->>'due_date',
    coalesce(p_payload->>'purpose', ''), coalesce(p_payload->>'penalty_type', 'fixed'),
    coalesce((p_payload->>'grace_days')::int, 5), coalesce((p_payload->>'penalty_amount')::numeric, 0),
    nullif(p_payload->>'penalty_cap', '')::numeric,
    coalesce(nullif(p_payload->>'status', ''), 'En attente'),
    coalesce(p_payload->>'decision_note', ''), coalesce(p_payload->>'decided_by', ''),
    coalesce(p_payload->>'decided_at', ''),
    p_idempotency_key, 1, auth.uid(), auth.uid()
  ) returning to_jsonb(loans.*) into v_record;

  perform public._write_audit(v_org, 'loan', 'Demande de crédit',
    (v_record->>'reference') || ' — ' || (v_record->>'principal') || ' ' || (v_record->>'currency'),
    p_payload->>'device_id', p_idempotency_key);

  v_result := jsonb_build_object('status', 'ok', 'record', v_record);
  insert into public.sync_idempotency (idempotency_key, org_id, op_type, result)
  values (p_idempotency_key, v_org, 'submit_loan', v_result);

  return v_result;
end;
$$;

-- RPC 5 : Décision du comité (verrou FOR UPDATE + contrôle version)
create or replace function public.rpc_decide_loan(
  p_loan_id text,
  p_decision text,
  p_note text,
  p_expected_version int,
  p_idempotency_key text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_org text := public.current_org_id();
  v_prev jsonb;
  v_loan public.loans%rowtype;
  v_actor text;
  v_record jsonb;
  v_result jsonb;
begin
  if v_org is null or not public.has_any_role(array['Administrateur','Comité de crédit']) then
    raise exception 'Seul le Comité de crédit ou l’Administrateur peut statuer.' using errcode = '42501';
  end if;

  select result into v_prev from public.sync_idempotency where idempotency_key = p_idempotency_key;
  if v_prev is not null then
    return v_prev || jsonb_build_object('duplicate', true);
  end if;

  if p_decision not in ('Approuvé', 'Refusé') then
    return jsonb_build_object('status', 'rejected', 'message', 'Décision invalide.');
  end if;

  select * into v_loan from public.loans where id = p_loan_id and org_id = v_org for update;
  if v_loan.id is null then
    return jsonb_build_object('status', 'rejected', 'message', 'Dossier de crédit introuvable.');
  end if;

  if p_expected_version is not null and v_loan.version <> p_expected_version then
    return jsonb_build_object(
      'status', 'conflict',
      'message', 'Ce crédit a déjà été traité sur un autre appareil (' || v_loan.status || ').',
      'server_record', to_jsonb(v_loan)
    );
  end if;

  select username into v_actor from public.profiles where id = auth.uid();

  update public.loans set
    status = p_decision,
    decision_note = coalesce(p_note, ''),
    decided_by = coalesce(v_actor, 'admin'),
    decided_at = to_char(now(), 'YYYY-MM-DD'),
    version = version + 1,
    updated_by = auth.uid(),
    updated_at = now()
  where id = p_loan_id and org_id = v_org
  returning to_jsonb(loans.*) into v_record;

  perform public._write_audit(v_org, 'loan',
    case when p_decision = 'Approuvé' then 'Approbation crédit' else 'Refus crédit' end,
    v_loan.reference || coalesce(' · ' || nullif(p_note, ''), ''), '', p_idempotency_key);

  v_result := jsonb_build_object('status', 'ok', 'record', v_record);
  insert into public.sync_idempotency (idempotency_key, org_id, op_type, result)
  values (p_idempotency_key, v_org, 'decide_loan', v_result);

  return v_result;
end;
$$;

-- RPC 6 : Remboursement de crédit ATOMIQUE (verrou prêt + solde exact + auto-clôture)
create or replace function public.rpc_record_repayment(
  p_payload jsonb,
  p_idempotency_key text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_org text := public.current_org_id();
  v_prev jsonb;
  v_loan public.loans%rowtype;
  v_amt numeric(14,2) := round((p_payload->>'amount')::numeric, 2);
  v_pen numeric(14,2) := round(coalesce((p_payload->>'penalty_paid')::numeric, 0), 2);
  v_int numeric(14,2) := round(coalesce((p_payload->>'interest_paid')::numeric, 0), 2);
  v_pri numeric(14,2) := round(coalesce((p_payload->>'principal_paid')::numeric, 0), 2);
  v_paid_pri numeric(14,2);
  v_total_pri_after numeric(14,2);
  v_record jsonb;
  v_loan_json jsonb;
  v_result jsonb;
begin
  if v_org is null or not public.has_any_role(array['Administrateur','Trésorier','Caissier']) then
    raise exception 'Permission insuffisante pour encaisser un remboursement.' using errcode = '42501';
  end if;

  select result into v_prev from public.sync_idempotency where idempotency_key = p_idempotency_key;
  if v_prev is not null then
    return v_prev || jsonb_build_object('duplicate', true);
  end if;

  select * into v_loan from public.loans where id = p_payload->>'loan_id' and org_id = v_org for update;
  if v_loan.id is null then
    return jsonb_build_object('status', 'rejected', 'message', 'Dossier de crédit introuvable.');
  end if;

  if v_loan.status not in ('Approuvé') then
    return jsonb_build_object('status', 'conflict', 'message', 'Ce crédit n’est plus ouvert aux remboursements (' || v_loan.status || ').', 'server_record', to_jsonb(v_loan));
  end if;

  select coalesce(sum(principal_paid), 0) into v_paid_pri
  from public.repayments where loan_id = v_loan.id and org_id = v_org;

  if v_paid_pri + v_pri > v_loan.principal + 0.05 then
    return jsonb_build_object('status', 'conflict',
      'message', 'Ce remboursement dépasse le capital restant dû côté serveur (' || to_char(greatest(0, v_loan.principal - v_paid_pri), 'FM999999990.00') || ' ' || v_loan.currency || ').',
      'server_record', to_jsonb(v_loan));
  end if;

  insert into public.repayments (
    id, org_id, loan_id, date, amount, currency,
    penalty_paid, interest_paid, principal_paid,
    reference, note, idempotency_key, device_id, created_by
  ) values (
    p_payload->>'id', v_org, v_loan.id,
    coalesce(p_payload->>'date', to_char(now(), 'YYYY-MM-DD')),
    v_amt, v_loan.currency, v_pen, v_int, v_pri,
    coalesce(nullif(p_payload->>'reference', ''), 'RC-' || encode(gen_random_bytes(3), 'hex')),
    coalesce(p_payload->>'note', ''),
    p_idempotency_key, coalesce(p_payload->>'device_id', ''), auth.uid()
  ) returning to_jsonb(repayments.*) into v_record;

  v_total_pri_after := v_paid_pri + v_pri;
  if v_total_pri_after >= v_loan.principal - 0.01 then
    update public.loans set status = 'Remboursé', version = version + 1, updated_at = now(), updated_by = auth.uid()
    where id = v_loan.id and org_id = v_org
    returning to_jsonb(loans.*) into v_loan_json;
  else
    update public.loans set version = version + 1, updated_at = now(), updated_by = auth.uid()
    where id = v_loan.id and org_id = v_org
    returning to_jsonb(loans.*) into v_loan_json;
  end if;

  perform public._write_audit(v_org, 'loan', 'Remboursement crédit',
    (v_record->>'reference') || ' — ' || v_loan.reference || ' : ' || v_amt || ' ' || v_loan.currency,
    p_payload->>'device_id', p_idempotency_key);

  v_result := jsonb_build_object('status', 'ok', 'record', v_record, 'loan', v_loan_json);
  insert into public.sync_idempotency (idempotency_key, org_id, op_type, result)
  values (p_idempotency_key, v_org, 'record_repayment', v_result);

  return v_result;
end;
$$;

-- RPC 7 : Mise à jour des paramètres (admin uniquement + conflit version)
create or replace function public.rpc_update_settings(
  p_payload jsonb,
  p_expected_version int,
  p_idempotency_key text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_org text := public.current_org_id();
  v_cur public.settings%rowtype;
  v_record jsonb;
begin
  if v_org is null or not public.has_any_role(array['Administrateur']) then
    raise exception 'Réservé à l’Administrateur.' using errcode = '42501';
  end if;

  select * into v_cur from public.settings where org_id = v_org for update;
  if p_expected_version is not null and v_cur.version <> p_expected_version then
    return jsonb_build_object('status', 'conflict', 'message', 'Paramètres modifiés sur un autre appareil.', 'server_record', to_jsonb(v_cur));
  end if;

  update public.settings set
    org_name = coalesce(nullif(p_payload->>'org_name', ''), org_name),
    org_subtitle = coalesce(p_payload->>'org_subtitle', org_subtitle),
    org_phone = coalesce(p_payload->>'org_phone', org_phone),
    org_address = coalesce(p_payload->>'org_address', org_address),
    theme_color = coalesce(nullif(p_payload->>'theme_color', ''), theme_color),
    logo_data_url = coalesce(p_payload->>'logo_data_url', logo_data_url),
    version = version + 1,
    updated_by = auth.uid(),
    updated_at = now()
  where org_id = v_org
  returning to_jsonb(settings.*) into v_record;

  perform public._write_audit(v_org, 'system', 'Identité & thème modifiés',
    'Paramètres mis à jour : ' || (v_record->>'org_name'), p_payload->>'device_id', p_idempotency_key);

  return jsonb_build_object('status', 'ok', 'record', v_record);
end;
$$;

-- RPC 8 : Gestion des rôles / activation utilisateur (Admin uniquement)
create or replace function public.rpc_admin_set_user_role(
  p_user_id uuid,
  p_role text,
  p_active boolean
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_org text := public.current_org_id();
  v_record jsonb;
begin
  if v_org is null or not public.has_any_role(array['Administrateur']) then
    raise exception 'Réservé à l’Administrateur.' using errcode = '42501';
  end if;
  if p_role not in ('Administrateur', 'Trésorier', 'Caissier', 'Comité de crédit') then
    raise exception 'Rôle invalide.';
  end if;
  update public.profiles set role = p_role, active = p_active, updated_at = now()
  where id = p_user_id and org_id = v_org
  returning to_jsonb(profiles.*) into v_record;

  if v_record is null then
    raise exception 'Utilisateur introuvable dans cette organisation.';
  end if;
  return jsonb_build_object('status', 'ok', 'record', v_record);
end;
$$;

-- ============================================================================
-- 12. PUBLICATION SUPABASE REALTIME
-- ============================================================================
alter table public.settings replica identity full;
alter table public.members replica identity full;
alter table public.loans replica identity full;

do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'settings') then
    alter publication supabase_realtime add table public.settings;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'members') then
    alter publication supabase_realtime add table public.members;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'savings') then
    alter publication supabase_realtime add table public.savings;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'loans') then
    alter publication supabase_realtime add table public.loans;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'repayments') then
    alter publication supabase_realtime add table public.repayments;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'audit_logs') then
    alter publication supabase_realtime add table public.audit_logs;
  end if;
end $$;
