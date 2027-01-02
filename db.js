/* ============================================================
   CAISSE OPTA — Couche de données locale (IndexedDB + fallback)
   Stockage 100 % hors-ligne, chiffrage mot de passe SHA-256 salé
   ============================================================ */

(function (global) {
  'use strict';

  const DB_NAME = 'caisse_opta_db';
  const DB_VERSION = 1;
  const STORE_STATE = 'app_state';
  const STATE_KEY = 'snapshot_v1';
  const LS_KEY = 'caisse_opta_state_v1';
  const DEFAULT_PASSWORD = 'OPTA-ChangeMe-2026';

  let memoryFallback = null;
  let dbPromise = null;

  function uid(prefix) {
    const rand = Math.random().toString(36).slice(2, 8).toUpperCase();
    return `${prefix}-${Date.now().toString(36).toUpperCase()}-${rand}`;
  }

  function todayISO() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function addMonthsISO(iso, months) {
    const parts = (iso || todayISO()).split('-').map(Number);
    const d = new Date(parts[0], (parts[1] || 1) - 1 + months, parts[2] || 1);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function addDaysISO(iso, days) {
    const parts = (iso || todayISO()).split('-').map(Number);
    const d = new Date(parts[0], (parts[1] || 1) - 1, (parts[2] || 1) + days);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function dateMinusMonthsISO(monthsAgo, dayOfMonth) {
    const d = new Date();
    d.setDate(1);
    d.setMonth(d.getMonth() - monthsAgo);
    const maxDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    d.setDate(Math.min(dayOfMonth, maxDay));
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  /* Pure-JS fallback hash if Web Crypto subtle is unavailable */
  function fallbackHash(str) {
    let h1 = 0xdeadbeef ^ str.length;
    let h2 = 0x41c6ce57 ^ str.length;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return 'fb_' + (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
  }

  async function hashPassword(password, salt) {
    const input = `${salt}::${password}`;
    if (global.crypto && global.crypto.subtle && typeof TextEncoder !== 'undefined') {
      try {
        const bytes = new TextEncoder().encode(input);
        const digest = await global.crypto.subtle.digest('SHA-256', bytes);
        return 'sha256_' + Array.from(new Uint8Array(digest))
          .map((b) => b.toString(16).padStart(2, '0'))
          .join('');
      } catch (_) {
        return fallbackHash(input);
      }
    }
    return fallbackHash(input);
  }

  function makeSalt() {
    if (global.crypto && global.crypto.getRandomValues) {
      const arr = new Uint8Array(12);
      global.crypto.getRandomValues(arr);
      return Array.from(arr).map((b) => b.toString(16).padStart(2, '0')).join('');
    }
    return Math.random().toString(36).slice(2) + Date.now().toString(36);
  }

  async function createEmptyState(keepUsers) {
    const salt = makeSalt();
    const pwdHash = await hashPassword(DEFAULT_PASSWORD, salt);
    const defaultUser = {
      username: 'admin',
      display_name: 'Administrateur',
      role: 'Administrateur',
      active: true,
      salt,
      password_hash: pwdHash,
      must_change_password: true,
      created_at: new Date().toISOString()
    };

    return {
      schema_version: 3,
      device_id: makeSalt().slice(0, 10).toUpperCase(),
      updated_at: new Date().toISOString(),
      settings: {
        org_name: 'Caisse OPTA',
        org_subtitle: 'Gestion coopérative',
        org_phone: '+509 3700-0000',
        org_address: 'Port-au-Prince, Haïti',
        theme_color: '#143d2d',
        logo_data_url: '',
        version: 1
      },
      supabase: {
        url: (global.OPTA_CLOUD_CONFIG && global.OPTA_CLOUD_CONFIG.supabaseUrl) || '',
        anon_key: (global.OPTA_CLOUD_CONFIG && global.OPTA_CLOUD_CONFIG.supabaseAnonKey) || '',
        org_id: (global.OPTA_CLOUD_CONFIG && global.OPTA_CLOUD_CONFIG.orgId) || 'opta-main',
        enabled: !!(global.OPTA_CLOUD_CONFIG && global.OPTA_CLOUD_CONFIG.supabaseUrl && global.OPTA_CLOUD_CONFIG.supabaseAnonKey),
        last_sync_at: '',
        last_cursor: ''
      },
      sync_queue: [],
      sync_conflicts: [],
      sync: {
        endpoint: '',
        table_name: 'caisse_opta_snapshots',
        api_key: '',
        workspace_id: 'default',
        last_sync_at: ''
      },
      users: keepUsers && keepUsers.length ? keepUsers : [defaultUser],
      members: [],
      savings: [],
      loans: [],
      repayments: [],
      audit: [
        {
          id: uid('AUD'),
          at: new Date().toISOString(),
          user: 'système',
          category: 'system',
          action: 'Initialisation',
          details: 'Base locale Caisse OPTA initialisée.'
        }
      ],
      counters: {
        member: 0,
        saving: 0,
        loan: 0,
        receipt: 0
      },
      is_demo: false
    };
  }

  async function createDemoState(keepUsers) {
    const state = await createEmptyState(keepUsers);
    state.is_demo = true;

    const m1 = {
      id: 'MEM-1',
      code: 'OPTA-0001',
      first_name: 'Marie-Claire',
      last_name: 'Joseph',
      phone: '+509 3742-1810',
      id_number: '003-842-910-4',
      birth_date: '1988-05-14',
      associate: 'Rénald Joseph',
      organization: 'Église Béthanie',
      account_number: '01-HTG-0001',
      address: 'Delmas 33, Port-au-Prince',
      joined_on: dateMinusMonthsISO(5, 10),
      status: 'Actif'
    };
    const m2 = {
      id: 'MEM-2',
      code: 'OPTA-0002',
      first_name: 'Jean-Baptiste',
      last_name: 'Pierre',
      phone: '+509 4815-6022',
      id_number: '004-219-630-8',
      birth_date: '1982-11-02',
      associate: 'Nadine Pierre',
      organization: 'Coopérative Solidarité',
      account_number: '01-HTG-0002',
      address: 'Carrefour-Feuilles, Port-au-Prince',
      joined_on: dateMinusMonthsISO(5, 18),
      status: 'Actif'
    };
    const m3 = {
      id: 'MEM-3',
      code: 'OPTA-0003',
      first_name: 'Roseline',
      last_name: 'Antoine',
      phone: '+509 3610-4479',
      id_number: '002-774-521-1',
      birth_date: '1993-02-27',
      associate: 'Kervens Antoine',
      organization: 'Association des Commerçantes',
      account_number: '01-HTG-0003',
      address: 'Pétion-Ville, Haïti',
      joined_on: dateMinusMonthsISO(4, 6),
      status: 'Actif'
    };
    const m4 = {
      id: 'MEM-4',
      code: 'OPTA-0004',
      first_name: 'Jean-Luc',
      last_name: 'Désir',
      phone: '+509 3129-8840',
      id_number: '005-110-209-6',
      birth_date: '1979-08-19',
      associate: 'Mirlande Désir',
      organization: 'Église Béthanie',
      account_number: '01-HTG-0004',
      address: 'Tabarre 41, Port-au-Prince',
      joined_on: dateMinusMonthsISO(3, 12),
      status: 'Actif'
    };
    const m5 = {
      id: 'MEM-5',
      code: 'OPTA-0005',
      first_name: 'Jacques-Michel',
      last_name: 'Laurent',
      phone: '+509 4402-7315',
      id_number: '001-659-482-3',
      birth_date: '1990-07-08',
      associate: 'Sonia Laurent',
      organization: 'Groupe Jeunesse OPTA',
      account_number: '01-HTG-0005',
      address: 'Cap-Haïtien, Nord',
      joined_on: dateMinusMonthsISO(2, 5),
      status: 'Suspendu'
    };
    state.members = [m1, m2, m3, m4, m5];

    const savings = [
      { id: 'SAV-1', member_id: 'MEM-1', date: dateMinusMonthsISO(5, 11), operation: 'Dépôt', amount: 25000, currency: 'HTG', reference: 'EP-2026-0001', note: 'Dépôt initial d’adhésion' },
      { id: 'SAV-2', member_id: 'MEM-2', date: dateMinusMonthsISO(5, 19), operation: 'Dépôt', amount: 40000, currency: 'HTG', reference: 'EP-2026-0002', note: 'Cotisation d’ouverture' },
      { id: 'SAV-3', member_id: 'MEM-2', date: dateMinusMonthsISO(4, 15), operation: 'Dépôt', amount: 300, currency: 'USD', reference: 'EP-2026-0003', note: 'Épargne devise USD' },
      { id: 'SAV-4', member_id: 'MEM-3', date: dateMinusMonthsISO(4, 8), operation: 'Dépôt', amount: 32000, currency: 'HTG', reference: 'EP-2026-0004', note: 'Versement commercial' },
      { id: 'SAV-5', member_id: 'MEM-1', date: dateMinusMonthsISO(3, 10), operation: 'Dépôt', amount: 18000, currency: 'HTG', reference: 'EP-2026-0005', note: 'Épargne mensuelle' },
      { id: 'SAV-6', member_id: 'MEM-4', date: dateMinusMonthsISO(3, 14), operation: 'Dépôt', amount: 500, currency: 'USD', reference: 'EP-2026-0006', note: 'Dépôt USD initial' },
      { id: 'SAV-7', member_id: 'MEM-3', date: dateMinusMonthsISO(2, 12), operation: 'Retrait', amount: 7500, currency: 'HTG', reference: 'EP-2026-0007', note: 'Approvisionnement stock' },
      { id: 'SAV-8', member_id: 'MEM-4', date: dateMinusMonthsISO(2, 20), operation: 'Dépôt', amount: 22000, currency: 'HTG', reference: 'EP-2026-0008', note: 'Cotisation régulière' },
      { id: 'SAV-9', member_id: 'MEM-1', date: dateMinusMonthsISO(1, 9), operation: 'Dépôt', amount: 250, currency: 'USD', reference: 'EP-2026-0009', note: 'Versement épargne projet' },
      { id: 'SAV-10', member_id: 'MEM-2', date: dateMinusMonthsISO(1, 21), operation: 'Retrait', amount: 100, currency: 'USD', reference: 'EP-2026-0010', note: 'Retrait partiel' },
      { id: 'SAV-11', member_id: 'MEM-5', date: dateMinusMonthsISO(1, 5), operation: 'Dépôt', amount: 15000, currency: 'HTG', reference: 'EP-2026-0011', note: 'Versement initial' },
      { id: 'SAV-12', member_id: 'MEM-1', date: addDaysISO(todayISO(), -4), operation: 'Dépôt', amount: 12000, currency: 'HTG', reference: 'EP-2026-0012', note: 'Dépôt hebdomadaire' },
      { id: 'SAV-13', member_id: 'MEM-3', date: addDaysISO(todayISO(), -2), operation: 'Dépôt', amount: 14500, currency: 'HTG', reference: 'EP-2026-0013', note: 'Versement guichet' }
    ];
    state.savings = savings;

    const l1Start = dateMinusMonthsISO(1, 10);
    const l2Start = dateMinusMonthsISO(3, 5);
    const l3Start = addDaysISO(todayISO(), -3);

    const loans = [
      {
        id: 'CR-1',
        reference: 'CR-2026-0001',
        member_id: 'MEM-1',
        principal: 50000,
        currency: 'HTG',
        rate: 10,
        interest_method: 'flat',
        term_months: 6,
        start_date: l1Start,
        due_date: addMonthsISO(l1Start, 6),
        purpose: 'Extension fonds de commerce',
        penalty_type: 'fixed',
        grace_days: 5,
        penalty_amount: 500,
        penalty_cap: 2500,
        status: 'Approuvé',
        decision_note: 'Approuvé par le comité à l’unanimité',
        decided_by: 'admin',
        decided_at: l1Start,
        created_at: l1Start
      },
      {
        id: 'CR-2',
        reference: 'CR-2026-0002',
        member_id: 'MEM-2',
        principal: 600,
        currency: 'USD',
        rate: 2.5,
        interest_method: 'declining',
        term_months: 4,
        start_date: l2Start,
        due_date: addMonthsISO(l2Start, 4),
        purpose: 'Achat équipement atelier',
        penalty_type: 'daily',
        grace_days: 5,
        penalty_amount: 2,
        penalty_cap: 60,
        status: 'Approuvé',
        decision_note: 'Dossier validé avec garantie épargne (intérêts dégressifs)',
        decided_by: 'admin',
        decided_at: l2Start,
        created_at: l2Start
      },
      {
        id: 'CR-3',
        reference: 'CR-2026-0003',
        member_id: 'MEM-3',
        principal: 30000,
        currency: 'HTG',
        rate: 12,
        interest_method: 'flat',
        term_months: 5,
        start_date: todayISO(),
        due_date: addMonthsISO(todayISO(), 5),
        purpose: 'Frais scolaires & stock saisonnier',
        penalty_type: 'percent',
        grace_days: 5,
        penalty_amount: 5,
        penalty_cap: 3000,
        status: 'En attente',
        decision_note: '',
        decided_by: '',
        decided_at: '',
        created_at: l3Start
      }
    ];
    state.loans = loans;

    state.repayments = [
      {
        id: 'PAY-1',
        loan_id: 'CR-1',
        date: addMonthsISO(l1Start, 1),
        amount: 9166.67,
        currency: 'HTG',
        penalty_paid: 0,
        interest_paid: 833.33,
        principal_paid: 8333.34,
        reference: 'RC-2026-0001',
        note: 'Échéance n°1 réglée'
      },
      {
        id: 'PAY-2',
        loan_id: 'CR-2',
        date: addMonthsISO(l2Start, 1),
        amount: 159.49,
        currency: 'USD',
        penalty_paid: 0,
        interest_paid: 15.00,
        principal_paid: 144.49,
        reference: 'RC-2026-0002',
        note: 'Mensualité 1 reçue (dégressif)'
      }
    ];

    state.counters = {
      member: 5,
      saving: savings.length,
      loan: loans.length,
      receipt: 2
    };

    state.audit = [
      { id: 'AUD-5', at: new Date().toISOString(), user: 'système', category: 'system', action: 'Données démo chargées', details: '5 membres, 13 opérations d’épargne et 3 crédits de démonstration prêts.' },
      { id: 'AUD-4', at: new Date(Date.now() - 1000 * 60 * 60 * 24 * 2).toISOString(), user: 'admin', category: 'saving', action: 'Dépôt épargne', details: 'EP-2026-0013 — Roseline Antoine (+14 500,00 HTG)' },
      { id: 'AUD-3', at: new Date(Date.now() - 1000 * 60 * 60 * 24 * 3).toISOString(), user: 'admin', category: 'loan', action: 'Demande de crédit', details: 'CR-2026-0003 — Roseline Antoine (30 000,00 HTG) soumise au comité' },
      { id: 'AUD-2', at: new Date(Date.now() - 1000 * 60 * 60 * 24 * 4).toISOString(), user: 'admin', category: 'saving', action: 'Dépôt épargne', details: 'EP-2026-0012 — Marie-Claire Joseph (+12 000,00 HTG)' },
      { id: 'AUD-1', at: new Date(Date.now() - 1000 * 60 * 60 * 24 * 6).toISOString(), user: 'admin', category: 'loan', action: 'Approbation crédit', details: 'CR-2026-0001 — Marie-Claire Joseph (50 000,00 HTG)' }
    ];

    return state;
  }

  function openIDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (!global.indexedDB) {
        reject(new Error('IndexedDB indisponible'));
        return;
      }
      const req = global.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_STATE)) {
          db.createObjectStore(STORE_STATE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('Erreur IndexedDB'));
    });
    return dbPromise;
  }

  async function idbGet() {
    const db = await openIDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_STATE, 'readonly');
      const store = tx.objectStore(STORE_STATE);
      const req = store.get(STATE_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbSet(data) {
    const db = await openIDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_STATE, 'readwrite');
      const store = tx.objectStore(STORE_STATE);
      const req = store.put(data, STATE_KEY);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }

  function normalizeState(st) {
    if (!st || typeof st !== 'object') return st;
    st.schema_version = 3;
    if (!st.device_id) st.device_id = makeSalt().slice(0, 10).toUpperCase();
    st.settings = Object.assign({
      org_name: 'Caisse OPTA',
      org_subtitle: 'Gestion coopérative',
      org_phone: '+509 3700-0000',
      org_address: 'Port-au-Prince, Haïti',
      theme_color: '#143d2d',
      logo_data_url: '',
      version: 1
    }, st.settings || {});
    if (!st.settings.version) st.settings.version = 1;
    st.supabase = Object.assign({
      url: '',
      anon_key: '',
      org_id: 'opta-main',
      enabled: false,
      last_sync_at: '',
      last_cursor: ''
    }, st.supabase || {});
    // Apply baked-in config.js defaults only if user hasn't configured one yet
    if (global.OPTA_CLOUD_CONFIG && global.OPTA_CLOUD_CONFIG.supabaseUrl && !st.supabase.url) {
      st.supabase.url = global.OPTA_CLOUD_CONFIG.supabaseUrl;
      st.supabase.anon_key = global.OPTA_CLOUD_CONFIG.supabaseAnonKey || '';
      st.supabase.org_id = global.OPTA_CLOUD_CONFIG.orgId || 'opta-main';
      st.supabase.enabled = true;
    }
    st.sync_queue = Array.isArray(st.sync_queue) ? st.sync_queue : [];
    st.sync_conflicts = Array.isArray(st.sync_conflicts) ? st.sync_conflicts : [];
    st.sync = Object.assign({
      endpoint: '',
      table_name: 'caisse_opta_snapshots',
      api_key: '',
      workspace_id: 'default',
      last_sync_at: ''
    }, st.sync || {});
    st.users = (st.users || []).map((u) => Object.assign({ active: true, role: 'Administrateur' }, u));
    st.members = (Array.isArray(st.members) ? st.members : []).map((m) => Object.assign({ version: 1 }, m));
    st.savings = Array.isArray(st.savings) ? st.savings : [];
    st.loans = (Array.isArray(st.loans) ? st.loans : []).map((l) => Object.assign({ interest_method: 'flat', version: 1 }, l));
    st.repayments = Array.isArray(st.repayments) ? st.repayments : [];
    st.audit = Array.isArray(st.audit) ? st.audit : [];
    st.counters = Object.assign({ member: 0, saving: 0, loan: 0, receipt: 0 }, st.counters || {});
    return st;
  }

  function mergeById(localArr, incomingArr, keepIncoming) {
    const map = new Map();
    for (const item of (localArr || [])) {
      const k = item.id || item.username;
      if (k) map.set(k, item);
    }
    let added = 0;
    let updated = 0;
    for (const item of (incomingArr || [])) {
      const k = item.id || item.username;
      if (!k) continue;
      if (!map.has(k)) {
        map.set(k, item);
        added++;
      } else if (keepIncoming) {
        const cur = map.get(k);
        const curTs = cur.updated_at || cur.at || '';
        const incTs = item.updated_at || item.at || '';
        if (incTs > curTs) {
          map.set(k, item);
          updated++;
        }
      }
    }
    return { list: Array.from(map.values()), added, updated };
  }

  function mergeStates(localState, incomingState) {
    const a = normalizeState(JSON.parse(JSON.stringify(localState)));
    const b = normalizeState(JSON.parse(JSON.stringify(incomingState)));
    const mRes = mergeById(a.members, b.members, true);
    const sRes = mergeById(a.savings, b.savings, false);
    const lRes = mergeById(a.loans, b.loans, true);
    const rRes = mergeById(a.repayments, b.repayments, false);
    const uRes = mergeById(a.users, b.users, false);
    const aRes = mergeById(a.audit, b.audit, false);

    a.members = mRes.list;
    a.savings = sRes.list;
    a.loans = lRes.list;
    a.repayments = rRes.list;
    a.users = uRes.list;
    a.audit = aRes.list.sort((x, y) => new Date(y.at).getTime() - new Date(x.at).getTime()).slice(0, 1500);
    a.counters = {
      member: Math.max(a.counters.member || 0, b.counters.member || 0, a.members.length),
      saving: Math.max(a.counters.saving || 0, b.counters.saving || 0, a.savings.length),
      loan: Math.max(a.counters.loan || 0, b.counters.loan || 0, a.loans.length),
      receipt: Math.max(a.counters.receipt || 0, b.counters.receipt || 0, a.repayments.length)
    };
    a.updated_at = new Date().toISOString();
    return {
      state: a,
      stats: {
        membersAdded: mRes.added,
        membersUpdated: mRes.updated,
        savingsAdded: sRes.added,
        loansAdded: lRes.added,
        loansUpdated: lRes.updated,
        repaymentsAdded: rRes.added,
        usersAdded: uRes.added
      }
    };
  }

  async function loadState() {
    // 1. IndexedDB
    try {
      const fromIdb = await idbGet();
      if (fromIdb && Array.isArray(fromIdb.members)) {
        return { state: normalizeState(fromIdb), engine: 'IndexedDB' };
      }
    } catch (_) {
      // Fallback below
    }

    // 2. localStorage
    try {
      const raw = global.localStorage.getItem(LS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.members)) {
          return { state: normalizeState(parsed), engine: 'localStorage' };
        }
      }
    } catch (_) {
      // Fallback below
    }

    // 3. Memory fallback
    if (memoryFallback) {
      return { state: normalizeState(memoryFallback), engine: 'Mémoire' };
    }

    // First launch: load rich demo state
    const seeded = await createDemoState();
    const engine = await saveState(seeded);
    return { state: seeded, engine };
  }

  async function saveState(state) {
    state.updated_at = new Date().toISOString();
    memoryFallback = state;

    try {
      await idbSet(state);
      try { global.localStorage.setItem(LS_KEY, JSON.stringify(state)); } catch (_) {}
      return 'IndexedDB';
    } catch (_) {
      try {
        global.localStorage.setItem(LS_KEY, JSON.stringify(state));
        return 'localStorage';
      } catch (__) {
        return 'Mémoire';
      }
    }
  }

  function validateBackup(data) {
    if (!data || typeof data !== 'object') return false;
    return (
      Array.isArray(data.members) &&
      Array.isArray(data.savings) &&
      Array.isArray(data.loans) &&
      Array.isArray(data.audit)
    );
  }

  global.OptaDB = {
    DEFAULT_PASSWORD,
    uid,
    todayISO,
    addMonthsISO,
    addDaysISO,
    makeSalt,
    hashPassword,
    loadState,
    saveState,
    normalizeState,
    mergeStates,
    createEmptyState,
    createDemoState,
    validateBackup
  };
})(window);
