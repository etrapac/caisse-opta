/* ============================================================
   CAISSE OPTA — Logique applicative complète (Vanilla JS)
   Gestion des membres, épargne HTG/USD, crédits, échéanciers,
   pénalités de retard, reçus imprimables, graphiques SVG & audit.
   ============================================================ */

(function () {
  'use strict';

  const DB = window.OptaDB;

  let state = null;
  let storageEngine = 'IndexedDB';
  let currentUser = null;
  let currentPage = 'dashboard';
  let chartCurrency = 'HTG';
  let activeMemberId = null;
  let activeLoanId = null;
  let deferredInstallPrompt = null;
  let pwdBannerDismissed = false;

  const PAGE_TITLES = {
    dashboard: 'Tableau de bord',
    members: 'Membres',
    savings: 'Épargne',
    loans: 'Crédits',
    audit: 'Journal d’audit',
    settings: 'Paramètres & Sauvegardes'
  };

  const PENALTY_LABELS = {
    fixed: 'Forfait après grâce',
    daily: 'Montant / jour de retard',
    percent: '% de la mensualité en retard',
    progressive: 'Progressive (par semaine)'
  };

  /* ==================== UTILITAIRES ==================== */
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function esc(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function round2(n) {
    return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
  }

  function fmtNum(n) {
    return new Intl.NumberFormat('fr-FR', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    }).format(round2(n || 0));
  }

  function fmtMoney(n, cur) {
    return `${fmtNum(n)} ${cur || 'HTG'}`;
  }

  function fmtDate(iso) {
    if (!iso) return '—';
    const d = iso.length === 10 ? new Date(iso + 'T12:00:00') : new Date(iso);
    if (Number.isNaN(d.getTime())) return esc(iso);
    return d.toLocaleDateString('fr-FR', { day: '2-digit', month: 'short', year: 'numeric' });
  }

  function fmtDateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return esc(iso);
    return d.toLocaleString('fr-FR', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  }

  function daysBetween(isoStart, isoEnd) {
    const a = new Date(isoStart + 'T12:00:00');
    const b = new Date(isoEnd + 'T12:00:00');
    return Math.floor((b.getTime() - a.getTime()) / (1000 * 60 * 60 * 24));
  }

  function toast(message, type) {
    const stack = $('#toast');
    const el = document.createElement('div');
    el.className = 'toast' + (type === 'error' ? ' toast-error' : type === 'warn' ? ' toast-warn' : '');
    el.textContent = message;
    stack.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.25s ease';
      setTimeout(() => el.remove(), 260);
    }, 3400);
  }

  function csvCell(v) {
    const s = String(v ?? '').replace(/"/g, '""');
    return `"${s}"`;
  }

  function downloadFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportCSV(filename, headers, rows) {
    const bom = '\uFEFF';
    const csv = [headers.map(csvCell).join(';')]
      .concat(rows.map((r) => r.map(csvCell).join(';')))
      .join('\r\n');
    downloadFile(filename, bom + csv, 'text/csv;charset=utf-8;');
    toast(`Export CSV téléchargé : ${filename}`);
  }

  function nextCode(counterKey, prefix, pad) {
    state.counters = state.counters || { member: 0, saving: 0, loan: 0, receipt: 0 };
    state.counters[counterKey] = (state.counters[counterKey] || 0) + 1;
    const year = new Date().getFullYear();
    const num = String(state.counters[counterKey]).padStart(pad || 4, '0');
    return prefix === 'OPTA' ? `OPTA-${num}` : `${prefix}-${year}-${num}`;
  }

  async function logAudit(category, action, details) {
    state.audit.unshift({
      id: DB.uid('AUD'),
      at: new Date().toISOString(),
      user: currentUser ? currentUser.username : 'système',
      category,
      action,
      details
    });
    if (state.audit.length > 1500) state.audit.length = 1500;
    await persist();
  }

  async function persist() {
    storageEngine = await DB.saveState(state);
    updateModePill();
  }

  function updateModePill() {
    const pill = $('#modePill');
    const txt = $('#modePillText');
    if (!pill || !txt) return;
    const offline = !navigator.onLine;
    pill.classList.toggle('pill-offline', offline);
    txt.textContent = offline ? `Hors-ligne · ${storageEngine}` : `Mode local · ${storageEngine}`;
  }

  /* ==================== MODALE CONFIRMATION ==================== */
  function askConfirm(opts) {
    return new Promise((resolve) => {
      const overlay = $('#confirmOverlay');
      const title = $('#confirmTitle');
      const msg = $('#confirmMessage');
      const inputWrap = $('#confirmInputWrap');
      const inputLabel = $('#confirmInputLabel');
      const input = $('#confirmInput');
      const okBtn = $('#confirmOkBtn');
      const cancelBtn = $('#confirmCancelBtn');
      const closeX = $('#confirmCloseX');

      title.textContent = opts.title || 'Confirmer l’action';
      msg.textContent = opts.message || '';
      okBtn.textContent = opts.okText || 'Confirmer';
      okBtn.className = 'btn ' + (opts.danger ? 'btn-danger' : 'btn-primary');

      if (opts.input) {
        inputWrap.classList.remove('hidden');
        inputLabel.textContent = opts.inputLabel || 'Motif / note';
        input.value = opts.inputValue || '';
        input.placeholder = opts.inputPlaceholder || '';
      } else {
        inputWrap.classList.add('hidden');
      }

      overlay.classList.remove('hidden');
      if (opts.input) setTimeout(() => input.focus(), 60);

      const finish = (accepted) => {
        overlay.classList.add('hidden');
        okBtn.onclick = null;
        cancelBtn.onclick = null;
        closeX.onclick = null;
        overlay.onclick = null;
        if (!accepted) resolve(null);
        else resolve(opts.input ? input.value.trim() : true);
      };

      okBtn.onclick = () => finish(true);
      cancelBtn.onclick = () => finish(false);
      closeX.onclick = () => finish(false);
      overlay.onclick = (e) => { if (e.target === overlay) finish(false); };
    });
  }

  /* ==================== CALCULS MÉTIER ==================== */
  function memberById(id) {
    return state.members.find((m) => m.id === id) || null;
  }

  function memberName(id) {
    const m = memberById(id);
    return m ? `${m.first_name} ${m.last_name}` : 'Membre inconnu';
  }

  function getMemberBalances(memberId) {
    const bal = { HTG: 0, USD: 0, inHTG: 0, outHTG: 0, inUSD: 0, outUSD: 0 };
    for (const op of state.savings) {
      if (op.member_id !== memberId) continue;
      const amt = Number(op.amount) || 0;
      const sign = op.operation === 'Dépôt' ? 1 : -1;
      if (op.currency === 'USD') {
        bal.USD = round2(bal.USD + sign * amt);
        if (sign > 0) bal.inUSD = round2(bal.inUSD + amt);
        else bal.outUSD = round2(bal.outUSD + amt);
      } else {
        bal.HTG = round2(bal.HTG + sign * amt);
        if (sign > 0) bal.inHTG = round2(bal.inHTG + amt);
        else bal.outHTG = round2(bal.outHTG + amt);
      }
    }
    return bal;
  }

  function getGlobalSavingsTotals() {
    const t = { inHTG: 0, outHTG: 0, netHTG: 0, inUSD: 0, outUSD: 0, netUSD: 0 };
    for (const op of state.savings) {
      const amt = Number(op.amount) || 0;
      const isDep = op.operation === 'Dépôt';
      if (op.currency === 'USD') {
        if (isDep) t.inUSD += amt; else t.outUSD += amt;
      } else {
        if (isDep) t.inHTG += amt; else t.outHTG += amt;
      }
    }
    t.inHTG = round2(t.inHTG);
    t.outHTG = round2(t.outHTG);
    t.netHTG = round2(t.inHTG - t.outHTG);
    t.inUSD = round2(t.inUSD);
    t.outUSD = round2(t.outUSD);
    t.netUSD = round2(t.inUSD - t.outUSD);
    return t;
  }

  function buildLoanSchedule(loan) {
    const n = Math.max(1, parseInt(loan.term_months, 10) || 1);
    const principal = round2(loan.principal);
    const interest = round2(principal * (Number(loan.rate) / 100));
    const total = round2(principal + interest);

    const baseCap = Math.floor((principal / n) * 100) / 100;
    const baseInt = Math.floor((interest / n) * 100) / 100;

    let capAcc = 0;
    let intAcc = 0;
    const schedule = [];
    for (let i = 1; i <= n; i++) {
      const cap = i === n ? round2(principal - capAcc) : baseCap;
      const intr = i === n ? round2(interest - intAcc) : baseInt;
      capAcc = round2(capAcc + cap);
      intAcc = round2(intAcc + intr);
      const due = i === n && loan.due_date ? loan.due_date : DB.addMonthsISO(loan.start_date, i);
      schedule.push({
        number: i,
        due_date: due,
        principal: cap,
        interest: intr,
        total: round2(cap + intr)
      });
    }
    return { principal, interest, total, schedule };
  }

  function computeLoanSummary(loan) {
    const { principal, interest, total, schedule } = buildLoanSchedule(loan);
    const payments = (state.repayments || []).filter((p) => p.loan_id === loan.id);

    const paidTotal = round2(payments.reduce((s, p) => s + Number(p.amount || 0), 0));
    const paidPenalty = round2(payments.reduce((s, p) => s + Number(p.penalty_paid || 0), 0));
    const paidInterest = round2(payments.reduce((s, p) => s + Number(p.interest_paid || 0), 0));
    const paidPrincipal = round2(payments.reduce((s, p) => s + Number(p.principal_paid || 0), 0));

    const remainingInterest = round2(Math.max(0, interest - paidInterest));
    const remainingPrincipal = round2(Math.max(0, principal - paidPrincipal));
    const remainingBase = round2(remainingInterest + remainingPrincipal);

    // Apply paidBase (interest + principal) to schedule installments chronologically
    let pool = round2(paidInterest + paidPrincipal);
    const today = DB.todayISO();
    let earliestOverdue = null;
    let overdueAmount = 0;

    const rows = schedule.map((inst) => {
      let paid = 0;
      let status = 'À venir';
      if (pool >= inst.total - 0.009) {
        paid = inst.total;
        pool = round2(pool - inst.total);
        status = 'Payée';
      } else if (pool > 0.009) {
        paid = pool;
        pool = 0;
        status = 'Partielle';
      }
      const left = round2(Math.max(0, inst.total - paid));
      if (loan.status === 'Approuvé' && left > 0.009 && inst.due_date < today) {
        status = 'En retard';
        if (!earliestOverdue) earliestOverdue = inst;
        overdueAmount = round2(overdueAmount + left);
      }
      return { ...inst, paid, left, status };
    });

    // Late penalty calculation
    let daysLate = 0;
    let penaltyAccrued = 0;
    const grace = Math.max(0, parseInt(loan.grace_days, 10) || 0);
    const pVal = Math.max(0, Number(loan.penalty_amount) || 0);
    const pCap = loan.penalty_cap !== '' && loan.penalty_cap != null && Number(loan.penalty_cap) > 0
      ? Number(loan.penalty_cap)
      : null;

    if (loan.status === 'Approuvé' && earliestOverdue && pVal > 0) {
      const rawDays = daysBetween(earliestOverdue.due_date, today);
      if (rawDays > grace) {
        daysLate = rawDays - grace;
        if (loan.penalty_type === 'fixed') {
          penaltyAccrued = pVal;
        } else if (loan.penalty_type === 'daily') {
          penaltyAccrued = pVal * daysLate;
        } else if (loan.penalty_type === 'percent') {
          penaltyAccrued = overdueAmount * (pVal / 100);
        } else if (loan.penalty_type === 'progressive') {
          const weeks = Math.ceil(daysLate / 7);
          penaltyAccrued = pVal * weeks;
        }
        if (pCap !== null) penaltyAccrued = Math.min(penaltyAccrued, pCap);
        penaltyAccrued = round2(penaltyAccrued);
      }
    }

    const penaltyDue = round2(Math.max(0, penaltyAccrued - paidPenalty));
    const isOverdue = loan.status === 'Approuvé' && !!earliestOverdue;
    const totalRemainingWithPenalty = round2(remainingBase + penaltyDue);

    let displayStatus = loan.status;
    if (loan.status === 'Approuvé' && remainingBase <= 0.009) {
      displayStatus = 'Remboursé';
    } else if (isOverdue) {
      displayStatus = 'En retard';
    }

    return {
      principal,
      interest,
      total,
      paidTotal,
      paidPenalty,
      paidInterest,
      paidPrincipal,
      remainingInterest,
      remainingPrincipal,
      remainingBase,
      penaltyAccrued,
      penaltyDue,
      totalRemainingWithPenalty,
      daysLate,
      isOverdue,
      earliestOverdue,
      overdueAmount,
      displayStatus,
      schedule: rows,
      payments
    };
  }

  /* ==================== AUTHENTIFICATION ==================== */
  async function handleLogin(e) {
    e.preventDefault();
    const errEl = $('#loginError');
    errEl.classList.add('hidden');
    const username = $('#username').value.trim();
    const password = $('#password').value;

    const user = (state.users || []).find(
      (u) => u.username.toLowerCase() === username.toLowerCase()
    );
    if (!user) {
      errEl.textContent = 'Identifiant ou mot de passe incorrect.';
      errEl.classList.remove('hidden');
      return;
    }

    const computed = await DB.hashPassword(password, user.salt);
    if (computed !== user.password_hash) {
      errEl.textContent = 'Identifiant ou mot de passe incorrect.';
      errEl.classList.remove('hidden');
      return;
    }

    currentUser = user;
    $('#login').classList.add('hidden');
    $('#app').classList.remove('hidden');
    $('#userLabel').textContent = user.username;
    $('#userRoleLabel').textContent = user.role || 'Administrateur';
    $('#userAvatar').textContent = (user.username || 'A').slice(0, 1).toUpperCase();
    $('#pwdAccountLabel').textContent = user.username;
    $('#password').value = '';

    await logAudit('auth', 'Connexion', `Connexion réussie (${user.username})`);
    checkDefaultPwdBanner();
    navigate('dashboard');
    toast(`Bienvenue, ${user.username}`);
  }

  function checkDefaultPwdBanner() {
    const show = currentUser && currentUser.must_change_password && !pwdBannerDismissed;
    $('#defaultPwdBanner').classList.toggle('hidden', !show);
  }

  async function handleLogout() {
    if (currentUser) {
      await logAudit('auth', 'Déconnexion', `Session fermée (${currentUser.username})`);
    }
    currentUser = null;
    closeAllOverlays();
    $('#app').classList.add('hidden');
    $('#login').classList.remove('hidden');
  }

  /* ==================== NAVIGATION ==================== */
  function navigate(page) {
    if (!PAGE_TITLES[page]) page = 'dashboard';
    currentPage = page;
    $$('.page').forEach((s) => s.classList.toggle('hidden', s.id !== page));
    $$('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.page === page));
    $$('.mnav-item').forEach((b) => b.classList.toggle('active', b.dataset.page === page));
    $('#pageTitle').textContent = PAGE_TITLES[page];
    closeSidebar();
    renderAll();
    window.scrollTo({ top: 0, behavior: 'auto' });
    if (window.history && window.history.replaceState) {
      try { window.history.replaceState(null, '', '#' + page); } catch (_) {}
    }
  }

  function openSidebar() {
    $('#sidebar').classList.add('open');
    $('#sidebarBackdrop').classList.remove('hidden');
  }

  function closeSidebar() {
    $('#sidebar').classList.remove('open');
    $('#sidebarBackdrop').classList.add('hidden');
  }

  function closeAllOverlays() {
    $('#memberDrawerOverlay').classList.add('hidden');
    $('#loanModalOverlay').classList.add('hidden');
    $('#receiptOverlay').classList.add('hidden');
    $('#confirmOverlay').classList.add('hidden');
  }

  /* ==================== RENDU GLOBAL ==================== */
  function renderBrand() {
    const s = state.settings || {};
    const name = s.org_name || 'Caisse OPTA';
    $('#sidebarOrgName').textContent = name;
    $('#sidebarOrgSub').textContent = s.org_subtitle || 'Gestion coopérative';
    $('#footerText').textContent = `© ${name} · Gestion coopérative locale`;
    document.title = `${name} — Gestion de l’épargne et du crédit`;
  }

  function renderNavCounts() {
    $('#navMembersCount').textContent = state.members.length;
    const pending = state.loans.filter((l) => l.status === 'En attente').length;
    const badge = $('#navPendingCount');
    badge.textContent = pending;
    badge.classList.toggle('hidden', pending === 0);
  }

  function populateMemberSelects() {
    const opts = state.members.length
      ? state.members
          .map((m) => `<option value="${esc(m.id)}">${esc(m.code)} — ${esc(m.first_name)} ${esc(m.last_name)}${m.status !== 'Actif' ? ' (' + esc(m.status) + ')' : ''}</option>`)
          .join('')
      : '<option value="">Aucun membre enregistré</option>';

    const savSel = $('#savingMember');
    const loanSel = $('#loanMember');
    const prevSav = savSel.value;
    const prevLoan = loanSel.value;
    savSel.innerHTML = opts;
    loanSel.innerHTML = opts;
    if (prevSav && state.members.some((m) => m.id === prevSav)) savSel.value = prevSav;
    if (prevLoan && state.members.some((m) => m.id === prevLoan)) loanSel.value = prevLoan;
    updateSavingBalancePreview();
  }

  function renderAll() {
    renderBrand();
    renderNavCounts();
    populateMemberSelects();
    renderDashboard();
    renderMembers();
    renderSavings();
    renderLoans();
    renderAudit();
    renderSettings();
  }

  /* ==================== TABLEAU DE BORD ==================== */
  function renderDashboard() {
    const totals = getGlobalSavingsTotals();
    const activeMembers = state.members.filter((m) => m.status === 'Actif').length;

    let approvedActive = 0;
    let pending = 0;
    let overdueCount = 0;
    let repaidCount = 0;
    let refusedCount = 0;
    let outstandingHTG = 0;
    let outstandingUSD = 0;
    const alerts = [];

    for (const loan of state.loans) {
      const sum = computeLoanSummary(loan);
      if (loan.status === 'En attente') {
        pending++;
        alerts.push({
          title: `Demande en attente · ${memberName(loan.member_id)}`,
          sub: `${loan.reference} · ${fmtMoney(loan.principal, loan.currency)} (${loan.term_months} mois)`,
          right: 'À décider',
          badge: 'badge-warn',
          loanId: loan.id
        });
      } else if (loan.status === 'Refusé') {
        refusedCount++;
      } else if (sum.displayStatus === 'Remboursé') {
        repaidCount++;
      } else {
        approvedActive++;
        if (loan.currency === 'USD') outstandingUSD += sum.remainingBase;
        else outstandingHTG += sum.remainingBase;
        if (sum.isOverdue) {
          overdueCount++;
          alerts.push({
            title: `Échéance en retard · ${memberName(loan.member_id)}`,
            sub: `${loan.reference} · retard sur ${fmtDate(sum.earliestOverdue.due_date)}`,
            right: fmtMoney(sum.totalRemainingWithPenalty, loan.currency),
            badge: 'badge-danger',
            loanId: loan.id
          });
        }
      }
    }

    $('#statMembers').textContent = state.members.length;
    $('#statMembersMeta').textContent = `${activeMembers} actif(s)`;
    $('#statLoans').textContent = approvedActive;
    $('#statLoansMeta').textContent = overdueCount ? `${overdueCount} en retard` : 'Aucun retard';
    $('#statPending').textContent = pending;
    $('#statPendingMeta').textContent = pending ? 'En attente du comité' : 'Tout est traité';
    $('#statHTG').textContent = fmtNum(totals.netHTG);
    $('#statHTGMeta').textContent = `Encours crédit : ${fmtMoney(outstandingHTG, 'HTG')}`;
    $('#statUSD').textContent = fmtNum(totals.netUSD);
    $('#statUSDMeta').textContent = `Encours crédit : ${fmtMoney(outstandingUSD, 'USD')}`;

    renderSavingsChart(chartCurrency);

    // Breakdown bar list
    const totalLoans = Math.max(1, state.loans.length);
    const items = [
      { label: 'Actifs à jour', count: Math.max(0, approvedActive - overdueCount), color: '#1b6a44' },
      { label: 'En retard', count: overdueCount, color: '#a52b2a' },
      { label: 'En attente', count: pending, color: '#c39a32' },
      { label: 'Remboursés', count: repaidCount, color: '#1d4e73' },
      { label: 'Refusés', count: refusedCount, color: '#9aa49e' }
    ];
    $('#loansBreakdown').innerHTML = items.map((it) => `
      <div class="breakdown-row">
        <div class="breakdown-top">
          <span>${esc(it.label)}</span>
          <strong>${it.count}</strong>
        </div>
        <div class="progress-track">
          <div class="progress-fill" style="width:${(it.count / totalLoans) * 100}%;background:${it.color}"></div>
        </div>
      </div>
    `).join('');

    // Alerts
    const alertsEl = $('#dashboardAlerts');
    if (!alerts.length) {
      alertsEl.innerHTML = '<div class="empty-state">Aucune alerte ni demande en attente.</div>';
    } else {
      alertsEl.innerHTML = alerts.slice(0, 5).map((a) => `
        <div class="activity-item" style="cursor:pointer" data-open-loan="${esc(a.loanId)}">
          <div class="activity-main">
            <strong>${esc(a.title)}</strong>
            <small>${esc(a.sub)}</small>
          </div>
          <div class="activity-right">
            <span class="badge ${a.badge}">${esc(a.right)}</span>
          </div>
        </div>
      `).join('');
    }

    // Recent operations
    const recentEl = $('#recentOperations');
    const sorted = [...state.savings].sort((a, b) => (b.date || '').localeCompare(a.date || '')).slice(0, 5);
    if (!sorted.length) {
      recentEl.innerHTML = '<div class="empty-state">Aucune opération d’épargne enregistrée.</div>';
    } else {
      recentEl.innerHTML = sorted.map((op) => {
        const isDep = op.operation === 'Dépôt';
        return `
          <div class="activity-item" style="cursor:pointer" data-open-receipt="${esc(op.id)}">
            <div class="activity-main">
              <strong>${esc(memberName(op.member_id))}</strong>
              <small>${esc(op.operation)} · ${esc(op.reference || '—')}</small>
            </div>
            <div class="activity-right">
              <strong class="${isDep ? 'text-ok' : 'text-danger'}">${isDep ? '+' : '−'}${fmtMoney(op.amount, op.currency)}</strong>
              <small>${fmtDate(op.date)}</small>
            </div>
          </div>
        `;
      }).join('');
    }
  }

  function renderSavingsChart(currency) {
    const box = $('#savingsChart');
    const months = [];
    const now = new Date();
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      const label = d.toLocaleDateString('fr-FR', { month: 'short' }).replace('.', '');
      months.push({ key, label, dep: 0, wit: 0 });
    }

    for (const op of state.savings) {
      if (op.currency !== currency) continue;
      const key = (op.date || '').slice(0, 7);
      const bucket = months.find((m) => m.key === key);
      if (!bucket) continue;
      if (op.operation === 'Dépôt') bucket.dep += Number(op.amount) || 0;
      else bucket.wit += Number(op.amount) || 0;
    }

    const maxVal = Math.max(100, ...months.flatMap((m) => [m.dep, m.wit]));
    const W = 560;
    const H = 205;
    const padL = 56;
    const padR = 12;
    const padT = 16;
    const padB = 28;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const groupW = plotW / months.length;
    const barW = Math.min(24, groupW * 0.28);

    const gridLines = [0, 0.25, 0.5, 0.75, 1].map((t) => {
      const y = padT + plotH * (1 - t);
      const val = Math.round(maxVal * t);
      const label = val >= 1000 ? `${(val / 1000).toFixed(val % 1000 === 0 ? 0 : 1)}k` : String(val);
      return `
        <line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="#e7e2d7" stroke-width="1"/>
        <text x="${padL - 8}" y="${y + 4}" text-anchor="end" fill="#7f8a84" font-size="10.5">${label}</text>
      `;
    }).join('');

    const bars = months.map((m, idx) => {
      const cx = padL + idx * groupW + groupW / 2;
      const hDep = (m.dep / maxVal) * plotH;
      const hWit = (m.wit / maxVal) * plotH;
      const yDep = padT + plotH - hDep;
      const yWit = padT + plotH - hWit;
      return `
        <g>
          <rect x="${cx - barW - 2}" y="${yDep}" width="${barW}" height="${Math.max(2, hDep)}" rx="4" fill="#143d2d">
            <title>${esc(m.label)} — Dépôts : ${fmtMoney(m.dep, currency)}</title>
          </rect>
          <rect x="${cx + 2}" y="${yWit}" width="${barW}" height="${m.wit > 0 ? Math.max(2, hWit) : 0}" rx="4" fill="#d49c3d">
            <title>${esc(m.label)} — Retraits : ${fmtMoney(m.wit, currency)}</title>
          </rect>
          <text x="${cx}" y="${H - 8}" text-anchor="middle" fill="#5a6660" font-size="11.5" font-weight="600">${esc(m.label)}</text>
        </g>
      `;
    }).join('');

    box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Flux d’épargne en ${esc(currency)}">${gridLines}${bars}</svg>`;
  }

  /* ==================== MEMBRES ==================== */
  function renderMembers() {
    const q = ($('#memberSearch').value || '').trim().toLowerCase();
    const stFilter = $('#memberStatusFilter').value;

    const list = state.members.filter((m) => {
      if (stFilter !== 'all' && m.status !== stFilter) return false;
      if (!q) return true;
      const hay = `${m.code} ${m.first_name} ${m.last_name} ${m.phone} ${m.id_number} ${m.organization} ${m.account_number}`.toLowerCase();
      return hay.includes(q);
    });

    const tbody = $('#membersRows');
    if (!list.length) {
      tbody.innerHTML = '<tr><td colspan="8"><div class="empty-state">Aucun membre trouvé.</div></td></tr>';
      return;
    }

    tbody.innerHTML = list.map((m) => {
      const bal = getMemberBalances(m.id);
      const badgeClass = m.status === 'Actif' ? 'badge-ok' : m.status === 'Suspendu' ? 'badge-warn' : 'badge-muted';
      return `
        <tr>
          <td class="nowrap"><span class="code-mono">${esc(m.code)}</span></td>
          <td>
            <span class="cell-primary">${esc(m.first_name)} ${esc(m.last_name)}</span>
            ${m.organization ? `<span class="cell-sub">${esc(m.organization)}</span>` : ''}
          </td>
          <td class="nowrap">${esc(m.phone || '—')}</td>
          <td class="num text-primary">${fmtNum(bal.HTG)}</td>
          <td class="num text-usd">${fmtNum(bal.USD)}</td>
          <td class="nowrap">${fmtDate(m.joined_on)}</td>
          <td><span class="badge ${badgeClass}">${esc(m.status)}</span></td>
          <td class="right">
            <div class="cell-actions">
              <button type="button" class="btn btn-soft btn-xs" data-open-member="${esc(m.id)}">Fiche</button>
              <button type="button" class="btn btn-outline btn-xs" data-edit-member="${esc(m.id)}">Modifier</button>
            </div>
          </td>
        </tr>
      `;
    }).join('');
  }

  function openMemberForm(member) {
    const form = $('#memberForm');
    form.reset();
    $('#memberEditId').value = member ? member.id : '';
    $('#memberFormTitle').textContent = member ? `Modifier ${member.first_name} ${member.last_name}` : 'Nouveau membre';
    $('#saveMemberBtn').textContent = member ? 'Mettre à jour' : 'Enregistrer le membre';

    if (member) {
      $('#mFirst').value = member.first_name || '';
      $('#mLast').value = member.last_name || '';
      $('#mPhone').value = member.phone || '';
      $('#mIdNum').value = member.id_number || '';
      $('#mBirth').value = member.birth_date || '';
      $('#mAssoc').value = member.associate || '';
      $('#mOrg').value = member.organization || '';
      $('#mAcc').value = member.account_number || '';
      $('#mAddr').value = member.address || '';
      $('#mJoined').value = member.joined_on || DB.todayISO();
      $('#mStatus').value = member.status || 'Actif';
    } else {
      $('#mJoined').value = DB.todayISO();
      $('#mStatus').value = 'Actif';
    }

    form.classList.remove('hidden');
    $('#mFirst').focus();
  }

  async function handleMemberSubmit(e) {
    e.preventDefault();
    const fd = new FormData(e.target);
    const editId = (fd.get('id') || '').trim();
    const first_name = (fd.get('first_name') || '').trim();
    const last_name = (fd.get('last_name') || '').trim();
    if (!first_name || !last_name) return;

    if (editId) {
      const existing = memberById(editId);
      if (!existing) return;
      Object.assign(existing, {
        first_name,
        last_name,
        phone: (fd.get('phone') || '').trim(),
        id_number: (fd.get('id_number') || '').trim(),
        birth_date: fd.get('birth_date') || '',
        associate: (fd.get('associate') || '').trim(),
        organization: (fd.get('organization') || '').trim(),
        account_number: (fd.get('account_number') || '').trim() || existing.account_number,
        address: (fd.get('address') || '').trim(),
        joined_on: fd.get('joined_on') || existing.joined_on,
        status: fd.get('status') || 'Actif'
      });
      await logAudit('member', 'Modification membre', `${existing.code} — ${first_name} ${last_name} (${existing.status})`);
      toast('Fiche membre mise à jour.');
    } else {
      const code = nextCode('member', 'OPTA', 4);
      const member = {
        id: DB.uid('MEM'),
        code,
        first_name,
        last_name,
        phone: (fd.get('phone') || '').trim(),
        id_number: (fd.get('id_number') || '').trim(),
        birth_date: fd.get('birth_date') || '',
        associate: (fd.get('associate') || '').trim(),
        organization: (fd.get('organization') || '').trim(),
        account_number: (fd.get('account_number') || '').trim() || `01-${code}`,
        address: (fd.get('address') || '').trim(),
        joined_on: fd.get('joined_on') || DB.todayISO(),
        status: fd.get('status') || 'Actif'
      };
      state.members.unshift(member);
      await logAudit('member', 'Nouveau membre', `${code} — ${first_name} ${last_name}`);
      toast(`Membre ${code} enregistré.`);
    }

    e.target.classList.add('hidden');
    e.target.reset();
    renderAll();
  }

  function openMemberDrawer(memberId) {
    const m = memberById(memberId);
    if (!m) return;
    activeMemberId = memberId;
    const bal = getMemberBalances(m.id);
    const ops = state.savings.filter((o) => o.member_id === m.id).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    const loans = state.loans.filter((l) => l.member_id === m.id);
    const badgeClass = m.status === 'Actif' ? 'badge-ok' : m.status === 'Suspendu' ? 'badge-warn' : 'badge-muted';

    $('#drawerMemberName').textContent = `${m.first_name} ${m.last_name}`;
    $('#memberLedger').innerHTML = `
      <div class="print-letterhead">
        <h2>${esc(state.settings.org_name)}</h2>
        <p>${esc(state.settings.org_subtitle)} · ${esc(state.settings.org_address)} · ${esc(state.settings.org_phone)}</p>
        <p><strong>Fiche membre :</strong> ${esc(m.code)} — ${esc(m.first_name)} ${esc(m.last_name)}</p>
      </div>

      <div class="ledger-actions no-print">
        <button type="button" class="btn btn-primary btn-sm" data-quick-member-op="${esc(m.id)}" data-op="Dépôt">+ Dépôt</button>
        <button type="button" class="btn btn-outline btn-sm" data-quick-member-op="${esc(m.id)}" data-op="Retrait">− Retrait</button>
        <button type="button" class="btn btn-soft btn-sm" data-quick-member-loan="${esc(m.id)}">+ Demande crédit</button>
        <button type="button" class="btn btn-outline btn-sm" data-edit-member-drawer="${esc(m.id)}">Modifier fiche</button>
      </div>

      <div class="ledger-grid">
        <div class="ledger-balance">
          <small>Solde épargne HTG</small>
          <strong class="money text-primary">${fmtMoney(bal.HTG, 'HTG')}</strong>
        </div>
        <div class="ledger-balance">
          <small>Solde épargne USD</small>
          <strong class="money text-usd">${fmtMoney(bal.USD, 'USD')}</strong>
        </div>
      </div>

      <dl class="info-kv">
        <div><dt>Code membre</dt><dd class="code-mono">${esc(m.code)}</dd></div>
        <div><dt>Statut</dt><dd><span class="badge ${badgeClass}">${esc(m.status)}</span></dd></div>
        <div><dt>N° de compte</dt><dd>${esc(m.account_number || '—')}</dd></div>
        <div><dt>Date d’adhésion</dt><dd>${fmtDate(m.joined_on)}</dd></div>
        <div><dt>Téléphone</dt><dd>${esc(m.phone || '—')}</dd></div>
        <div><dt>CIN / NIF</dt><dd>${esc(m.id_number || '—')}</dd></div>
        <div><dt>Date de naissance</dt><dd>${fmtDate(m.birth_date)}</dd></div>
        <div><dt>Personne associée</dt><dd>${esc(m.associate || '—')}</dd></div>
        <div><dt>Organisation / Église</dt><dd>${esc(m.organization || '—')}</dd></div>
        <div><dt>Adresse</dt><dd>${esc(m.address || '—')}</dd></div>
      </dl>

      <div class="section-label">Historique d’épargne (${ops.length})</div>
      <div class="table-card">
        <div class="table-wrap">
          <table>
            <thead><tr><th>Date</th><th>Opération</th><th class="num">Montant</th><th>Réf.</th></tr></thead>
            <tbody>
              ${ops.length ? ops.map((o) => `
                <tr>
                  <td>${fmtDate(o.date)}</td>
                  <td><span class="badge ${o.operation === 'Dépôt' ? 'badge-ok' : 'badge-danger'}">${esc(o.operation)}</span></td>
                  <td class="num">${fmtMoney(o.amount, o.currency)}</td>
                  <td><span class="code-mono">${esc(o.reference || '—')}</span></td>
                </tr>
              `).join('') : '<tr><td colspan="4"><div class="empty-state">Aucune opération enregistrée.</div></td></tr>'}
            </tbody>
          </table>
        </div>
      </div>

      <div class="section-label">Crédits du membre (${loans.length})</div>
      <div class="table-card">
        <div class="table-wrap">
          <table>
            <thead><tr><th>Réf.</th><th class="num">Capital</th><th class="num">Reste dû</th><th>Statut</th></tr></thead>
            <tbody>
              ${loans.length ? loans.map((l) => {
                const s = computeLoanSummary(l);
                const bc = statusBadgeClass(s.displayStatus);
                return `
                  <tr style="cursor:pointer" data-open-loan="${esc(l.id)}">
                    <td><span class="code-mono">${esc(l.reference)}</span></td>
                    <td class="num">${fmtMoney(l.principal, l.currency)}</td>
                    <td class="num">${s.displayStatus === 'Refusé' ? '—' : fmtMoney(s.totalRemainingWithPenalty, l.currency)}</td>
                    <td><span class="badge ${bc}">${esc(s.displayStatus)}</span></td>
                  </tr>
                `;
              }).join('') : '<tr><td colspan="4"><div class="empty-state">Aucun crédit enregistré.</div></td></tr>'}
            </tbody>
          </table>
        </div>
      </div>
    `;
    $('#memberDrawerOverlay').classList.remove('hidden');
  }

  /* ==================== ÉPARGNE ==================== */
  function updateSavingBalancePreview() {
    const el = $('#savingBalancePreview');
    const mid = $('#savingMember').value;
    if (!mid || !memberById(mid)) {
      el.classList.add('hidden');
      return;
    }
    const b = getMemberBalances(mid);
    el.innerHTML = `Soldes disponibles : <span class="cur-badge cur-htg">${fmtMoney(b.HTG, 'HTG')}</span> <span class="cur-badge cur-usd">${fmtMoney(b.USD, 'USD')}</span>`;
    el.classList.remove('hidden');
  }

  function renderSavings() {
    const totals = getGlobalSavingsTotals();
    $('#savTotalInHTG').textContent = fmtNum(totals.inHTG);
    $('#savTotalOutHTG').textContent = fmtNum(totals.outHTG);
    $('#savNetHTG').textContent = fmtNum(totals.netHTG);
    $('#savTotalInUSD').textContent = fmtNum(totals.inUSD);
    $('#savTotalOutUSD').textContent = fmtNum(totals.outUSD);
    $('#savNetUSD').textContent = fmtNum(totals.netUSD);

    const q = ($('#savingSearch').value || '').trim().toLowerCase();
    const curF = $('#savingCurFilter').value;
    const opF = $('#savingOpFilter').value;

    const list = [...state.savings]
      .sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.id.localeCompare(a.id))
      .filter((op) => {
        if (curF !== 'all' && op.currency !== curF) return false;
        if (opF !== 'all' && op.operation !== opF) return false;
        if (!q) return true;
        const hay = `${memberName(op.member_id)} ${op.reference} ${op.note}`.toLowerCase();
        return hay.includes(q);
      });

    const tbody = $('#savingsRows');
    if (!list.length) {
      tbody.innerHTML = '<tr><td colspan="8"><div class="empty-state">Aucune opération d’épargne ne correspond aux filtres.</div></td></tr>';
      return;
    }

    tbody.innerHTML = list.map((op) => {
      const isDep = op.operation === 'Dépôt';
      return `
        <tr>
          <td>${fmtDate(op.date)}</td>
          <td><span class="cell-primary">${esc(memberName(op.member_id))}</span></td>
          <td><span class="badge ${isDep ? 'badge-ok' : 'badge-danger'}">${esc(op.operation)}</span></td>
          <td class="num ${isDep ? 'text-ok' : 'text-danger'}">${isDep ? '+' : '−'}${fmtNum(op.amount)}</td>
          <td><span class="cur-badge ${op.currency === 'USD' ? 'cur-usd' : 'cur-htg'}">${esc(op.currency)}</span></td>
          <td><span class="code-mono">${esc(op.reference || '—')}</span></td>
          <td>${esc(op.note || '—')}</td>
          <td class="right">
            <button type="button" class="btn btn-outline btn-sm" data-open-receipt="${esc(op.id)}">Reçu</button>
          </td>
        </tr>
      `;
    }).join('');
  }

  async function handleSavingSubmit(e) {
    e.preventDefault();
    const errEl = $('#savingError');
    errEl.classList.add('hidden');

    const fd = new FormData(e.target);
    const member_id = fd.get('member_id');
    const operation = fd.get('operation');
    const currency = fd.get('currency');
    const amount = round2(fd.get('amount'));
    const date = fd.get('date') || DB.todayISO();
    const reference = (fd.get('reference') || '').trim() || nextCode('saving', 'EP', 4);
    const note = (fd.get('note') || '').trim();

    if (!member_id || !memberById(member_id)) {
      errEl.textContent = 'Veuillez sélectionner un membre valide.';
      errEl.classList.remove('hidden');
      return;
    }
    if (amount <= 0) {
      errEl.textContent = 'Le montant doit être supérieur à zéro.';
      errEl.classList.remove('hidden');
      return;
    }

    if (operation === 'Retrait') {
      const bal = getMemberBalances(member_id)[currency];
      if (amount > bal + 0.001) {
        errEl.textContent = `Solde insuffisant en ${currency}. Disponible : ${fmtMoney(bal, currency)}.`;
        errEl.classList.remove('hidden');
        return;
      }
    }

    const op = { id: DB.uid('SAV'), member_id, date, operation, amount, currency, reference, note };
    state.savings.push(op);
    await logAudit(
      'saving',
      `${operation} épargne`,
      `${reference} — ${memberName(member_id)} (${operation === 'Dépôt' ? '+' : '−'}${fmtMoney(amount, currency)})`
    );

    e.target.reset();
    $('#savingDate').value = DB.todayISO();
    e.target.classList.add('hidden');
    renderAll();
    toast(`${operation} enregistré : ${fmtMoney(amount, currency)}`);
    openReceiptModal(op);
  }

  function openReceiptModal(op) {
    const s = state.settings || {};
    const isDep = op.operation === 'Dépôt';
    const bal = getMemberBalances(op.member_id);

    $('#receiptBody').innerHTML = `
      <div class="receipt-sheet">
        <div class="receipt-head">
          <h4>${esc(s.org_name || 'Caisse OPTA')}</h4>
          <p>${esc(s.org_subtitle || 'Gestion coopérative')}</p>
          <p>${esc(s.org_address || '')} ${s.org_phone ? '· ' + esc(s.org_phone) : ''}</p>
        </div>
        <div class="receipt-amount">
          <small>Reçu de ${esc(op.operation)}</small>
          <strong class="money">${isDep ? '+' : '−'}${fmtMoney(op.amount, op.currency)}</strong>
        </div>
        <div class="receipt-rows">
          <div><span>Référence</span><strong class="code-mono">${esc(op.reference)}</strong></div>
          <div><span>Date</span><strong>${fmtDate(op.date)}</strong></div>
          <div><span>Membre</span><strong>${esc(memberName(op.member_id))}</strong></div>
          <div><span>Devise</span><strong>${esc(op.currency)}</strong></div>
          <div><span>Observation</span><strong>${esc(op.note || '—')}</strong></div>
          <div><span>Nouveau solde ${esc(op.currency)}</span><strong>${fmtMoney(bal[op.currency], op.currency)}</strong></div>
          <div><span>Agent</span><strong>${esc(currentUser ? currentUser.username : 'admin')}</strong></div>
        </div>
        <div class="receipt-foot">
          Document généré localement par ${esc(s.org_name || 'Caisse OPTA')}.<br>
          Signature du caissier : _____________________
        </div>
      </div>
    `;
    $('#receiptOverlay').classList.remove('hidden');
  }

  function openPaymentReceiptModal(loan, pay) {
    const s = state.settings || {};
    const sum = computeLoanSummary(loan);
    $('#receiptBody').innerHTML = `
      <div class="receipt-sheet">
        <div class="receipt-head">
          <h4>${esc(s.org_name || 'Caisse OPTA')}</h4>
          <p>${esc(s.org_subtitle || 'Gestion coopérative')}</p>
          <p>${esc(s.org_address || '')} ${s.org_phone ? '· ' + esc(s.org_phone) : ''}</p>
        </div>
        <div class="receipt-amount">
          <small>Reçu de remboursement crédit</small>
          <strong class="money">${fmtMoney(pay.amount, pay.currency)}</strong>
        </div>
        <div class="receipt-rows">
          <div><span>Réf. reçu</span><strong class="code-mono">${esc(pay.reference)}</strong></div>
          <div><span>Dossier crédit</span><strong class="code-mono">${esc(loan.reference)}</strong></div>
          <div><span>Date</span><strong>${fmtDate(pay.date)}</strong></div>
          <div><span>Membre</span><strong>${esc(memberName(loan.member_id))}</strong></div>
          <div><span>Imputation pénalité</span><strong>${fmtMoney(pay.penalty_paid, pay.currency)}</strong></div>
          <div><span>Imputation intérêt</span><strong>${fmtMoney(pay.interest_paid, pay.currency)}</strong></div>
          <div><span>Imputation capital</span><strong>${fmtMoney(pay.principal_paid, pay.currency)}</strong></div>
          <div><span>Reste dû après paiement</span><strong>${fmtMoney(sum.totalRemainingWithPenalty, loan.currency)}</strong></div>
        </div>
        <div class="receipt-foot">
          Document généré localement par ${esc(s.org_name || 'Caisse OPTA')}.<br>
          Signature du caissier : _____________________
        </div>
      </div>
    `;
    $('#receiptOverlay').classList.remove('hidden');
  }

  /* ==================== CRÉDITS ==================== */
  function statusBadgeClass(st) {
    if (st === 'Approuvé' || st === 'Remboursé' || st === 'Payée') return 'badge-ok';
    if (st === 'En attente' || st === 'Partielle') return 'badge-warn';
    if (st === 'En retard' || st === 'Refusé') return 'badge-danger';
    return 'badge-muted';
  }

  function updateLoanPreview() {
    const principal = Number($('#loanPrincipal').value) || 0;
    const rate = Number($('#loanRate').value) || 0;
    const term = Math.max(1, parseInt($('#loanTerm').value, 10) || 1);
    const cur = $('#loanCurrency').value || 'HTG';
    const interest = round2(principal * (rate / 100));
    const total = round2(principal + interest);
    const inst = round2(total / term);
    $('#prevInterest').textContent = fmtMoney(interest, cur);
    $('#prevTotal').textContent = fmtMoney(total, cur);
    $('#prevInstallment').textContent = fmtMoney(inst, cur);

    const pType = $('#loanPenaltyType').value;
    $('#loanPenaltyLabel').textContent = pType === 'percent'
      ? 'Pourcentage pénalité (%)'
      : `Montant pénalité (${cur})`;
  }

  function syncLoanDueDate() {
    const start = $('#loanStart').value;
    const term = Math.max(1, parseInt($('#loanTerm').value, 10) || 1);
    if (start) $('#loanDue').value = DB.addMonthsISO(start, term);
  }

  function renderLoans() {
    const q = ($('#loanSearch').value || '').trim().toLowerCase();
    const stF = $('#loanStatusFilter').value;
    const curF = $('#loanCurFilter').value;

    const list = [...state.loans].reverse().filter((l) => {
      const sum = computeLoanSummary(l);
      if (stF !== 'all' && sum.displayStatus !== stF) return false;
      if (curF !== 'all' && l.currency !== curF) return false;
      if (!q) return true;
      const hay = `${l.reference} ${memberName(l.member_id)} ${l.purpose}`.toLowerCase();
      return hay.includes(q);
    });

    const tbody = $('#loansRows');
    if (!list.length) {
      tbody.innerHTML = '<tr><td colspan="8"><div class="empty-state">Aucun crédit trouvé.</div></td></tr>';
      return;
    }

    tbody.innerHTML = list.map((l) => {
      const sum = computeLoanSummary(l);
      const bc = statusBadgeClass(sum.displayStatus);
      return `
        <tr>
          <td class="nowrap"><span class="code-mono">${esc(l.reference)}</span></td>
          <td>
            <span class="cell-primary">${esc(memberName(l.member_id))}</span>
            ${l.purpose ? `<span class="cell-sub">${esc(l.purpose)}</span>` : ''}
          </td>
          <td class="num">${fmtMoney(sum.principal, l.currency)}</td>
          <td class="num">
            <span>${fmtMoney(sum.interest, l.currency)}</span>
            <span class="cell-sub">${esc(l.rate)}% · ${l.term_months} m.</span>
          </td>
          <td class="num"><strong>${fmtMoney(sum.total, l.currency)}</strong></td>
          <td class="num ${sum.isOverdue ? 'text-danger' : ''}">${l.status === 'Refusé' ? '—' : fmtMoney(sum.totalRemainingWithPenalty, l.currency)}</td>
          <td class="nowrap"><span class="badge ${bc}">${esc(sum.displayStatus)}</span></td>
          <td class="right">
            <div class="cell-actions">
              ${l.status === 'En attente' ? `
                <button type="button" class="btn btn-ok-outline btn-xs" data-decide-loan="${esc(l.id)}" data-decision="Approuvé">Valider</button>
                <button type="button" class="btn btn-danger-outline btn-xs" data-decide-loan="${esc(l.id)}" data-decision="Refusé">Refuser</button>
              ` : ''}
              <button type="button" class="btn btn-soft btn-xs" data-open-loan="${esc(l.id)}">Dossier</button>
            </div>
          </td>
        </tr>
      `;
    }).join('');
  }

  async function handleLoanSubmit(e) {
    e.preventDefault();
    const fd = new FormData(e.target);
    const member_id = fd.get('member_id');
    if (!member_id || !memberById(member_id)) {
      toast('Veuillez sélectionner un membre.', 'error');
      return;
    }

    const principal = round2(fd.get('principal'));
    const rate = round2(fd.get('rate'));
    const term_months = Math.max(1, parseInt(fd.get('term_months'), 10) || 1);
    const start_date = fd.get('start_date') || DB.todayISO();
    const due_date = fd.get('due_date') || DB.addMonthsISO(start_date, term_months);

    const loan = {
      id: DB.uid('CR'),
      reference: nextCode('loan', 'CR', 4),
      member_id,
      principal,
      currency: fd.get('currency') || 'HTG',
      rate,
      term_months,
      start_date,
      due_date,
      purpose: (fd.get('purpose') || '').trim(),
      penalty_type: fd.get('penalty_type') || 'fixed',
      grace_days: Math.max(0, parseInt(fd.get('grace_days'), 10) || 0),
      penalty_amount: Math.max(0, round2(fd.get('penalty_amount') || 0)),
      penalty_cap: fd.get('penalty_cap') ? round2(fd.get('penalty_cap')) : null,
      status: 'En attente',
      decision_note: '',
      decided_by: '',
      decided_at: '',
      created_at: DB.todayISO()
    };

    state.loans.push(loan);
    await logAudit(
      'loan',
      'Demande de crédit',
      `${loan.reference} — ${memberName(member_id)} (${fmtMoney(principal, loan.currency)}, ${rate}%, ${term_months} mois)`
    );

    e.target.reset();
    e.target.classList.add('hidden');
    renderAll();
    toast(`Demande ${loan.reference} soumise au comité.`);
  }

  async function decideLoan(loanId, decision) {
    const loan = state.loans.find((l) => l.id === loanId);
    if (!loan) return;
    const isApprove = decision === 'Approuvé';
    const note = await askConfirm({
      title: isApprove ? `Approuver ${loan.reference} ?` : `Refuser ${loan.reference} ?`,
      message: `${memberName(loan.member_id)} — Capital demandé : ${fmtMoney(loan.principal, loan.currency)} (${loan.term_months} mois à ${loan.rate}%).`,
      okText: isApprove ? 'Approuver le crédit' : 'Refuser le crédit',
      danger: !isApprove,
      input: true,
      inputLabel: isApprove ? 'Note du comité (facultatif)' : 'Motif du refus',
      inputPlaceholder: isApprove ? 'Ex. Approuvé en séance du comité' : 'Ex. Garantie insuffisante'
    });
    if (note === null) return;

    loan.status = decision;
    loan.decision_note = note || '';
    loan.decided_by = currentUser ? currentUser.username : 'admin';
    loan.decided_at = DB.todayISO();

    await logAudit(
      'loan',
      isApprove ? 'Approbation crédit' : 'Refus crédit',
      `${loan.reference} — ${memberName(loan.member_id)}${note ? ' · ' + note : ''}`
    );

    renderAll();
    if (!$('#loanModalOverlay').classList.contains('hidden') && activeLoanId === loanId) {
      openLoanModal(loanId);
    }
    toast(`Crédit ${loan.reference} marqué « ${decision} ».`);
  }

  function openLoanModal(loanId) {
    const loan = state.loans.find((l) => l.id === loanId);
    if (!loan) return;
    activeLoanId = loanId;
    const sum = computeLoanSummary(loan);
    const bc = statusBadgeClass(sum.displayStatus);
    const canRepay = loan.status === 'Approuvé' && sum.totalRemainingWithPenalty > 0.009;

    $('#loanModalTitle').textContent = `${loan.reference} — ${memberName(loan.member_id)}`;
    $('#loanModalBody').innerHTML = `
      <div class="print-letterhead">
        <h2>${esc(state.settings.org_name)}</h2>
        <p>${esc(state.settings.org_subtitle)} · ${esc(state.settings.org_address)} · ${esc(state.settings.org_phone)}</p>
        <p><strong>Dossier crédit &amp; Échéancier :</strong> ${esc(loan.reference)} — ${esc(memberName(loan.member_id))}</p>
      </div>

      <div class="ledger-grid" style="grid-template-columns:repeat(4,minmax(0,1fr))">
        <div class="ledger-balance"><small>Capital initial</small><strong class="money" style="font-size:16px">${fmtMoney(sum.principal, loan.currency)}</strong></div>
        <div class="ledger-balance"><small>Intérêt fixe (${esc(loan.rate)}%)</small><strong class="money" style="font-size:16px">${fmtMoney(sum.interest, loan.currency)}</strong></div>
        <div class="ledger-balance"><small>Déjà payé</small><strong class="money text-ok" style="font-size:16px">${fmtMoney(sum.paidTotal, loan.currency)}</strong></div>
        <div class="ledger-balance"><small>Reste dû</small><strong class="money ${sum.isOverdue ? 'text-danger' : 'text-primary'}" style="font-size:16px">${loan.status === 'Refusé' ? '—' : fmtMoney(sum.totalRemainingWithPenalty, loan.currency)}</strong></div>
      </div>

      <dl class="info-kv">
        <div><dt>Statut</dt><dd><span class="badge ${bc}">${esc(sum.displayStatus)}</span></dd></div>
        <div><dt>Durée / Dates</dt><dd>${loan.term_months} mois · ${fmtDate(loan.start_date)} → ${fmtDate(loan.due_date)}</dd></div>
        <div><dt>Objet</dt><dd>${esc(loan.purpose || '—')}</dd></div>
        <div><dt>Règle de pénalité</dt><dd>${esc(PENALTY_LABELS[loan.penalty_type] || loan.penalty_type)} (${loan.grace_days} j. grâce, ${esc(loan.penalty_amount)}${loan.penalty_type === 'percent' ? '%' : ' ' + loan.currency}${loan.penalty_cap ? ', plaf. ' + fmtMoney(loan.penalty_cap, loan.currency) : ''})</dd></div>
        <div><dt>Décision comité</dt><dd>${loan.decided_by ? `${esc(loan.decided_by)} le ${fmtDate(loan.decided_at)}` : 'En attente'}</dd></div>
        <div><dt>Note comité</dt><dd>${esc(loan.decision_note || '—')}</dd></div>
      </dl>

      ${loan.status === 'En attente' ? `
        <div class="ledger-actions no-print">
          <button type="button" class="btn btn-primary btn-sm" data-decide-loan="${esc(loan.id)}" data-decision="Approuvé">Approuver le crédit</button>
          <button type="button" class="btn btn-danger-outline btn-sm" data-decide-loan="${esc(loan.id)}" data-decision="Refusé">Refuser</button>
        </div>
      ` : ''}

      ${canRepay ? `
        <div class="repay-box no-print">
          <h4>Enregistrer un remboursement</h4>
          <form id="repayForm" class="repay-form">
            <div class="field">
              <label for="repayAmount">Montant (${esc(loan.currency)})</label>
              <input id="repayAmount" type="number" min="0.01" step="0.01" max="${sum.totalRemainingWithPenalty}" value="${Math.min(sum.totalRemainingWithPenalty, round2(sum.schedule.find((r) => r.left > 0.009)?.left + sum.penaltyDue || sum.totalRemainingWithPenalty))}" required>
            </div>
            <div class="field">
              <label for="repayDate">Date</label>
              <input id="repayDate" type="date" value="${DB.todayISO()}" required>
            </div>
            <div class="field">
              <label for="repayNote">Note / Réf.</label>
              <input id="repayNote" type="text" placeholder="Paiement échéance">
            </div>
            <button type="submit" class="btn btn-primary">Encaisser</button>
          </form>
          ${sum.penaltyDue > 0 ? `<div class="penalty-note">Pénalité de retard applicable : ${fmtMoney(sum.penaltyDue, loan.currency)} (${sum.daysLate} jour(s) au-delà du délai de grâce). Imputée en priorité.</div>` : ''}
        </div>
      ` : ''}

      <div class="section-label">Échéancier de remboursement</div>
      <div class="table-card">
        <div class="table-wrap">
          <table>
            <thead><tr><th>#</th><th>Échéance</th><th class="num">Capital</th><th class="num">Intérêt</th><th class="num">Total</th><th class="num">Payé</th><th>Statut</th></tr></thead>
            <tbody>
              ${sum.schedule.map((r) => `
                <tr>
                  <td>${r.number}</td>
                  <td>${fmtDate(r.due_date)}</td>
                  <td class="num">${fmtNum(r.principal)}</td>
                  <td class="num">${fmtNum(r.interest)}</td>
                  <td class="num"><strong>${fmtNum(r.total)}</strong></td>
                  <td class="num text-ok">${fmtNum(r.paid)}</td>
                  <td><span class="badge ${statusBadgeClass(r.status)}">${esc(r.status)}</span></td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>

      <div class="section-label">Paiements enregistrés (${sum.payments.length})</div>
      <div class="table-card">
        <div class="table-wrap">
          <table>
            <thead><tr><th>Date</th><th>Réf.</th><th class="num">Pénalité</th><th class="num">Intérêt</th><th class="num">Capital</th><th class="num">Total</th><th class="right no-print">Reçu</th></tr></thead>
            <tbody>
              ${sum.payments.length ? sum.payments.map((p) => `
                <tr>
                  <td>${fmtDate(p.date)}</td>
                  <td><span class="code-mono">${esc(p.reference)}</span></td>
                  <td class="num">${fmtNum(p.penalty_paid)}</td>
                  <td class="num">${fmtNum(p.interest_paid)}</td>
                  <td class="num">${fmtNum(p.principal_paid)}</td>
                  <td class="num"><strong>${fmtMoney(p.amount, p.currency)}</strong></td>
                  <td class="right no-print"><button type="button" class="btn btn-outline btn-sm" data-pay-receipt="${esc(p.id)}">Reçu</button></td>
                </tr>
              `).join('') : '<tr><td colspan="7"><div class="empty-state">Aucun paiement enregistré pour ce crédit.</div></td></tr>'}
            </tbody>
          </table>
        </div>
      </div>
    `;

    const repayForm = $('#repayForm');
    if (repayForm) {
      repayForm.onsubmit = async (ev) => {
        ev.preventDefault();
        const amt = round2($('#repayAmount').value);
        const dt = $('#repayDate').value || DB.todayISO();
        const note = $('#repayNote').value.trim();
        await recordRepayment(loan.id, amt, dt, note);
      };
    }

    $('#loanModalOverlay').classList.remove('hidden');
  }

  async function recordRepayment(loanId, amount, date, note) {
    const loan = state.loans.find((l) => l.id === loanId);
    if (!loan || amount <= 0) return;
    const sum = computeLoanSummary(loan);
    const maxAllowed = sum.totalRemainingWithPenalty;
    const applied = round2(Math.min(amount, maxAllowed));

    // Imputation order: penalty -> interest -> principal
    let left = applied;
    const penalty_paid = round2(Math.min(left, sum.penaltyDue));
    left = round2(left - penalty_paid);
    const interest_paid = round2(Math.min(left, sum.remainingInterest));
    left = round2(left - interest_paid);
    const principal_paid = round2(Math.min(left, sum.remainingPrincipal));

    const pay = {
      id: DB.uid('PAY'),
      loan_id: loan.id,
      date,
      amount: applied,
      currency: loan.currency,
      penalty_paid,
      interest_paid,
      principal_paid,
      reference: nextCode('receipt', 'RC', 4),
      note
    };
    state.repayments.push(pay);

    const after = computeLoanSummary(loan);
    if (after.remainingBase <= 0.009 && after.penaltyDue <= 0.009) {
      loan.status = 'Remboursé';
    }

    await logAudit(
      'loan',
      'Remboursement crédit',
      `${pay.reference} — ${loan.reference} (${memberName(loan.member_id)}) : ${fmtMoney(applied, loan.currency)}${loan.status === 'Remboursé' ? ' · SOLDÉ' : ''}`
    );

    renderAll();
    openLoanModal(loanId);
    toast(loan.status === 'Remboursé' ? `Crédit ${loan.reference} entièrement soldé !` : `Remboursement de ${fmtMoney(applied, loan.currency)} enregistré.`);
    openPaymentReceiptModal(loan, pay);
  }

  /* ==================== JOURNAL D'AUDIT ==================== */
  function renderAudit() {
    const q = ($('#auditSearch').value || '').trim().toLowerCase();
    const cat = $('#auditCategoryFilter').value;

    const list = [...state.audit]
      .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime())
      .filter((a) => {
        if (cat !== 'all' && a.category !== cat) return false;
        if (!q) return true;
        return `${a.user} ${a.action} ${a.details}`.toLowerCase().includes(q);
      });

    const tbody = $('#auditRows');
    if (!list.length) {
      tbody.innerHTML = '<tr><td colspan="4"><div class="empty-state">Aucune entrée dans le journal.</div></td></tr>';
      return;
    }

    tbody.innerHTML = list.slice(0, 250).map((a) => `
      <tr>
        <td style="white-space:nowrap">${fmtDateTime(a.at)}</td>
        <td><strong>${esc(a.user)}</strong></td>
        <td><span class="badge badge-brand">${esc(a.action)}</span></td>
        <td>${esc(a.details)}</td>
      </tr>
    `).join('');
  }

  /* ==================== PARAMÈTRES & SAUVEGARDES ==================== */
  function renderSettings() {
    const s = state.settings || {};
    $('#orgNameInput').value = s.org_name || 'Caisse OPTA';
    $('#orgSubInput').value = s.org_subtitle || '';
    $('#orgPhoneInput').value = s.org_phone || '';
    $('#orgAddrInput').value = s.org_address || '';
    $('#storageStats').textContent = `Moteur : ${storageEngine} · ${state.members.length} membre(s), ${state.savings.length} opération(s) d’épargne, ${state.loans.length} crédit(s), ${(state.repayments || []).length} remboursement(s), ${state.audit.length} entrée(s) d’audit · Dernière mise à jour : ${fmtDateTime(state.updated_at)}.`;
  }

  async function doBackup() {
    const name = `caisse-opta-sauvegarde-${DB.todayISO()}.json`;
    downloadFile(name, JSON.stringify(state, null, 2), 'application/json');
    await logAudit('system', 'Sauvegarde JSON', `Fichier exporté : ${name}`);
    renderAudit();
    toast('Sauvegarde JSON téléchargée.');
  }

  async function handleRestore(file) {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (!DB.validateBackup(parsed)) {
        toast('Fichier de sauvegarde JSON invalide.', 'error');
        return;
      }
      const ok = await askConfirm({
        title: 'Restaurer cette sauvegarde ?',
        message: `Contenu détecté : ${parsed.members.length} membre(s), ${parsed.savings.length} opération(s) d’épargne, ${parsed.loans.length} crédit(s). Les données actuelles seront remplacées.`,
        okText: 'Restaurer maintenant',
        danger: true
      });
      if (!ok) return;

      parsed.repayments = parsed.repayments || [];
      parsed.settings = parsed.settings || state.settings;
      parsed.users = parsed.users && parsed.users.length ? parsed.users : state.users;
      state = parsed;
      await logAudit('system', 'Restauration JSON', `Sauvegarde restaurée depuis ${file.name}`);
      renderAll();
      toast('Sauvegarde restaurée avec succès.');
    } catch (_) {
      toast('Impossible de lire ce fichier JSON.', 'error');
    } finally {
      $('#restoreInput').value = '';
    }
  }

  async function handlePasswordChange(e) {
    e.preventDefault();
    const errEl = $('#pwdError');
    errEl.classList.add('hidden');
    const oldPwd = $('#oldPwd').value;
    const newPwd = $('#newPwd').value;
    const confirmPwd = $('#confirmPwd').value;

    const currentHash = await DB.hashPassword(oldPwd, currentUser.salt);
    if (currentHash !== currentUser.password_hash) {
      errEl.textContent = 'Le mot de passe actuel est incorrect.';
      errEl.classList.remove('hidden');
      return;
    }
    if (newPwd.length < 8) {
      errEl.textContent = 'Le nouveau mot de passe doit contenir au moins 8 caractères.';
      errEl.classList.remove('hidden');
      return;
    }
    if (newPwd !== confirmPwd) {
      errEl.textContent = 'Les nouveaux mots de passe ne correspondent pas.';
      errEl.classList.remove('hidden');
      return;
    }

    const salt = DB.makeSalt();
    const hash = await DB.hashPassword(newPwd, salt);
    currentUser.salt = salt;
    currentUser.password_hash = hash;
    currentUser.must_change_password = false;

    const target = state.users.find((u) => u.username === currentUser.username);
    if (target) Object.assign(target, { salt, password_hash: hash, must_change_password: false });

    await logAudit('auth', 'Mot de passe modifié', `Mot de passe mis à jour pour ${currentUser.username}`);
    e.target.reset();
    checkDefaultPwdBanner();
    toast('Mot de passe mis à jour.');
  }

  /* ==================== ÉVÉNEMENTS ==================== */
  function bindEvents() {
    $('#loginForm').addEventListener('submit', handleLogin);
    $('#togglePassword').addEventListener('click', () => {
      const inp = $('#password');
      inp.type = inp.type === 'password' ? 'text' : 'password';
    });
    $('#fillDemoCreds').addEventListener('click', () => {
      $('#username').value = 'admin';
      $('#password').value = DB.DEFAULT_PASSWORD;
    });

    $('#logout').addEventListener('click', handleLogout);
    $('#backup').addEventListener('click', doBackup);
    $('#settingsBackupBtn').addEventListener('click', doBackup);
    $('#restoreInput').addEventListener('change', (e) => handleRestore(e.target.files[0]));

    $('#openSidebar').addEventListener('click', openSidebar);
    $('#closeSidebar').addEventListener('click', closeSidebar);
    $('#sidebarBackdrop').addEventListener('click', closeSidebar);

    $('#quickSavingBtn').addEventListener('click', () => {
      navigate('savings');
      $('#savingDate').value = DB.todayISO();
      $('#savingForm').classList.remove('hidden');
      updateSavingBalancePreview();
    });

    $('#bannerGoSettings').addEventListener('click', () => navigate('settings'));
    $('#bannerDismiss').addEventListener('click', () => {
      pwdBannerDismissed = true;
      checkDefaultPwdBanner();
    });

    // Install PWA button
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      $('#installPwaBtn').classList.remove('hidden');
    });
    window.addEventListener('appinstalled', () => {
      deferredInstallPrompt = null;
      $('#installPwaBtn').classList.add('hidden');
      toast('Caisse OPTA est installée sur cet appareil.');
    });
    $('#installPwaBtn').addEventListener('click', async () => {
      if (!deferredInstallPrompt) return;
      deferredInstallPrompt.prompt();
      const choice = await deferredInstallPrompt.userChoice;
      if (choice && choice.outcome === 'accepted') {
        toast('Installation en cours…');
      }
      deferredInstallPrompt = null;
      $('#installPwaBtn').classList.add('hidden');
    });

    // Navigation clicks
    $$('[data-page]').forEach((btn) => btn.addEventListener('click', () => navigate(btn.dataset.page)));
    $$('[data-goto]').forEach((btn) => btn.addEventListener('click', () => navigate(btn.dataset.goto)));
    $$('[data-quick]').forEach((btn) => btn.addEventListener('click', () => {
      const q = btn.dataset.quick;
      if (q === 'new-member') { navigate('members'); openMemberForm(null); }
      if (q === 'new-saving') { navigate('savings'); $('#savingDate').value = DB.todayISO(); $('#savingForm').classList.remove('hidden'); updateSavingBalancePreview(); }
      if (q === 'new-loan') { navigate('loans'); $('#loanStart').value = DB.todayISO(); syncLoanDueDate(); updateLoanPreview(); $('#loanForm').classList.remove('hidden'); }
    }));

    // Chart currency switch
    $$('[data-chart-cur]').forEach((btn) => btn.addEventListener('click', () => {
      chartCurrency = btn.dataset.chartCur;
      $$('[data-chart-cur]').forEach((b) => b.classList.toggle('active', b === btn));
      renderSavingsChart(chartCurrency);
    }));

    // Member form & filters
    $('#toggleMemberForm').addEventListener('click', () => openMemberForm(null));
    $('#closeMemberForm').addEventListener('click', () => $('#memberForm').classList.add('hidden'));
    $('#cancelMemberForm').addEventListener('click', () => $('#memberForm').classList.add('hidden'));
    $('#memberForm').addEventListener('submit', handleMemberSubmit);
    $('#memberSearch').addEventListener('input', renderMembers);
    $('#memberStatusFilter').addEventListener('change', renderMembers);
    $('#exportMembersCsv').addEventListener('click', () => {
      exportCSV(
        `caisse-opta-membres-${DB.todayISO()}.csv`,
        ['Code', 'Prénom', 'Nom', 'Téléphone', 'CIN/NIF', 'Organisation', 'Compte', 'Adhésion', 'Statut', 'Solde HTG', 'Solde USD'],
        state.members.map((m) => {
          const b = getMemberBalances(m.id);
          return [m.code, m.first_name, m.last_name, m.phone, m.id_number, m.organization, m.account_number, m.joined_on, m.status, b.HTG.toFixed(2), b.USD.toFixed(2)];
        })
      );
    });

    // Savings form & filters
    $('#toggleSavingForm').addEventListener('click', () => {
      const f = $('#savingForm');
      f.classList.toggle('hidden');
      $('#savingError').classList.add('hidden');
      if (!$('#savingDate').value) $('#savingDate').value = DB.todayISO();
      updateSavingBalancePreview();
    });
    $('#closeSavingForm').addEventListener('click', () => $('#savingForm').classList.add('hidden'));
    $('#cancelSavingForm').addEventListener('click', () => $('#savingForm').classList.add('hidden'));
    $('#savingMember').addEventListener('change', updateSavingBalancePreview);
    $('#savingForm').addEventListener('submit', handleSavingSubmit);
    $('#savingSearch').addEventListener('input', renderSavings);
    $('#savingCurFilter').addEventListener('change', renderSavings);
    $('#savingOpFilter').addEventListener('change', renderSavings);
    $('#exportSavingsCsv').addEventListener('click', () => {
      exportCSV(
        `caisse-opta-epargne-${DB.todayISO()}.csv`,
        ['Date', 'Membre', 'Opération', 'Montant', 'Devise', 'Référence', 'Observation'],
        state.savings.map((o) => [o.date, memberName(o.member_id), o.operation, Number(o.amount).toFixed(2), o.currency, o.reference, o.note])
      );
    });

    // Loan form & filters
    $('#toggleLoanForm').addEventListener('click', () => {
      const f = $('#loanForm');
      f.classList.toggle('hidden');
      if (!$('#loanStart').value) $('#loanStart').value = DB.todayISO();
      syncLoanDueDate();
      updateLoanPreview();
    });
    $('#closeLoanForm').addEventListener('click', () => $('#loanForm').classList.add('hidden'));
    $('#cancelLoanForm').addEventListener('click', () => $('#loanForm').classList.add('hidden'));
    ['#loanPrincipal', '#loanRate', '#loanTerm', '#loanCurrency', '#loanPenaltyType'].forEach((s) => {
      $(s).addEventListener('input', () => { if (s === '#loanTerm') syncLoanDueDate(); updateLoanPreview(); });
      $(s).addEventListener('change', () => { if (s === '#loanTerm') syncLoanDueDate(); updateLoanPreview(); });
    });
    $('#loanStart').addEventListener('change', syncLoanDueDate);
    $('#loanForm').addEventListener('submit', handleLoanSubmit);
    $('#loanSearch').addEventListener('input', renderLoans);
    $('#loanStatusFilter').addEventListener('change', renderLoans);
    $('#loanCurFilter').addEventListener('change', renderLoans);
    $('#exportLoansCsv').addEventListener('click', () => {
      exportCSV(
        `caisse-opta-credits-${DB.todayISO()}.csv`,
        ['Référence', 'Membre', 'Capital', 'Devise', 'Taux %', 'Intérêt fixe', 'Total dû', 'Payé', 'Reste dû', 'Durée (mois)', 'Début', 'Échéance', 'Statut'],
        state.loans.map((l) => {
          const s = computeLoanSummary(l);
          return [l.reference, memberName(l.member_id), s.principal.toFixed(2), l.currency, l.rate, s.interest.toFixed(2), s.total.toFixed(2), s.paidTotal.toFixed(2), s.totalRemainingWithPenalty.toFixed(2), l.term_months, l.start_date, l.due_date, s.displayStatus];
        })
      );
    });

    // Audit filters
    $('#auditSearch').addEventListener('input', renderAudit);
    $('#auditCategoryFilter').addEventListener('change', renderAudit);
    $('#exportAuditCsv').addEventListener('click', () => {
      exportCSV(
        `caisse-opta-audit-${DB.todayISO()}.csv`,
        ['Date', 'Utilisateur', 'Catégorie', 'Action', 'Détails'],
        state.audit.map((a) => [a.at, a.user, a.category, a.action, a.details])
      );
    });

    // Settings
    $('#orgForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      state.settings = {
        org_name: $('#orgNameInput').value.trim() || 'Caisse OPTA',
        org_subtitle: $('#orgSubInput').value.trim(),
        org_phone: $('#orgPhoneInput').value.trim(),
        org_address: $('#orgAddrInput').value.trim()
      };
      await logAudit('system', 'Identité modifiée', `Paramètres mis à jour : ${state.settings.org_name}`);
      renderBrand();
      toast('Identité de la coopérative enregistrée.');
    });
    $('#passwordForm').addEventListener('submit', handlePasswordChange);

    $('#seedDemoBtn').addEventListener('click', async () => {
      const ok = await askConfirm({
        title: 'Charger les données de démonstration ?',
        message: 'Les données actuelles seront remplacées par le jeu d’exemple (5 membres, opérations HTG/USD, 3 crédits). Vos comptes utilisateurs seront conservés.',
        okText: 'Charger la démo'
      });
      if (!ok) return;
      state = await DB.createDemoState(state.users);
      await persist();
      renderAll();
      toast('Données de démonstration chargées.');
    });

    $('#wipeDataBtn').addEventListener('click', async () => {
      const ok = await askConfirm({
        title: 'Réinitialiser la base à zéro ?',
        message: 'Tous les membres, opérations d’épargne, crédits et remboursements seront supprimés. Faites d’abord une sauvegarde JSON si nécessaire.',
        okText: 'Tout supprimer',
        danger: true
      });
      if (!ok) return;
      state = await DB.createEmptyState(state.users);
      await persist();
      renderAll();
      toast('Base réinitialisée. Prête pour un démarrage à zéro.');
    });

    // Drawers & Modals close
    $('#closeMemberDrawer').addEventListener('click', () => $('#memberDrawerOverlay').classList.add('hidden'));
    $('#memberDrawerOverlay').addEventListener('click', (e) => { if (e.target === $('#memberDrawerOverlay')) e.currentTarget.classList.add('hidden'); });
    $('#printMemberBtn').addEventListener('click', () => window.print());

    $('#closeLoanModal').addEventListener('click', () => $('#loanModalOverlay').classList.add('hidden'));
    $('#loanModalOverlay').addEventListener('click', (e) => { if (e.target === $('#loanModalOverlay')) e.currentTarget.classList.add('hidden'); });
    $('#printLoanBtn').addEventListener('click', () => window.print());

    $('#closeReceiptModal').addEventListener('click', () => $('#receiptOverlay').classList.add('hidden'));
    $('#receiptCloseBtn').addEventListener('click', () => $('#receiptOverlay').classList.add('hidden'));
    $('#receiptOverlay').addEventListener('click', (e) => { if (e.target === $('#receiptOverlay')) e.currentTarget.classList.add('hidden'); });
    $('#printReceiptBtn').addEventListener('click', () => window.print());

    // Delegated dynamic actions
    document.body.addEventListener('click', (e) => {
      const el = e.target.closest('[data-open-member],[data-edit-member],[data-edit-member-drawer],[data-quick-member-op],[data-quick-member-loan],[data-open-receipt],[data-open-loan],[data-decide-loan],[data-pay-receipt]');
      if (!el) return;

      if (el.dataset.openMember) openMemberDrawer(el.dataset.openMember);
      else if (el.dataset.editMember) {
        const m = memberById(el.dataset.editMember);
        if (m) { openMemberForm(m); window.scrollTo({ top: 0, behavior: 'smooth' }); }
      } else if (el.dataset.editMemberDrawer) {
        const m = memberById(el.dataset.editMemberDrawer);
        if (m) { $('#memberDrawerOverlay').classList.add('hidden'); navigate('members'); openMemberForm(m); }
      } else if (el.dataset.quickMemberOp) {
        $('#memberDrawerOverlay').classList.add('hidden');
        navigate('savings');
        $('#savingForm').classList.remove('hidden');
        $('#savingMember').value = el.dataset.quickMemberOp;
        $('#savingOp').value = el.dataset.op || 'Dépôt';
        $('#savingDate').value = DB.todayISO();
        updateSavingBalancePreview();
      } else if (el.dataset.quickMemberLoan) {
        $('#memberDrawerOverlay').classList.add('hidden');
        navigate('loans');
        $('#loanForm').classList.remove('hidden');
        $('#loanMember').value = el.dataset.quickMemberLoan;
        $('#loanStart').value = DB.todayISO();
        syncLoanDueDate();
        updateLoanPreview();
      } else if (el.dataset.openReceipt) {
        const op = state.savings.find((o) => o.id === el.dataset.openReceipt);
        if (op) openReceiptModal(op);
      } else if (el.dataset.openLoan) {
        $('#memberDrawerOverlay').classList.add('hidden');
        openLoanModal(el.dataset.openLoan);
      } else if (el.dataset.decideLoan) {
        decideLoan(el.dataset.decideLoan, el.dataset.decision);
      } else if (el.dataset.payReceipt) {
        const pay = (state.repayments || []).find((p) => p.id === el.dataset.payReceipt);
        if (pay) {
          const loan = state.loans.find((l) => l.id === pay.loan_id);
          if (loan) openPaymentReceiptModal(loan, pay);
        }
      }
    });

    // Online / Offline indicator
    window.addEventListener('online', updateModePill);
    window.addEventListener('offline', updateModePill);

    // Escape closes top overlay
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (!$('#confirmOverlay').classList.contains('hidden')) $('#confirmCancelBtn').click();
      else if (!$('#receiptOverlay').classList.contains('hidden')) $('#receiptOverlay').classList.add('hidden');
      else if (!$('#loanModalOverlay').classList.contains('hidden')) $('#loanModalOverlay').classList.add('hidden');
      else if (!$('#memberDrawerOverlay').classList.contains('hidden')) $('#memberDrawerOverlay').classList.add('hidden');
      else closeSidebar();
    });
  }

  /* ==================== DÉMARRAGE ==================== */
  async function init() {
    const loaded = await DB.loadState();
    state = loaded.state;
    storageEngine = loaded.engine;
    bindEvents();
    renderBrand();
    updateModePill();

    // Register Service Worker if supported and served over http(s)
    if ('serviceWorker' in navigator && /^https?:/.test(location.protocol)) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  init();
})();
