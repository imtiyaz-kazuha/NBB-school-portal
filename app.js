(() => {
  'use strict';

  const cfg = window.NBB_CONFIG || {};
  const isConfigured =
    cfg.SUPABASE_URL &&
    cfg.SUPABASE_ANON_KEY &&
    cfg.SUPABASE_ANON_KEY !== 'YOUR_SUPABASE_ANON_KEY';

  const sb = isConfigured
    ? window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY)
    : null;

  // Application State
  const state = {
    session: null,
    me: null,
    teachers: [],
    logs: [],
    plannedAbsences: [],
    school: {
      school_name: 'NBB School',
      latitude: 13.853897804820654,
      longitude: 100.82308815358549,
      radius_meters: 1000
    },
    gps: {
      lat: null,
      lng: null,
      distance: null,
      error: null,
      checking: false
    },
    calendar: {
      year: new Date().getFullYear(),
      month: new Date().getMonth(),
      selectedDate: toISODate(new Date())
    },
    activeTab: 'home',
    realtimeChannel: null
  };

  // DOM Helpers
  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function toISODate(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function formatTime(iso) {
    if (!iso) return '';
    return new Date(iso).toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  }

  function formatDatePretty(isoDate) {
    const [y, m, d] = isoDate.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString([], {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric'
    });
  }

  function statusLabel(status) {
    switch (status) {
      case 'working': return 'Working';
      case 'left': return 'Ended Day';
      case 'absent': return 'Absent';
      default: return 'Not Started';
    }
  }

  // Haversine distance in meters
  function calcDistanceMeters(lat1, lon1, lat2, lon2) {
    const R = 6371000;
    const toRad = (deg) => (deg * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
  }

  function showAlert(el, msg, type = 'error') {
    el.textContent = msg;
    el.className = `alert alert-${type}`;
    el.classList.remove('hidden');
  }

  function hideAlert(el) {
    el.classList.add('hidden');
  }

  // Screen & Tab Switching
  function showScreen(name) {
    $('loading-screen').classList.toggle('hidden', name !== 'loading');
    $('login-screen').classList.toggle('hidden', name !== 'login');
    $('main-screen').classList.toggle('hidden', name !== 'main');
  }

  function switchTab(tab) {
    state.activeTab = tab;
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.add('hidden'));
    $(`tab-${tab}`).classList.remove('hidden');
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tab);
    });
  }

  // GPS Check
  function refreshGPS() {
    if (!navigator.geolocation) {
      state.gps = { lat: null, lng: null, distance: null, error: 'GPS not supported on this browser.', checking: false };
      renderGPS();
      return Promise.resolve();
    }

    state.gps.checking = true;
    state.gps.error = null;
    renderGPS();

    return new Promise((resolve) => {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const lat = pos.coords.latitude;
          const lng = pos.coords.longitude;
          let distance = null;
          if (state.school.latitude != null && state.school.longitude != null) {
            distance = calcDistanceMeters(lat, lng, state.school.latitude, state.school.longitude);
          }
          state.gps = { lat, lng, distance, error: null, checking: false };
          renderGPS();
          resolve();
        },
        (err) => {
          const msg =
            err.code === 1
              ? 'Location permission denied. Please allow GPS access.'
              : 'Unable to get your current location.';
          state.gps = { lat: null, lng: null, distance: null, error: msg, checking: false };
          renderGPS();
          resolve();
        },
        { enableHighAccuracy: true, timeout: 12000, maximumAge: 10000 }
      );
    });
  }

  function isWithinSchoolRadius() {
    if (state.school.latitude == null || state.school.longitude == null) return false;
    if (state.gps.distance == null) return false;
    return state.gps.distance <= (state.school.radius_meters || 1000);
  }

  // Data Loading
  async function loadAllData() {
    const [teachersRes, logsRes, absencesRes, settingsRes] = await Promise.all([
      sb.from('teachers').select('*').order('teacher_name', { ascending: true }),
      sb.from('attendance_logs').select('*').order('recorded_at', { ascending: false }).limit(50),
      sb.from('planned_absences').select('*').order('absence_date', { ascending: true }),
      sb.from('school_settings').select('*').eq('id', 1).maybeSingle()
    ]);

    if (teachersRes.data) {
      state.teachers = teachersRes.data;
      state.me = teachersRes.data.find((t) => t.user_id === state.session.user.id) || null;
    }
    if (logsRes.data) state.logs = logsRes.data;
    if (absencesRes.data) state.plannedAbsences = absencesRes.data;
    if (settingsRes.data) {
      state.school = {
        ...state.school,
        ...settingsRes.data,
        latitude: settingsRes.data.latitude ?? state.school.latitude,
        longitude: settingsRes.data.longitude ?? state.school.longitude,
        radius_meters: settingsRes.data.radius_meters || state.school.radius_meters
      };
    }

    // Recompute GPS distance if we already have coordinates
    if (state.gps.lat != null && state.school.latitude != null && state.school.longitude != null) {
      state.gps.distance = calcDistanceMeters(
        state.gps.lat,
        state.gps.lng,
        state.school.latitude,
        state.school.longitude
      );
    }

    renderAll();
  }

  function subscribeRealtime() {
    if (state.realtimeChannel) {
      sb.removeChannel(state.realtimeChannel);
    }
    state.realtimeChannel = sb
      .channel('nbb-portal-realtime')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'teachers' }, loadAllData)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'attendance_logs' }, loadAllData)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'planned_absences' }, loadAllData)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'school_settings' }, loadAllData)
      .subscribe();
  }

  // Rendering
  function renderAll() {
    renderHeaderAndNav();
    renderHome();
    renderGPS();
    renderCalendar();
    renderManager();
    renderAdmin();
  }

  function renderHeaderAndNav() {
    $('header-school-name').textContent = state.school.school_name || 'NBB School';
    const role = state.me?.role || 'teacher';
    const name = state.me?.teacher_name || state.session?.user?.email || 'Staff';
    $('header-user-meta').textContent = `${name} • ${role.toUpperCase()}`;

    const isManagerOrAdmin = role === 'manager' || role === 'admin';
    const isAdmin = role === 'admin';
    $('nav-manager').classList.toggle('hidden', !isManagerOrAdmin);
    $('nav-admin').classList.toggle('hidden', !isAdmin);

    if (!isManagerOrAdmin && state.activeTab === 'manager') switchTab('home');
    if (!isAdmin && state.activeTab === 'admin') switchTab('home');
  }

  function renderHome() {
    const me = state.me;
    if (!me) {
      $('my-greeting').textContent = 'Account not linked';
      $('my-status-detail').textContent = 'Ask your admin to add your profile to the teachers table.';
      return;
    }

    $('my-greeting').textContent = `Hi, ${me.teacher_name}`;
    const badge = $('my-status-badge');
    badge.textContent = statusLabel(me.status);
    badge.className = `badge badge-${me.status}`;

    const updated = me.updated_at ? `Updated ${formatTime(me.updated_at)}` : '';
    const notePart = me.note ? ` • Note: ${me.note}` : '';
    $('my-status-detail').textContent = `${updated}${notePart}` || 'Ready for today.';

    // My upcoming absences
    const today = toISODate(new Date());
    const mine = state.plannedAbsences.filter(
      (a) => a.user_id === state.session.user.id && a.absence_date >= today
    );
    const listEl = $('my-upcoming-absences');
    if (mine.length === 0) {
      listEl.innerHTML = '<div class="muted">No upcoming planned absences.</div>';
    } else {
      listEl.innerHTML = mine
        .map(
          (a) => `
          <div class="list-item">
            <div class="list-item-main">
              <div class="list-item-title">${escapeHtml(formatDatePretty(a.absence_date))}</div>
              <div class="list-item-sub">${escapeHtml(a.reason || 'No reason provided')}</div>
            </div>
            <button class="btn btn-ghost btn-sm" data-remove-absence="${escapeHtml(a.id)}" type="button">Remove</button>
          </div>`
        )
        .join('');
    }
  }

  function renderGPS() {
    const radius = state.school.radius_meters || 1000;
    $('gps-radius-label').textContent = radius;
    const textEl = $('gps-status-text');
    const startBtn = $('btn-start-work');
    const endBtn = $('btn-end-work');

    if (state.school.latitude == null || state.school.longitude == null) {
      textEl.textContent = 'School GPS coordinates not set yet (Admin must set them).';
      textEl.className = 'gps-text gps-far';
      startBtn.disabled = true;
      endBtn.disabled = true;
      return;
    }

    if (state.gps.checking) {
      textEl.textContent = 'Checking your GPS location...';
      textEl.className = 'gps-text';
      startBtn.disabled = true;
      endBtn.disabled = true;
      return;
    }

    if (state.gps.error) {
      textEl.textContent = state.gps.error;
      textEl.className = 'gps-text gps-far';
      startBtn.disabled = true;
      endBtn.disabled = true;
      return;
    }

    if (state.gps.distance == null) {
      textEl.textContent = 'Tap Refresh GPS to verify your location.';
      textEl.className = 'gps-text';
      startBtn.disabled = true;
      endBtn.disabled = true;
      return;
    }

    const ok = isWithinSchoolRadius();
    textEl.textContent = ok
      ? `At school (${state.gps.distance}m away — within ${radius}m)`
      : `Too far (${state.gps.distance}m away — must be within ${radius}m)`;
    textEl.className = `gps-text ${ok ? 'gps-ok' : 'gps-far'}`;
    startBtn.disabled = !ok || !state.me;
    endBtn.disabled = !ok || !state.me;
  }

  function renderCalendar() {
    const { year, month, selectedDate } = state.calendar;
    const monthDate = new Date(year, month, 1);
    $('cal-month-label').textContent = monthDate.toLocaleDateString([], {
      month: 'long',
      year: 'numeric'
    });

    const firstWeekday = monthDate.getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const todayISO = toISODate(new Date());
    const myId = state.session?.user?.id;

    let html = '';
    for (let i = 0; i < firstWeekday; i++) {
      html += '<div class="cal-cell empty"></div>';
    }

    for (let day = 1; day <= daysInMonth; day++) {
      const iso = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const dayAbsences = state.plannedAbsences.filter((a) => a.absence_date === iso);
      const hasMine = dayAbsences.some((a) => a.user_id === myId);
      const hasTeam = dayAbsences.some((a) => a.user_id !== myId);

      const classes = ['cal-cell'];
      if (iso === todayISO) classes.push('today');
      if (iso === selectedDate) classes.push('selected');

      html += `
        <button class="${classes.join(' ')}" data-cal-date="${iso}" type="button">
          <span>${day}</span>
          <span class="cal-dots">
            ${hasMine ? '<i class="dot dot-mine"></i>' : ''}
            ${hasTeam ? '<i class="dot dot-team"></i>' : ''}
          </span>
        </button>`;
    }
    $('cal-grid').innerHTML = html;

    // Selected date details
    $('cal-selected-date-label').textContent = formatDatePretty(selectedDate);
    const myAbsenceOnDay = state.plannedAbsences.find(
      (a) => a.absence_date === selectedDate && a.user_id === myId
    );
    const toggleBtn = $('cal-toggle-absence-btn');
    const reasonInput = $('cal-reason-input');

    if (myAbsenceOnDay) {
      toggleBtn.textContent = 'Cancel My Absence on This Day';
      toggleBtn.className = 'btn btn-danger-outline btn-full';
      reasonInput.value = myAbsenceOnDay.reason || '';
      reasonInput.disabled = true;
    } else {
      toggleBtn.textContent = 'Mark This Day Absent';
      toggleBtn.className = 'btn btn-primary btn-full';
      reasonInput.disabled = false;
    }

    const allOnDay = state.plannedAbsences.filter((a) => a.absence_date === selectedDate);
    const dayList = $('cal-day-list');
    if (allOnDay.length === 0) {
      dayList.innerHTML = '<div class="muted">No staff absences scheduled for this date.</div>';
    } else {
      dayList.innerHTML = allOnDay
        .map(
          (a) => `
          <div class="list-item">
            <div class="list-item-main">
              <div class="list-item-title">${escapeHtml(a.teacher_name)}</div>
              <div class="list-item-sub">${escapeHtml(a.reason || 'Planned absence')}</div>
            </div>
            <span class="badge badge-absent">Absent</span>
          </div>`
        )
        .join('');
    }
  }

  function renderManager() {
    const role = state.me?.role;
    if (role !== 'manager' && role !== 'admin') return;

    const counts = { working: 0, left: 0, absent: 0, off: 0 };
    state.teachers.forEach((t) => {
      if (counts[t.status] !== undefined) counts[t.status]++;
    });
    $('stat-working').textContent = counts.working;
    $('stat-left').textContent = counts.left;
    $('stat-absent').textContent = counts.absent;
    $('stat-off').textContent = counts.off;

    const filter = $('manager-filter-status').value;
    const filtered =
      filter === 'all'
        ? state.teachers
        : state.teachers.filter((t) => t.status === filter);

    $('manager-staff-list').innerHTML =
      filtered.length === 0
        ? '<div class="muted">No staff in this category.</div>'
        : filtered
            .map(
              (t) => `
              <div class="list-item">
                <div class="list-item-main">
                  <div class="list-item-title">${escapeHtml(t.teacher_name)} <span class="muted">(${escapeHtml(t.role)})</span></div>
                  <div class="list-item-sub">${escapeHtml(formatTime(t.updated_at))}${t.note ? ' • ' + escapeHtml(t.note) : ''}</div>
                </div>
                <span class="badge badge-${escapeHtml(t.status)}">${escapeHtml(statusLabel(t.status))}</span>
              </div>`
            )
            .join('');

    const today = toISODate(new Date());
    const upcoming = state.plannedAbsences.filter((a) => a.absence_date >= today);
    $('manager-planned-list').innerHTML =
      upcoming.length === 0
        ? '<div class="muted">No upcoming planned absences.</div>'
        : upcoming
            .map(
              (a) => `
              <div class="list-item">
                <div class="list-item-main">
                  <div class="list-item-title">${escapeHtml(a.teacher_name)} — ${escapeHtml(formatDatePretty(a.absence_date))}</div>
                  <div class="list-item-sub">${escapeHtml(a.reason || 'No reason provided')}</div>
                </div>
                <span class="badge badge-absent">Planned</span>
              </div>`
            )
            .join('');

    $('manager-logs-list').innerHTML =
      state.logs.length === 0
        ? '<div class="muted">No attendance logs yet.</div>'
        : state.logs
            .map((l) => {
              const dist = l.distance_meters != null ? ` • ${l.distance_meters}m from school` : '';
              const note = l.note ? ` • "${escapeHtml(l.note)}"` : '';
              return `
                <div class="list-item">
                  <div class="list-item-main">
                    <div class="list-item-title">${escapeHtml(l.teacher_name)}</div>
                    <div class="list-item-sub">${escapeHtml(formatTime(l.recorded_at))}${dist}${note}</div>
                  </div>
                  <span class="badge badge-${escapeHtml(l.action)}">${escapeHtml(statusLabel(l.action))}</span>
                </div>`;
            })
            .join('');
  }

  function renderAdmin() {
    if (state.me?.role !== 'admin') return;

    $('admin-school-name').value = state.school.school_name || 'NBB School';
    $('admin-lat').value = state.school.latitude ?? '';
    $('admin-lng').value = state.school.longitude ?? '';
    $('admin-radius').value = state.school.radius_meters || 1000;

    $('admin-staff-list').innerHTML = state.teachers
      .map(
        (t) => `
        <div class="admin-staff-card" data-user-id="${escapeHtml(t.user_id)}">
          <div class="label-sm">Current status: ${escapeHtml(statusLabel(t.status))}</div>
          <div class="admin-staff-row">
            <input class="admin-name-input" type="text" value="${escapeHtml(t.teacher_name)}" aria-label="Staff name" />
            <select class="admin-role-select" aria-label="Staff role">
              <option value="teacher" ${t.role === 'teacher' ? 'selected' : ''}>Teacher</option>
              <option value="manager" ${t.role === 'manager' ? 'selected' : ''}>Manager</option>
              <option value="admin" ${t.role === 'admin' ? 'selected' : ''}>Admin</option>
            </select>
            <button class="btn btn-primary btn-sm admin-save-staff-btn" type="button">Save</button>
          </div>
        </div>`
      )
      .join('');
  }

  // Actions
  async function updateMyStatus(newStatus, requireGPS) {
    const feedback = $('action-feedback');
    hideAlert(feedback);

    if (!state.me) return;
    if (requireGPS && !isWithinSchoolRadius()) {
      showAlert(feedback, 'You must be within the school radius to perform this action.', 'error');
      return;
    }

    const note = $('status-note').value.trim();
    const now = new Date().toISOString();

    const updatePayload = {
      status: newStatus,
      note,
      updated_at: now,
      left_at: newStatus === 'left' ? now : state.me.left_at
    };

    const { error: updErr } = await sb
      .from('teachers')
      .update(updatePayload)
      .eq('user_id', state.session.user.id);

    if (updErr) {
      showAlert(feedback, updErr.message, 'error');
      return;
    }

    const logPayload = {
      user_id: state.session.user.id,
      teacher_name: state.me.teacher_name,
      action: newStatus,
      note,
      latitude: state.gps.lat,
      longitude: state.gps.lng,
      distance_meters: state.gps.distance,
      recorded_at: now
    };

    const { error: logErr } = await sb.from('attendance_logs').insert(logPayload);
    if (logErr) {
      showAlert(feedback, logErr.message, 'error');
      return;
    }

    $('status-note').value = '';
    showAlert(feedback, `Status updated to "${statusLabel(newStatus)}"!`, 'success');
    await loadAllData();
  }

  async function toggleCalendarAbsence() {
    if (!state.me) return;
    const date = state.calendar.selectedDate;
    const existing = state.plannedAbsences.find(
      (a) => a.absence_date === date && a.user_id === state.session.user.id
    );

    if (existing) {
      await sb.from('planned_absences').delete().eq('id', existing.id);
    } else {
      const reason = $('cal-reason-input').value.trim();
      await sb.from('planned_absences').insert({
        user_id: state.session.user.id,
        teacher_name: state.me.teacher_name,
        absence_date: date,
        reason
      });
      $('cal-reason-input').value = '';
    }
    await loadAllData();
  }

  // Event Listeners
  function bindEvents() {
    $('login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!sb) return;
      hideAlert($('login-error'));
      const btn = $('login-btn');
      btn.disabled = true;
      btn.textContent = 'Signing in...';

      const { error } = await sb.auth.signInWithPassword({
        email: $('login-email').value.trim(),
        password: $('login-password').value
      });

      btn.disabled = false;
      btn.textContent = 'Sign In';

      if (error) {
        showAlert($('login-error'), error.message, 'error');
      }
    });

    $('signout-btn').addEventListener('click', async () => {
      if (sb) await sb.auth.signOut();
    });

    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    $('goto-calendar-btn').addEventListener('click', () => switchTab('calendar'));
    $('refresh-gps-btn').addEventListener('click', refreshGPS);
    $('btn-start-work').addEventListener('click', () => updateMyStatus('working', true));
    $('btn-end-work').addEventListener('click', () => updateMyStatus('left', true));
    $('btn-mark-absent').addEventListener('click', () => updateMyStatus('absent', false));

    $('my-upcoming-absences').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-remove-absence]');
      if (!btn) return;
      await sb.from('planned_absences').delete().eq('id', btn.dataset.removeAbsence);
      await loadAllData();
    });

    $('cal-prev-btn').addEventListener('click', () => {
      state.calendar.month--;
      if (state.calendar.month < 0) {
        state.calendar.month = 11;
        state.calendar.year--;
      }
      renderCalendar();
    });

    $('cal-next-btn').addEventListener('click', () => {
      state.calendar.month++;
      if (state.calendar.month > 11) {
        state.calendar.month = 0;
        state.calendar.year++;
      }
      renderCalendar();
    });

    $('cal-grid').addEventListener('click', (e) => {
      const cell = e.target.closest('[data-cal-date]');
      if (!cell) return;
      state.calendar.selectedDate = cell.dataset.calDate;
      renderCalendar();
    });

    $('cal-toggle-absence-btn').addEventListener('click', toggleCalendarAbsence);
    $('manager-filter-status').addEventListener('change', renderManager);

    $('admin-use-gps-btn').addEventListener('click', async () => {
      await refreshGPS();
      if (state.gps.lat != null && state.gps.lng != null) {
        $('admin-lat').value = state.gps.lat.toFixed(6);
        $('admin-lng').value = state.gps.lng.toFixed(6);
      } else {
        showAlert($('admin-settings-feedback'), state.gps.error || 'Could not get GPS.', 'error');
      }
    });

    $('school-settings-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const feedback = $('admin-settings-feedback');
      hideAlert(feedback);

      const { error } = await sb.from('school_settings').upsert({
        id: 1,
        school_name: $('admin-school-name').value.trim() || 'NBB School',
        latitude: parseFloat($('admin-lat').value),
        longitude: parseFloat($('admin-lng').value),
        radius_meters: parseInt($('admin-radius').value, 10) || 1000,
        updated_at: new Date().toISOString()
      });

      if (error) {
        showAlert(feedback, error.message, 'error');
      } else {
        showAlert(feedback, 'School location saved!', 'success');
        await loadAllData();
        refreshGPS();
      }
    });

    $('admin-staff-list').addEventListener('click', async (e) => {
      const btn = e.target.closest('.admin-save-staff-btn');
      if (!btn) return;
      const card = btn.closest('.admin-staff-card');
      const userId = card.dataset.userId;
      const teacherName = card.querySelector('.admin-name-input').value.trim();
      const role = card.querySelector('.admin-role-select').value;

      btn.disabled = true;
      btn.textContent = '...';
      await sb
        .from('teachers')
        .update({ teacher_name: teacherName, role })
        .eq('user_id', userId);
      btn.disabled = false;
      btn.textContent = 'Save';
      await loadAllData();
    });
  }

  // Init
  async function init() {
    bindEvents();

    if (!isConfigured) {
      $('config-warning').classList.remove('hidden');
      $('login-btn').disabled = true;
      showScreen('login');
      return;
    }

    const { data } = await sb.auth.getSession();
    state.session = data.session;

    if (state.session) {
      showScreen('main');
      await loadAllData();
      subscribeRealtime();
      refreshGPS();
    } else {
      showScreen('login');
    }

    sb.auth.onAuthStateChange(async (_event, session) => {
      state.session = session;
      if (session) {
        showScreen('main');
        await loadAllData();
        subscribeRealtime();
        refreshGPS();
      } else {
        if (state.realtimeChannel) sb.removeChannel(state.realtimeChannel);
        showScreen('login');
      }
    });
  }

  init();
})();
