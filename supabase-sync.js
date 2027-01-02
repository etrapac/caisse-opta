/* ============================================================================
   CAISSE OPTA v3.0 — Moteur de synchronisation Cloud Supabase Offline-First
   - Client officiel @supabase/supabase-js embarqué en local (vendor/supabase.min.js)
   - Authentification Supabase Auth + chargement des profils/rôles RLS
   - File d’attente locale sécurisée (outbox) avec clé d’idempotence unique
   - Synchronisation automatique temps réel (PostgreSQL + Realtime WebSocket)
   - Détection et résolution explicite des conflits de version
   - Transactions financières atomiques via RPC PostgreSQL (FOR UPDATE)
   ============================================================================ */

(function (global) {
  'use strict';

  const TABLES = ['settings', 'members', 'savings', 'loans', 'repayments', 'audit_logs'];
  const MAX_AUTO_RETRIES = 6;

  let client = null;
  let realtimeChannel = null;
  let activeSession = null;
  let activeProfile = null;
  let isFlushing = false;
  let retryTimer = null;
  let periodicTimer = null;
  let currentStatus = 'local'; // local | offline | connecting | synced | syncing | pending | conflict | error
  let statusDetail = '';
  let hooks = {
    getState: () => null,
    persist: async () => {},
    onDataChanged: () => {},
    onStatusChanged: () => {},
    onToast: () => {},
    onAuthChanged: () => {}
  };

  function makeIdempotencyKey(deviceId, opType) {
    const rand = Math.random().toString(36).slice(2, 10).toUpperCase();
    return `${opType}-${deviceId || 'DEV'}-${Date.now().toString(36).toUpperCase()}-${rand}`;
  }

  function isConfigured() {
    const st = hooks.getState();
    const cfg = st && st.supabase;
    return !!(cfg && cfg.url && cfg.anon_key && cfg.enabled);
  }

  function isAuthenticated() {
    return !!(client && activeSession && activeProfile && activeProfile.active !== false);
  }

  function emitStatus(status, detail) {
    currentStatus = status;
    if (typeof detail === 'string') statusDetail = detail;
    const st = hooks.getState();
    const pendingCount = st && Array.isArray(st.sync_queue)
      ? st.sync_queue.filter((q) => q.status === 'pending' || q.status === 'failed' || q.status === 'syncing').length
      : 0;
    const conflictCount = st && Array.isArray(st.sync_conflicts) ? st.sync_conflicts.length : 0;
    hooks.onStatusChanged({
      status,
      detail: statusDetail,
      pendingCount,
      conflictCount,
      realtimeConnected: !!(realtimeChannel && realtimeChannel.state === 'joined'),
      lastSyncAt: (st && st.supabase && st.supabase.last_sync_at) || '',
      configured: isConfigured(),
      authenticated: isAuthenticated(),
      profile: activeProfile
    });
  }

  function refreshComputedStatus() {
    const st = hooks.getState();
    if (!isConfigured()) {
      emitStatus('local', 'Mode local actif');
      return;
    }
    if (!navigator.onLine) {
      const p = (st.sync_queue || []).filter((q) => q.status !== 'done').length;
      emitStatus('offline', p > 0 ? `Hors-ligne · ${p} opération(s) en file` : 'Hors-ligne (données locales)');
      return;
    }
    if (!isAuthenticated()) {
      emitStatus('local', 'Supabase configuré — connexion requise');
      return;
    }
    const conflicts = (st.sync_conflicts || []).length;
    if (conflicts > 0) {
      emitStatus('conflict', `${conflicts} conflit(s) à résoudre`);
      return;
    }
    const pending = (st.sync_queue || []).filter((q) => q.status === 'pending' || q.status === 'syncing').length;
    const failed = (st.sync_queue || []).filter((q) => q.status === 'failed').length;
    if (isFlushing) {
      emitStatus('syncing', `Synchronisation (${pending})…`);
      return;
    }
    if (failed > 0) {
      emitStatus('error', `${failed} opération(s) en erreur`);
      return;
    }
    if (pending > 0) {
      emitStatus('pending', `${pending} opération(s) en attente`);
      return;
    }
    const rtOk = realtimeChannel && realtimeChannel.state === 'joined';
    emitStatus('synced', rtOk ? 'Synchronisé · Temps réel' : 'Synchronisé');
  }

  function init(configHooks) {
    hooks = Object.assign({}, hooks, configHooks || {});

    global.addEventListener('online', () => {
      refreshComputedStatus();
      if (isConfigured() && isAuthenticated()) {
        connectRealtime();
        flushQueue();
        pullDelta();
      }
    });
    global.addEventListener('offline', () => {
      refreshComputedStatus();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && navigator.onLine && isConfigured() && isAuthenticated()) {
        flushQueue();
        pullDelta();
      }
    });

    if (periodicTimer) clearInterval(periodicTimer);
    periodicTimer = setInterval(() => {
      if (!navigator.onLine || !isConfigured() || !isAuthenticated()) return;
      const st = hooks.getState();
      const hasPending = (st.sync_queue || []).some((q) => q.status === 'pending' || q.status === 'failed');
      if (hasPending) flushQueue();
    }, 20000);
  }

  function buildClient(url, anonKey) {
    if (!global.supabase || typeof global.supabase.createClient !== 'function') {
      throw new Error('Bibliothèque Supabase JS introuvable (vendor/supabase.min.js).');
    }
    const cleanUrl = String(url || '').trim().replace(/\/+$/, '');
    return global.supabase.createClient(cleanUrl, String(anonKey || '').trim(), {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
        storageKey: 'caisse_opta_sb_auth_v3'
      },
      realtime: {
        params: { eventsPerSecond: 10 }
      }
    });
  }

  async function configure(cfg) {
    const st = hooks.getState();
    st.supabase = Object.assign({}, st.supabase, {
      url: String(cfg.url || '').trim().replace(/\/+$/, ''),
      anon_key: String(cfg.anon_key || '').trim(),
      org_id: String(cfg.org_id || 'opta-main').trim() || 'opta-main',
      enabled: !!(cfg.url && cfg.anon_key && cfg.enabled !== false)
    });
    await hooks.persist();

    disconnectRealtime();
    client = null;
    activeSession = null;
    activeProfile = null;

    if (st.supabase.enabled) {
      client = buildClient(st.supabase.url, st.supabase.anon_key);
      attachAuthListener();
      await restoreSession();
    } else {
      refreshComputedStatus();
    }
    return st.supabase;
  }

  function attachAuthListener() {
    if (!client) return;
    client.auth.onAuthStateChange(async (event, session) => {
      activeSession = session;
      if (event === 'SIGNED_OUT') {
        activeProfile = null;
        disconnectRealtime();
        hooks.onAuthChanged(null);
        refreshComputedStatus();
      } else if (event === 'TOKEN_REFRESHED' || event === 'SIGNED_IN') {
        if (session && !activeProfile) {
          try { await fetchProfile(); } catch (_) {}
        }
        refreshComputedStatus();
      }
    });
  }

  async function restoreSession() {
    const st = hooks.getState();
    if (!st.supabase || !st.supabase.enabled || !st.supabase.url || !st.supabase.anon_key) {
      refreshComputedStatus();
      return null;
    }
    if (!client) {
      client = buildClient(st.supabase.url, st.supabase.anon_key);
      attachAuthListener();
    }
    if (!navigator.onLine) {
      refreshComputedStatus();
      return null;
    }
    try {
      const { data } = await client.auth.getSession();
      if (data && data.session) {
        activeSession = data.session;
        await fetchProfile();
        hooks.onAuthChanged(activeProfile);
        await pullDelta();
        connectRealtime();
        await flushQueue();
        return activeProfile;
      }
    } catch (_) {
      // Remain gracefully offline/local
    }
    refreshComputedStatus();
    return null;
  }

  async function fetchProfile() {
    if (!client || !activeSession) return null;
    const { data, error } = await client
      .from('profiles')
      .select('*')
      .eq('id', activeSession.user.id)
      .single();
    if (error || !data) {
      throw new Error(error ? error.message : 'Profil utilisateur introuvable (exécutez schema.sql).');
    }
    if (data.active === false) {
      await client.auth.signOut();
      throw new Error('Ce compte est suspendu par l’administrateur.');
    }
    activeProfile = {
      id: data.id,
      username: data.username,
      display_name: data.display_name || data.username,
      role: data.role || 'Caissier',
      org_id: data.org_id || 'opta-main',
      active: data.active !== false,
      email: activeSession.user.email || '',
      is_cloud: true
    };
    const st = hooks.getState();
    st.supabase.org_id = activeProfile.org_id;
    await hooks.persist();
    return activeProfile;
  }

  async function signIn(email, password) {
    const st = hooks.getState();
    if (!st.supabase || !st.supabase.url || !st.supabase.anon_key) {
      throw new Error('Configurez d’abord l’URL et la clé publique Supabase.');
    }
    if (!client) {
      client = buildClient(st.supabase.url, st.supabase.anon_key);
      attachAuthListener();
    }
    emitStatus('connecting', 'Connexion à Supabase…');
    const { data, error } = await client.auth.signInWithPassword({ email, password });
    if (error) {
      refreshComputedStatus();
      throw new Error(error.message || 'Identifiants Supabase invalides.');
    }
    activeSession = data.session;
    const profile = await fetchProfile();
    hooks.onAuthChanged(profile);
    await pullFullSync();
    connectRealtime();
    await flushQueue();
    return profile;
  }

  async function signOut() {
    disconnectRealtime();
    if (client) {
      try { await client.auth.signOut(); } catch (_) {}
    }
    activeSession = null;
    activeProfile = null;
    refreshComputedStatus();
  }

  async function testConnection(url, anonKey) {
    const clean = String(url || '').trim().replace(/\/+$/, '');
    const key = String(anonKey || '').trim();
    if (!clean || !key) throw new Error('URL et clé publique requises.');
    const res = await fetch(`${clean}/auth/v1/settings`, {
      headers: { apikey: key }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} — vérifiez l’URL et la clé publique.`);
    // Check if schema.sql tables are deployed (PGRST205 means not run yet)
    const schemaCheck = await fetch(`${clean}/rest/v1/profiles?select=id&limit=1`, {
      headers: { apikey: key }
    });
    if (schemaCheck.status === 404) {
      throw new Error('Connexion OK, mais les tables SQL sont absentes. Exécutez supabase/schema.sql dans SQL Editor.');
    }
    return true;
  }

  /* ==================== OUTBOX / FILE D'ATTENTE OFFLINE ==================== */
  async function enqueue(opType, entityId, payload, expectedVersion) {
    const st = hooks.getState();
    if (!st) return null;
    st.sync_queue = Array.isArray(st.sync_queue) ? st.sync_queue : [];
    const entry = {
      id: `Q-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
      idempotency_key: payload.idempotency_key || makeIdempotencyKey(st.device_id, opType),
      op_type: opType,
      entity_id: entityId,
      expected_version: expectedVersion ?? null,
      payload: Object.assign({}, payload, { device_id: st.device_id }),
      created_at: new Date().toISOString(),
      attempts: 0,
      status: 'pending',
      last_error: ''
    };
    st.sync_queue.push(entry);
    await hooks.persist();
    refreshComputedStatus();

    if (navigator.onLine && isConfigured() && isAuthenticated()) {
      flushQueue();
    }
    return entry;
  }

  async function executeQueueItem(item) {
    if (item.op_type === 'upsert_member') {
      return client.rpc('rpc_upsert_member', {
        p_payload: item.payload,
        p_expected_version: item.expected_version,
        p_idempotency_key: item.idempotency_key
      });
    }
    if (item.op_type === 'record_saving') {
      return client.rpc('rpc_record_saving', {
        p_payload: item.payload,
        p_idempotency_key: item.idempotency_key
      });
    }
    if (item.op_type === 'submit_loan') {
      return client.rpc('rpc_submit_loan', {
        p_payload: item.payload,
        p_idempotency_key: item.idempotency_key
      });
    }
    if (item.op_type === 'decide_loan') {
      return client.rpc('rpc_decide_loan', {
        p_loan_id: item.payload.loan_id,
        p_decision: item.payload.decision,
        p_note: item.payload.note || '',
        p_expected_version: item.expected_version,
        p_idempotency_key: item.idempotency_key
      });
    }
    if (item.op_type === 'record_repayment') {
      return client.rpc('rpc_record_repayment', {
        p_payload: item.payload,
        p_idempotency_key: item.idempotency_key
      });
    }
    if (item.op_type === 'update_settings') {
      return client.rpc('rpc_update_settings', {
        p_payload: item.payload,
        p_expected_version: item.expected_version,
        p_idempotency_key: item.idempotency_key
      });
    }
    return { data: { status: 'rejected', message: `Type d’opération inconnu : ${item.op_type}` }, error: null };
  }

  async function flushQueue() {
    if (isFlushing || !navigator.onLine || !isConfigured() || !isAuthenticated()) return { processed: 0 };
    const st = hooks.getState();
    const pending = (st.sync_queue || []).filter((q) => q.status === 'pending' || (q.status === 'failed' && q.attempts < MAX_AUTO_RETRIES));
    if (!pending.length) {
      refreshComputedStatus();
      return { processed: 0 };
    }

    isFlushing = true;
    emitStatus('syncing', `Synchronisation de ${pending.length} opération(s)…`);
    let processed = 0;
    let conflicts = 0;

    try {
      for (const item of pending) {
        if (!navigator.onLine) break;
        item.status = 'syncing';
        item.attempts = (item.attempts || 0) + 1;
        await hooks.persist();

        let resp;
        try {
          resp = await executeQueueItem(item);
        } catch (netErr) {
          item.status = 'pending';
          item.last_error = netErr.message || 'Erreur réseau';
          await hooks.persist();
          scheduleRetry(item.attempts);
          break;
        }

        if (resp.error) {
          const code = resp.error.code || '';
          const msg = resp.error.message || 'Erreur serveur';
          // Permission error or invalid data -> failed (stop retrying automatically)
          if (code === '42501' || code === '22P02' || code === '23505') {
            item.status = 'failed';
            item.last_error = msg;
          } else {
            item.status = 'pending';
            item.last_error = msg;
            scheduleRetry(item.attempts);
          }
          await hooks.persist();
          continue;
        }

        const res = resp.data || {};
        if (res.status === 'ok') {
          if (res.record) applyServerRecord(mapOpToTable(item.op_type), res.record, st);
          if (res.loan) applyServerRecord('loans', res.loan, st);
          st.sync_queue = st.sync_queue.filter((q) => q.id !== item.id);
          st.supabase.last_sync_at = new Date().toISOString();
          processed++;
        } else if (res.status === 'conflict') {
          st.sync_queue = st.sync_queue.filter((q) => q.id !== item.id);
          st.sync_conflicts = Array.isArray(st.sync_conflicts) ? st.sync_conflicts : [];
          st.sync_conflicts.push({
            id: `CONF-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`,
            created_at: new Date().toISOString(),
            op_type: item.op_type,
            entity_id: item.entity_id,
            message: res.message || 'Conflit détecté avec la version serveur.',
            local_payload: item.payload,
            server_record: res.server_record || null
          });
          conflicts++;
          hooks.onToast(`Conflit détecté : ${res.message || item.op_type}`, 'warn');
        } else {
          // rejected
          item.status = 'failed';
          item.last_error = res.message || 'Opération refusée par le serveur.';
          hooks.onToast(`Opération refusée : ${item.last_error}`, 'error');
        }
        await hooks.persist();
      }
    } finally {
      isFlushing = false;
      if (processed > 0 || conflicts > 0) {
        hooks.onDataChanged('queue_flushed');
      }
      refreshComputedStatus();
    }
    return { processed, conflicts };
  }

  function scheduleRetry(attempts) {
    if (retryTimer) clearTimeout(retryTimer);
    const delay = Math.min(60000, 3000 * Math.pow(2, Math.max(0, attempts - 1)));
    retryTimer = setTimeout(() => {
      if (navigator.onLine && isConfigured() && isAuthenticated()) flushQueue();
    }, delay);
  }

  function mapOpToTable(opType) {
    if (opType === 'upsert_member') return 'members';
    if (opType === 'record_saving') return 'savings';
    if (opType === 'submit_loan' || opType === 'decide_loan') return 'loans';
    if (opType === 'record_repayment') return 'repayments';
    if (opType === 'update_settings') return 'settings';
    return '';
  }

  /* ==================== APPLICATION DES DONNÉES SERVEUR ==================== */
  function hasPendingFor(st, table, id) {
    return (st.sync_queue || []).some((q) => mapOpToTable(q.op_type) === table && q.entity_id === id && q.status !== 'failed');
  }

  function applyServerRecord(table, rec, st) {
    if (!rec || !table) return false;
    if (table === 'settings') {
      if (hasPendingFor(st, 'settings', st.supabase.org_id || 'opta-main')) return false;
      st.settings = Object.assign({}, st.settings, {
        org_name: rec.org_name,
        org_subtitle: rec.org_subtitle,
        org_phone: rec.org_phone,
        org_address: rec.org_address,
        theme_color: rec.theme_color,
        logo_data_url: rec.logo_data_url || '',
        version: rec.version || 1
      });
      return true;
    }

    if (table === 'members') {
      if (hasPendingFor(st, 'members', rec.id)) return false;
      const idx = st.members.findIndex((m) => m.id === rec.id);
      const norm = {
        id: rec.id,
        code: rec.code,
        first_name: rec.first_name,
        last_name: rec.last_name,
        phone: rec.phone || '',
        id_number: rec.id_number || '',
        birth_date: rec.birth_date || '',
        associate: rec.associate || '',
        organization: rec.organization || '',
        account_number: rec.account_number || '',
        address: rec.address || '',
        joined_on: rec.joined_on,
        status: rec.status || 'Actif',
        version: rec.version || 1,
        updated_at: rec.updated_at || new Date().toISOString()
      };
      if (idx >= 0) st.members[idx] = norm;
      else st.members.unshift(norm);
      return true;
    }

    if (table === 'savings') {
      const idx = st.savings.findIndex((o) => o.id === rec.id || (rec.idempotency_key && o.idempotency_key === rec.idempotency_key));
      const norm = {
        id: rec.id,
        member_id: rec.member_id,
        date: rec.date,
        operation: rec.operation,
        amount: Number(rec.amount),
        currency: rec.currency,
        reference: rec.reference,
        note: rec.note || '',
        idempotency_key: rec.idempotency_key || ''
      };
      if (idx >= 0) st.savings[idx] = norm;
      else st.savings.push(norm);
      return true;
    }

    if (table === 'loans') {
      if (hasPendingFor(st, 'loans', rec.id)) return false;
      const idx = st.loans.findIndex((l) => l.id === rec.id);
      const norm = {
        id: rec.id,
        reference: rec.reference,
        member_id: rec.member_id,
        principal: Number(rec.principal),
        currency: rec.currency,
        rate: Number(rec.rate),
        interest_method: rec.interest_method || 'flat',
        term_months: Number(rec.term_months),
        start_date: rec.start_date,
        due_date: rec.due_date,
        purpose: rec.purpose || '',
        penalty_type: rec.penalty_type || 'fixed',
        grace_days: Number(rec.grace_days || 0),
        penalty_amount: Number(rec.penalty_amount || 0),
        penalty_cap: rec.penalty_cap != null ? Number(rec.penalty_cap) : null,
        status: rec.status || 'En attente',
        decision_note: rec.decision_note || '',
        decided_by: rec.decided_by || '',
        decided_at: rec.decided_at || '',
        idempotency_key: rec.idempotency_key || '',
        version: rec.version || 1,
        updated_at: rec.updated_at || new Date().toISOString()
      };
      if (idx >= 0) st.loans[idx] = norm;
      else st.loans.push(norm);
      return true;
    }

    if (table === 'repayments') {
      const idx = (st.repayments || []).findIndex((p) => p.id === rec.id);
      const norm = {
        id: rec.id,
        loan_id: rec.loan_id,
        date: rec.date,
        amount: Number(rec.amount),
        currency: rec.currency,
        penalty_paid: Number(rec.penalty_paid || 0),
        interest_paid: Number(rec.interest_paid || 0),
        principal_paid: Number(rec.principal_paid || 0),
        reference: rec.reference,
        note: rec.note || '',
        idempotency_key: rec.idempotency_key || ''
      };
      if (!st.repayments) st.repayments = [];
      if (idx >= 0) st.repayments[idx] = norm;
      else st.repayments.push(norm);
      return true;
    }

    if (table === 'audit_logs') {
      const idx = st.audit.findIndex((a) => a.id === rec.id);
      const norm = {
        id: rec.id,
        at: rec.at || new Date().toISOString(),
        user: rec.actor_name || rec.user || 'système',
        category: rec.category || 'system',
        action: rec.action,
        details: rec.details || ''
      };
      if (idx >= 0) st.audit[idx] = norm;
      else st.audit.unshift(norm);
      return true;
    }

    return false;
  }

  async function pullFullSync() {
    return pullDelta(null);
  }

  async function pullDelta(sinceOverride) {
    if (!navigator.onLine || !isConfigured() || !isAuthenticated()) return false;
    const st = hooks.getState();
    const since = sinceOverride === undefined ? (st.supabase.last_cursor || null) : sinceOverride;
    emitStatus('syncing', 'Récupération des données…');
    try {
      const { data, error } = await client.rpc('rpc_bootstrap_sync', { p_since: since });
      if (error) throw error;
      if (!data) return false;

      if (data.settings) applyServerRecord('settings', data.settings, st);
      (data.members || []).forEach((r) => applyServerRecord('members', r, st));
      (data.savings || []).forEach((r) => applyServerRecord('savings', r, st));
      (data.loans || []).forEach((r) => applyServerRecord('loans', r, st));
      (data.repayments || []).forEach((r) => applyServerRecord('repayments', r, st));
      (data.audit || []).forEach((r) => applyServerRecord('audit_logs', r, st));
      if (Array.isArray(data.profiles)) {
        st.cloud_profiles = data.profiles;
      }

      st.supabase.last_cursor = data.server_time || new Date().toISOString();
      st.supabase.last_sync_at = new Date().toISOString();
      st.counters = {
        member: Math.max(st.counters.member || 0, st.members.length),
        saving: Math.max(st.counters.saving || 0, st.savings.length),
        loan: Math.max(st.counters.loan || 0, st.loans.length),
        receipt: Math.max(st.counters.receipt || 0, (st.repayments || []).length)
      };

      await hooks.persist();
      hooks.onDataChanged('pull_sync');
      refreshComputedStatus();
      return true;
    } catch (err) {
      emitStatus('error', err.message || 'Erreur de synchronisation');
      return false;
    }
  }

  /* ==================== TEMPS RÉEL (REALTIME WEBSOCKET) ==================== */
  function connectRealtime() {
    if (!client || !isAuthenticated() || !navigator.onLine) return;
    disconnectRealtime();
    const orgId = activeProfile.org_id || 'opta-main';
    const filter = `org_id=eq.${orgId}`;

    realtimeChannel = client.channel(`caisse-opta-${orgId}`);
    TABLES.forEach((table) => {
      realtimeChannel.on(
        'postgres_changes',
        { event: '*', schema: 'public', table, filter },
        async (payload) => {
          const rec = payload.new || payload.record;
          if (!rec) return;
          const st = hooks.getState();
          const changed = applyServerRecord(table, rec, st);
          if (changed) {
            st.supabase.last_sync_at = new Date().toISOString();
            await hooks.persist();
            hooks.onDataChanged(`realtime:${table}`);
            refreshComputedStatus();
          }
        }
      );
    });

    realtimeChannel.subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        refreshComputedStatus();
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        emitStatus('error', 'Flux temps réel interrompu — reconnexion…');
      }
    });
  }

  function disconnectRealtime() {
    if (realtimeChannel && client) {
      try { client.removeChannel(realtimeChannel); } catch (_) {}
    }
    realtimeChannel = null;
  }

  /* ==================== MIGRATION DES DONNÉES LOCALES → CLOUD ==================== */
  async function migrateLocalToCloud() {
    if (!isAuthenticated()) throw new Error('Connectez-vous d’abord à Supabase.');
    const st = hooks.getState();
    let queued = 0;

    if (activeProfile.role === 'Administrateur') {
      await enqueue('update_settings', st.supabase.org_id || 'opta-main', Object.assign({}, st.settings), null);
      queued++;
    }
    for (const m of st.members) {
      await enqueue('upsert_member', m.id, Object.assign({}, m, { idempotency_key: `mig-mem-${m.id}` }), null);
      queued++;
    }
    for (const op of st.savings) {
      await enqueue('record_saving', op.id, Object.assign({}, op, { idempotency_key: op.idempotency_key || `mig-sav-${op.id}` }), null);
      queued++;
    }
    for (const l of st.loans) {
      await enqueue('submit_loan', l.id, Object.assign({}, l, { idempotency_key: l.idempotency_key || `mig-loan-${l.id}` }), null);
      queued++;
    }
    for (const r of (st.repayments || [])) {
      await enqueue('record_repayment', r.id, Object.assign({}, r, { idempotency_key: r.idempotency_key || `mig-pay-${r.id}` }), null);
      queued++;
    }
    const res = await flushQueue();
    return { queued, processed: res.processed || 0, conflicts: res.conflicts || 0 };
  }

  /* ==================== RÉSOLUTION DE CONFLITS ==================== */
  async function resolveConflict(conflictId, strategy) {
    const st = hooks.getState();
    const conf = (st.sync_conflicts || []).find((c) => c.id === conflictId);
    if (!conf) return;

    if (strategy === 'keep_server') {
      if (conf.server_record) {
        applyServerRecord(mapOpToTable(conf.op_type), conf.server_record, st);
      }
      st.sync_conflicts = st.sync_conflicts.filter((c) => c.id !== conflictId);
      await hooks.persist();
      hooks.onDataChanged('conflict_resolved');
      refreshComputedStatus();
      return;
    }

    if (strategy === 'force_local') {
      const serverVersion = conf.server_record && conf.server_record.version ? conf.server_record.version : null;
      st.sync_conflicts = st.sync_conflicts.filter((c) => c.id !== conflictId);
      await hooks.persist();
      await enqueue(conf.op_type, conf.entity_id, Object.assign({}, conf.local_payload, {
        idempotency_key: makeIdempotencyKey(st.device_id, conf.op_type + '-retry')
      }), serverVersion);
      hooks.onDataChanged('conflict_retried');
      refreshComputedStatus();
    }
  }

  async function retryFailedQueue() {
    const st = hooks.getState();
    (st.sync_queue || []).forEach((q) => {
      if (q.status === 'failed') {
        q.status = 'pending';
        q.attempts = 0;
      }
    });
    await hooks.persist();
    return flushQueue();
  }

  async function discardQueueItem(queueId) {
    const st = hooks.getState();
    st.sync_queue = (st.sync_queue || []).filter((q) => q.id !== queueId);
    await hooks.persist();
    hooks.onDataChanged('queue_updated');
    refreshComputedStatus();
  }

  async function adminUpdateUserRole(userId, role, active) {
    if (!client || !isAuthenticated()) throw new Error('Non connecté à Supabase.');
    const { data, error } = await client.rpc('rpc_admin_set_user_role', {
      p_user_id: userId,
      p_role: role,
      p_active: active
    });
    if (error) throw error;
    await pullDelta(null);
    return data;
  }

  global.OptaSync = {
    init,
    configure,
    restoreSession,
    signIn,
    signOut,
    testConnection,
    enqueue,
    flushQueue,
    pullFullSync,
    pullDelta,
    connectRealtime,
    disconnectRealtime,
    migrateLocalToCloud,
    resolveConflict,
    retryFailedQueue,
    discardQueueItem,
    adminUpdateUserRole,
    refreshComputedStatus,
    isConfigured,
    isAuthenticated,
    getProfile: () => activeProfile,
    getStatus: () => currentStatus,
    makeIdempotencyKey
  };
})(window);
