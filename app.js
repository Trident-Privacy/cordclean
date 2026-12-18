(() => {
  const MAX_LOG_LINES = 250;
  const MAX_CONSECUTIVE_ERRORS = 10;
  const TEXT_CHANNEL_TYPES = new Set([0, 2, 5, 10, 11, 12, 13]);

  const state = {
    api: null,
    runner: new TaskRunner(),
    user: null,
    connecting: false,
    relationships: [],
    relFilterType: 1,
    selectedRelIds: new Set(),
    dms: [],
    dmFilterType: 1,
    selectedDmIds: new Set(),
    guilds: [],
    guildChannelsCache: new Map(),
    guildChannelsInFlight: new Map(),
    channelLoadSeq: new Map(),
    confirmResolve: null
  };

  const $ = (id) => document.getElementById(id);

  function safeBigInt(val) {
    if (typeof val === 'bigint') return val;
    if (typeof val === 'string' && /^\d+$/.test(val)) return BigInt(val);
    if (typeof val === 'number' && Number.isInteger(val) && val >= 0) return BigInt(val);
    return 0n;
  }

  function addLog(message, level = 'info') {
    const box = $('logBox');
    if (!box) return;
    const now = new Date();
    const ts = now.toTimeString().slice(0, 8);
    const line = document.createElement('div');
    line.className = `log-line log-${level}`;
    line.textContent = `[${ts}] ${message}`;
    box.appendChild(line);

    while (box.childElementCount > MAX_LOG_LINES) {
      box.removeChild(box.firstElementChild);
    }
    box.scrollTop = box.scrollHeight;
  }

  function setAuthStatus(text, kind = '') {
    const el = $('authStatus');
    el.textContent = text;
    el.className = kind ? `notice ${kind}` : 'notice';
  }

  function setAuthButtonsDisabled(disabled) {
    $('detectTokenBtn').disabled = disabled;
    $('manualConnectBtn').disabled = disabled;
    $('reloadDiscordBtn').disabled = disabled;
  }

  function sendRuntimeMessage(payload) {
    return new Promise((resolve) => {
      if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage) {
        resolve({ ok: false, error: 'Extension runtime unavailable.' });
        return;
      }
      chrome.runtime.sendMessage(payload, (response) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
          return;
        }
        resolve(response || { ok: false, error: 'No response from background.' });
      });
    });
  }

  function formatUserName(user) {
    if (!user) return 'Unknown User';
    const display = user.global_name || user.username || 'Unknown';
    if (user.global_name && user.username && user.global_name !== user.username) {
      return `${user.global_name} (@${user.username})`;
    }
    return user.discriminator && user.discriminator !== '0'
      ? `${display}#${user.discriminator}`
      : `@${display}`;
  }

  function formatDmLabel(ch) {
    if (!ch) return 'Unknown DM';
    if (ch.type === 3) {
      if (ch.name) return `${ch.name} (Group)`;
      const names = (ch.recipients || []).map((r) => r.global_name || r.username || r.id);
      return names.length ? `Group: ${names.join(', ')}` : `Group DM (${ch.id})`;
    }
    const r = Array.isArray(ch.recipients) && ch.recipients[0] ? ch.recipients[0] : null;
    return r ? formatUserName(r) : `DM (${ch.id})`;
  }

  function showConfirm(title, bodyText) {
    if (state.confirmResolve) {
      return Promise.resolve(false);
    }
    return new Promise((resolve) => {
      state.confirmResolve = resolve;
      $('confirmTitle').textContent = title;
      $('confirmBody').textContent = bodyText;
      $('confirmModal').classList.remove('hidden');
      $('confirmCancelBtn').focus();
    });
  }

  function closeConfirm(result) {
    $('confirmModal').classList.add('hidden');
    if (state.confirmResolve) {
      const fn = state.confirmResolve;
      state.confirmResolve = null;
      fn(result);
    }
  }

  function updateDeleteAccountButtonState() {
    const confirmText = ($('deleteAccountConfirmText').value || '').trim();
    const pwd = $('deleteAccountPassword').value || '';
    $('panicDeleteAccountBtn').disabled =
      state.runner.running || confirmText !== 'DELETE' || pwd.length === 0;
  }

  function showProgress(title, max) {
    $('progressBarBox').classList.remove('hidden');
    $('progressTitle').textContent = title;
    const bar = $('progressBar');
    if (max > 0) {
      bar.max = max;
      bar.value = 0;
    } else {
      bar.removeAttribute('value');
      bar.max = 100;
    }
    $('progressStats').textContent = max > 0 ? `0 / ${max}` : 'Working...';
    $('progressDetail').textContent = '';
    $('pauseBtn').classList.remove('hidden');
    $('resumeBtn').classList.add('hidden');
    setInteractiveControlsDisabled(true);
  }

  function updateProgress(done, total, detailText = '') {
    const bar = $('progressBar');
    if (total > 0) {
      bar.max = total;
      bar.value = Math.min(done, total);
      $('progressStats').textContent = `${done} / ${total}`;
    } else {
      $('progressStats').textContent = `${done} processed`;
    }
    if (detailText !== undefined && !state.runner.paused) {
      $('progressDetail').textContent = detailText;
    }
  }

  function hideProgress() {
    $('progressBarBox').classList.add('hidden');
    setInteractiveControlsDisabled(false);
    updateSelectionCounters();
    updateDeleteAccountButtonState();
  }

  function setInteractiveControlsDisabled(disabled) {
    $('unfriendSelectedBtn').disabled = disabled || state.selectedRelIds.size === 0;
    $('closeDmsSelectedBtn').disabled = disabled || state.selectedDmIds.size === 0;
    $('startPurgeBtn').disabled = disabled;
    $('startExportBtn').disabled = disabled;
    $('resetProfileBtn').disabled = disabled;
    $('panicDeleteBtn').disabled = disabled;
    $('panicDeleteAccountBtn').disabled = disabled || ($('deleteAccountConfirmText').value.trim() !== 'DELETE' || !$('deleteAccountPassword').value);
    $('refreshFriendsBtn').disabled = disabled;
    $('refreshDmsBtn').disabled = disabled;
    $('refreshTargetsBtn').disabled = disabled;
    $('refreshExportTargetsBtn').disabled = disabled;
    $('friendsSelectAll').disabled = disabled;
    $('friendsClearSel').disabled = disabled;
    $('dmsSelectAll').disabled = disabled;
    $('dmsClearSel').disabled = disabled;
    document.querySelectorAll('#friendsList input[type="checkbox"], #dmsList input[type="checkbox"]').forEach((cb) => {
      cb.disabled = disabled;
    });
  }

  function switchTab(tabName) {
    document.querySelectorAll('.tab').forEach((btn) => {
      const isActive = btn.dataset.tab === tabName;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', String(isActive));
    });
    document.querySelectorAll('.tab-panel').forEach((panel) => {
      panel.classList.toggle('hidden', panel.id !== `tab-${tabName}`);
    });
  }

  async function handleMidRunUnauthorized() {
    await sendRuntimeMessage({ type: 'CLEAR_TOKEN', lock: true });
    addLog('Discord token expired (401). Cleared from RAM — reconnect to continue.', 'err');
  }

  async function connectWithToken(token, superProperties = null) {
    if (state.connecting) return;
    state.connecting = true;
    setAuthButtonsDisabled(true);
    setAuthStatus('Verifying token with discord.com...');

    const api = new DiscordAPI(token, {
      superProperties,
      onRateLimit: (waitMs) => {
        if (!state.runner.paused) {
          $('progressDetail').textContent = `Rate limited — waiting ${(waitMs / 1000).toFixed(1)}s...`;
        }
      },
      onLog: (msg, level) => addLog(msg, level)
    });

    try {
      const me = await api.getMe();
      state.api = api;
      state.user = me;
      $('manualTokenInput').value = '';

      $('userLabel').textContent = formatUserName(me);
      $('userBadge').classList.remove('hidden');
      $('lockBtn').classList.remove('hidden');
      $('authView').classList.add('hidden');
      $('appView').classList.remove('hidden');

      addLog(`Connected as ${formatUserName(me)} (${me.id}).`, 'ok');
      await loadAllInitialData();
    } catch (err) {
      if (err && err.status === 401) {
        await sendRuntimeMessage({ type: 'CLEAR_TOKEN', lock: false });
        setAuthStatus('Token expired or invalid (401). Refresh Discord tab or paste a fresh token.', 'error');
      } else {
        setAuthStatus(`Could not connect: ${err.message || err}`, 'error');
      }
    } finally {
      state.connecting = false;
      setAuthButtonsDisabled(false);
    }
  }

  async function tryAutoDetect(unlock = false) {
    if (state.connecting) return false;
    setAuthStatus('Checking RAM for active Discord session...');
    const res = await sendRuntimeMessage({ type: 'GET_TOKEN', unlock });
    if (res.ok && res.token) {
      await connectWithToken(res.token, res.superProperties || null);
      return true;
    }
    if (res.ok && res.locked) {
      setAuthStatus('Session is locked. Click "Detect Token Now" or "Open / Refresh Discord Tab" to reconnect.');
      return false;
    }
    setAuthStatus(
      'No token detected yet. Open discord.com in Brave (or click "Open / Refresh Discord Tab"), click any channel, then click "Detect Token Now".'
    );
    return false;
  }

  async function disconnectAndLock(statusMsg = 'Token cleared from RAM and capture locked. Click "Detect Token Now" to reconnect.') {
    closeConfirm(false);
    if (state.runner.running) {
      state.runner.stop();
      hideProgress();
    }
    await sendRuntimeMessage({ type: 'CLEAR_TOKEN', lock: true });
    state.api = null;
    state.user = null;
    state.relationships = [];
    state.selectedRelIds.clear();
    state.dms = [];
    state.selectedDmIds.clear();
    state.guilds = [];
    state.guildChannelsCache.clear();
    state.guildChannelsInFlight.clear();

    $('deleteAccountPassword').value = '';
    $('deleteAccountMfa').value = '';
    $('deleteAccountConfirmText').value = '';
    $('manualTokenInput').value = '';

    $('userBadge').classList.add('hidden');
    $('lockBtn').classList.add('hidden');
    $('appView').classList.add('hidden');
    $('authView').classList.remove('hidden');
    setAuthStatus(statusMsg, 'ok');
  }

  async function loadAllInitialData() {
    await Promise.all([loadRelationships(), loadDMs(), loadGuilds()]);
  }

  async function loadRelationships() {
    if (!state.api) return;
    try {
      const data = await state.api.getRelationships();
      state.relationships = Array.isArray(data) ? data : [];
      const validIds = new Set(state.relationships.map((r) => r.id));
      for (const id of Array.from(state.selectedRelIds)) {
        if (!validIds.has(id)) state.selectedRelIds.delete(id);
      }
      renderRelationships();
      addLog(`Loaded ${state.relationships.length} relationships.`, 'info');
    } catch (err) {
      addLog(`Failed to load relationships: ${err.message || err}`, 'err');
    }
  }

  async function loadDMs() {
    if (!state.api) return;
    try {
      const data = await state.api.getDMChannels();
      state.dms = Array.isArray(data)
        ? data.filter((c) => c && (c.type === 1 || c.type === 3))
        : [];
      state.dms.sort((a, b) => {
        const idA = safeBigInt(a.last_message_id);
        const idB = safeBigInt(b.last_message_id);
        return idB > idA ? 1 : idB < idA ? -1 : 0;
      });
      const validIds = new Set(state.dms.map((d) => d.id));
      for (const id of Array.from(state.selectedDmIds)) {
        if (!validIds.has(id)) state.selectedDmIds.delete(id);
      }
      renderDMs();
      populateDmSelects();
      addLog(`Loaded ${state.dms.length} open DM/Group DM channels.`, 'info');
    } catch (err) {
      addLog(`Failed to load DMs: ${err.message || err}`, 'err');
    }
  }

  async function loadGuilds() {
    if (!state.api) return;
    try {
      const data = await state.api.getGuilds();
      state.guilds = Array.isArray(data) ? data : [];
      state.guilds.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
      populateGuildSelects();
      addLog(`Loaded ${state.guilds.length} servers.`, 'info');
    } catch (err) {
      addLog(`Failed to load servers: ${err.message || err}`, 'err');
    }
  }

  async function fetchGuildChannelsDeduped(guildId) {
    if (state.guildChannelsCache.has(guildId)) {
      return state.guildChannelsCache.get(guildId);
    }
    if (state.guildChannelsInFlight.has(guildId)) {
      return state.guildChannelsInFlight.get(guildId);
    }
    const promise = (async () => {
      const raw = await state.api.getGuildChannels(guildId);
      const channels = (Array.isArray(raw) ? raw : [])
        .filter((c) => c && TEXT_CHANNEL_TYPES.has(c.type))
        .sort((a, b) => (a.position || 0) - (b.position || 0));
      state.guildChannelsCache.set(guildId, channels);
      return channels;
    })();
    state.guildChannelsInFlight.set(guildId, promise);
    try {
      return await promise;
    } finally {
      state.guildChannelsInFlight.delete(guildId);
    }
  }

  async function loadChannelsForGuild(guildId, selectEl) {
    const seq = (state.channelLoadSeq.get(selectEl.id) || 0) + 1;
    state.channelLoadSeq.set(selectEl.id, seq);

    if (!state.api || !guildId) {
      selectEl.innerHTML = '';
      return;
    }
    selectEl.innerHTML = '';
    const loadingOpt = document.createElement('option');
    loadingOpt.value = '';
    loadingOpt.textContent = 'Loading channels...';
    selectEl.appendChild(loadingOpt);

    try {
      const channels = await fetchGuildChannelsDeduped(guildId);
      if (state.channelLoadSeq.get(selectEl.id) !== seq) return;

      selectEl.innerHTML = '';
      if (channels.length === 0) {
        const emptyOpt = document.createElement('option');
        emptyOpt.value = '';
        emptyOpt.textContent = 'No text channels found';
        selectEl.appendChild(emptyOpt);
        return;
      }
      const frag = document.createDocumentFragment();
      for (const ch of channels) {
        const opt = document.createElement('option');
        opt.value = ch.id;
        opt.textContent = `#${ch.name || ch.id}`;
        frag.appendChild(opt);
      }
      selectEl.appendChild(frag);
    } catch (err) {
      if (state.channelLoadSeq.get(selectEl.id) !== seq) return;
      selectEl.innerHTML = '';
      const errOpt = document.createElement('option');
      errOpt.value = '';
      errOpt.textContent = `Error: ${err.message || err}`;
      selectEl.appendChild(errOpt);
      addLog(`Failed to load channels for server ${guildId}: ${err.message || err}`, 'err');
    }
  }

  function populateDmSelects() {
    for (const selectId of ['purgeDmSelect', 'exportDmSelect']) {
      const sel = $(selectId);
      const prev = sel.value;
      sel.innerHTML = '';
      if (state.dms.length === 0) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = 'No open DMs';
        sel.appendChild(opt);
        continue;
      }
      const frag = document.createDocumentFragment();
      for (const dm of state.dms) {
        const opt = document.createElement('option');
        opt.value = dm.id;
        opt.textContent = formatDmLabel(dm);
        frag.appendChild(opt);
      }
      sel.appendChild(frag);
      if (prev && state.dms.some((d) => d.id === prev)) {
        sel.value = prev;
      }
    }
  }

  function populateGuildSelects() {
    for (const [guildSelId, chSelId] of [
      ['purgeGuildSelect', 'purgeChannelSelect'],
      ['exportGuildSelect', 'exportChannelSelect']
    ]) {
      const sel = $(guildSelId);
      const chSel = $(chSelId);
      const prev = sel.value;
      sel.innerHTML = '';
      if (state.guilds.length === 0) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = 'No servers found';
        sel.appendChild(opt);
        chSel.innerHTML = '';
        continue;
      }
      const frag = document.createDocumentFragment();
      for (const g of state.guilds) {
        const opt = document.createElement('option');
        opt.value = g.id;
        opt.textContent = g.name || g.id;
        frag.appendChild(opt);
      }
      sel.appendChild(frag);
      if (prev && state.guilds.some((g) => g.id === prev)) {
        sel.value = prev;
      }
      if (sel.value) {
        loadChannelsForGuild(sel.value, chSel);
      }
    }
  }

  function getVisibleRelationships() {
    const q = $('friendsSearch').value.trim().toLowerCase();
    return state.relationships.filter((r) => {
      if (r.type !== state.relFilterType) return false;
      if (!q) return true;
      const u = r.user || {};
      const hay = `${u.global_name || ''} ${u.username || ''} ${r.nickname || ''} ${r.id}`.toLowerCase();
      return hay.includes(q);
    });
  }

  function renderRelationships() {
    const counts = { 1: 0, 2: 0, 3: 0, 4: 0 };
    for (const r of state.relationships) {
      if (counts[r.type] !== undefined) counts[r.type] += 1;
    }
    $('countRel1').textContent = String(counts[1]);
    $('countRel2').textContent = String(counts[2]);
    $('countRel3').textContent = String(counts[3]);
    $('countRel4').textContent = String(counts[4]);

    const visible = getVisibleRelationships();
    const container = $('friendsList');
    container.innerHTML = '';

    if (visible.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = 'No matching entries in this category.';
      container.appendChild(empty);
      updateSelectionCounters();
      return;
    }

    const frag = document.createDocumentFragment();
    for (const rel of visible) {
      const row = document.createElement('label');
      row.className = 'item-row';
      row.setAttribute('role', 'listitem');

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.disabled = state.runner.running;
      cb.checked = state.selectedRelIds.has(rel.id);
      cb.addEventListener('change', () => {
        if (cb.checked) state.selectedRelIds.add(rel.id);
        else state.selectedRelIds.delete(rel.id);
        updateSelectionCounters();
      });

      const main = document.createElement('div');
      main.className = 'item-main';

      const name = document.createElement('div');
      name.className = 'item-name';
      name.textContent = formatUserName(rel.user);

      const meta = document.createElement('div');
      meta.className = 'item-meta mono';
      meta.textContent = rel.nickname ? `ID: ${rel.id} · Nick: ${rel.nickname}` : `ID: ${rel.id}`;

      main.appendChild(name);
      main.appendChild(meta);
      row.appendChild(cb);
      row.appendChild(main);
      frag.appendChild(row);
    }
    container.appendChild(frag);
    updateSelectionCounters();
  }

  function getVisibleDMs() {
    const q = $('dmsSearch').value.trim().toLowerCase();
    return state.dms.filter((ch) => {
      if (ch.type !== state.dmFilterType) return false;
      if (!q) return true;
      const label = formatDmLabel(ch).toLowerCase();
      const ids = (ch.recipients || []).map((r) => r.id).join(' ');
      return label.includes(q) || ch.id.includes(q) || ids.includes(q);
    });
  }

  function renderDMs() {
    let dm1 = 0;
    let dm3 = 0;
    for (const ch of state.dms) {
      if (ch.type === 1) dm1 += 1;
      else if (ch.type === 3) dm3 += 1;
    }
    $('countDm1').textContent = String(dm1);
    $('countDm3').textContent = String(dm3);

    const visible = getVisibleDMs();
    const container = $('dmsList');
    container.innerHTML = '';

    if (visible.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = 'No matching DM channels in this category.';
      container.appendChild(empty);
      updateSelectionCounters();
      return;
    }

    const frag = document.createDocumentFragment();
    for (const ch of visible) {
      const row = document.createElement('label');
      row.className = 'item-row';
      row.setAttribute('role', 'listitem');

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.disabled = state.runner.running;
      cb.checked = state.selectedDmIds.has(ch.id);
      cb.addEventListener('change', () => {
        if (cb.checked) state.selectedDmIds.add(ch.id);
        else state.selectedDmIds.delete(ch.id);
        updateSelectionCounters();
      });

      const main = document.createElement('div');
      main.className = 'item-main';

      const name = document.createElement('div');
      name.className = 'item-name';
      name.textContent = formatDmLabel(ch);

      const meta = document.createElement('div');
      meta.className = 'item-meta mono';
      const members = Array.isArray(ch.recipients) ? ch.recipients.length : 0;
      meta.textContent =
        ch.type === 3
          ? `Channel: ${ch.id} · ${members + 1} members`
          : `Channel: ${ch.id}`;

      const tag = document.createElement('span');
      tag.className = 'item-tag';
      tag.textContent = ch.type === 3 ? 'Group' : 'DM';

      main.appendChild(name);
      main.appendChild(meta);
      row.appendChild(cb);
      row.appendChild(main);
      row.appendChild(tag);
      frag.appendChild(row);
    }
    container.appendChild(frag);
    updateSelectionCounters();
  }

  function updateSelectionCounters() {
    const relCount = state.selectedRelIds.size;
    $('friendsSelectedCount').textContent = `${relCount} selected`;
    $('unfriendSelectedBtn').disabled = state.runner.running || relCount === 0;

    const dmCount = state.selectedDmIds.size;
    $('dmsSelectedCount').textContent = `${dmCount} selected`;
    $('closeDmsSelectedBtn').disabled = state.runner.running || dmCount === 0;
  }

  async function runMassUnfriend() {
    if (state.runner.running || !state.api) return;
    const targets = state.relationships.filter(
      (r) => r.type === state.relFilterType && state.selectedRelIds.has(r.id)
    );
    if (targets.length === 0) return;

    const categoryNames = { 1: 'friend', 2: 'blocked user', 3: 'incoming request', 4: 'outgoing request' };
    const catLabel = categoryNames[state.relFilterType] || 'relationship';
    const ok = await showConfirm(
      `Remove ${targets.length} ${catLabel}${targets.length === 1 ? '' : 's'}?`,
      `This will immediately remove ${targets.length} selected ${catLabel}${targets.length === 1 ? '' : 's'} from your Discord account. You can pause or stop at any time.`
    );
    if (!ok || !state.api || state.runner.running) return;

    const delayMs = Math.max(400, Number($('friendsDelay').value) || 1200);
    let signal;
    try {
      signal = state.runner.start();
    } catch (err) {
      addLog(err.message || String(err), 'warn');
      return;
    }

    showProgress('Removing Relationships...', targets.length);
    addLog(`Starting bulk removal of ${targets.length} ${catLabel}(s) (delay ~${delayMs}ms).`, 'info');

    let done = 0;
    let succeeded = 0;
    let failed = 0;
    let consecutiveErrors = 0;

    try {
      for (const rel of targets) {
        await state.runner.waitIfPaused();
        const label = formatUserName(rel.user);
        updateProgress(done, targets.length, `Removing ${label}...`);

        try {
          await state.api.removeRelationship(rel.id, signal);
          succeeded += 1;
          consecutiveErrors = 0;
          state.selectedRelIds.delete(rel.id);
          state.relationships = state.relationships.filter((r) => r.id !== rel.id);
          addLog(`Removed: ${label} (${rel.id})`, 'ok');
        } catch (err) {
          if (err && err.name === 'AbortError') throw err;
          if (err && err.status === 404) {
            succeeded += 1;
            consecutiveErrors = 0;
            state.selectedRelIds.delete(rel.id);
            state.relationships = state.relationships.filter((r) => r.id !== rel.id);
            addLog(`Already removed: ${label} (${rel.id})`, 'info');
          } else {
            failed += 1;
            consecutiveErrors += 1;
            addLog(`Failed to remove ${label}: ${err.message || err}`, 'err');
            if (err && err.status === 401) {
              await handleMidRunUnauthorized();
              break;
            }
            if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
              addLog(`Paused after ${MAX_CONSECUTIVE_ERRORS} consecutive errors.`, 'warn');
              state.runner.pause();
              $('pauseBtn').classList.add('hidden');
              $('resumeBtn').classList.remove('hidden');
              consecutiveErrors = 0;
              await state.runner.waitIfPaused();
            }
          }
        }

        done += 1;
        updateProgress(done, targets.length, `Removed ${succeeded}, failed ${failed}`);
        if (done < targets.length) {
          await state.runner.waitDelay(delayMs);
        }
      }
      addLog(`Finished relationship cleanup: ${succeeded} removed, ${failed} failed.`, 'ok');
    } catch (err) {
      if (err && err.name === 'AbortError') {
        addLog(`Stopped by user after ${succeeded} removed (${failed} failed).`, 'warn');
      } else {
        addLog(`Unexpected error: ${err.message || err}`, 'err');
      }
    } finally {
      state.runner.finish();
      renderRelationships();
      hideProgress();
    }
  }

  async function runMassCloseDMs() {
    if (state.runner.running || !state.api) return;
    const targets = state.dms.filter(
      (d) => d.type === state.dmFilterType && state.selectedDmIds.has(d.id)
    );
    if (targets.length === 0) return;

    const groupCount = targets.filter((d) => d.type === 3).length;
    const extraNote =
      groupCount > 0
        ? ` Note: ${groupCount} of these are Group DMs — closing them will leave those groups.`
        : '';

    const ok = await showConfirm(
      `Close ${targets.length} DM channel${targets.length === 1 ? '' : 's'}?`,
      `This will close ${targets.length} selected DM channels from your sidebar.${extraNote}`
    );
    if (!ok || !state.api || state.runner.running) return;

    const delayMs = Math.max(400, Number($('dmsDelay').value) || 1000);
    const silent = $('dmSilentLeave').checked;
    let signal;
    try {
      signal = state.runner.start();
    } catch (err) {
      addLog(err.message || String(err), 'warn');
      return;
    }

    showProgress('Closing DM Channels...', targets.length);
    addLog(`Starting bulk close of ${targets.length} DM channels (delay ~${delayMs}ms).`, 'info');

    let done = 0;
    let succeeded = 0;
    let failed = 0;
    let consecutiveErrors = 0;

    try {
      for (const ch of targets) {
        await state.runner.waitIfPaused();
        const label = formatDmLabel(ch);
        updateProgress(done, targets.length, `Closing ${label}...`);

        try {
          await state.api.closeDMChannel(ch.id, ch.type === 3 ? silent : false, signal);
          succeeded += 1;
          consecutiveErrors = 0;
          state.selectedDmIds.delete(ch.id);
          state.dms = state.dms.filter((d) => d.id !== ch.id);
          addLog(`Closed: ${label} (${ch.id})`, 'ok');
        } catch (err) {
          if (err && err.name === 'AbortError') throw err;
          if (err && err.status === 404) {
            succeeded += 1;
            consecutiveErrors = 0;
            state.selectedDmIds.delete(ch.id);
            state.dms = state.dms.filter((d) => d.id !== ch.id);
            addLog(`Already closed: ${label} (${ch.id})`, 'info');
          } else {
            failed += 1;
            consecutiveErrors += 1;
            addLog(`Failed to close ${label}: ${err.message || err}`, 'err');
            if (err && err.status === 401) {
              await handleMidRunUnauthorized();
              break;
            }
            if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
              addLog(`Paused after ${MAX_CONSECUTIVE_ERRORS} consecutive errors.`, 'warn');
              state.runner.pause();
              $('pauseBtn').classList.add('hidden');
              $('resumeBtn').classList.remove('hidden');
              consecutiveErrors = 0;
              await state.runner.waitIfPaused();
            }
          }
        }

        done += 1;
        updateProgress(done, targets.length, `Closed ${succeeded}, failed ${failed}`);
        if (done < targets.length) {
          await state.runner.waitDelay(delayMs);
        }
      }
      addLog(`Finished closing DMs: ${succeeded} closed, ${failed} failed.`, 'ok');
    } catch (err) {
      if (err && err.name === 'AbortError') {
        addLog(`Stopped by user after ${succeeded} closed (${failed} failed).`, 'warn');
      } else {
        addLog(`Unexpected error: ${err.message || err}`, 'err');
      }
    } finally {
      state.runner.finish();
      renderDMs();
      populateDmSelects();
      hideProgress();
    }
  }

  function getSelectedTarget(prefix) {
    const type = $(`${prefix}TargetType`).value;
    if (type === 'dm') {
      const sel = $(`${prefix}DmSelect`);
      const channelId = sel.value;
      const label = sel.selectedOptions[0] ? sel.selectedOptions[0].textContent : channelId;
      return { type: 'dm', guildId: null, channelId, label };
    }
    const guildSel = $(`${prefix}GuildSelect`);
    const chSel = $(`${prefix}ChannelSelect`);
    const guildId = guildSel.value;
    const channelId = chSel.value;
    const guildName = guildSel.selectedOptions[0] ? guildSel.selectedOptions[0].textContent : guildId;
    const chName = chSel.selectedOptions[0] ? chSel.selectedOptions[0].textContent : channelId;
    return { type: 'guild', guildId, channelId, label: `${guildName} / ${chName}` };
  }

  function messageMatchesLocalFilters(msg, { keyword, has, minSnowflake, maxSnowflake }) {
    const msgId = safeBigInt(msg.id);
    if (minSnowflake && msgId < safeBigInt(minSnowflake)) return false;
    if (maxSnowflake && msgId > safeBigInt(maxSnowflake)) return false;
    if (keyword) {
      const content = (msg.content || '').toLowerCase();
      if (!content.includes(keyword.toLowerCase())) return false;
    }
    const atts = Array.isArray(msg.attachments) ? msg.attachments.filter(Boolean) : [];
    const embeds = Array.isArray(msg.embeds) ? msg.embeds.filter(Boolean) : [];
    if (has === 'file') {
      if (atts.length === 0) return false;
    } else if (has === 'image') {
      const hasAttImg = atts.some(
        (a) => (a.content_type || '').startsWith('image/') || /\.(png|jpe?g|gif|webp)(\?|$)/i.test(a.filename || a.url || '')
      );
      const hasEmbedImg = embeds.some((e) => e.type === 'image' || Boolean(e.image));
      if (!hasAttImg && !hasEmbedImg) return false;
    } else if (has === 'video') {
      const hasAttVid = atts.some(
        (a) => (a.content_type || '').startsWith('video/') || /\.(mp4|mov|webm|mkv)(\?|$)/i.test(a.filename || a.url || '')
      );
      const hasEmbedVid = embeds.some((e) => e.type === 'video' || Boolean(e.video));
      if (!hasAttVid && !hasEmbedVid) return false;
    } else if (has === 'link') {
      if (!/https?:\/\//i.test(msg.content || '')) return false;
    }
    return true;
  }

  async function removeOwnReactionsFromMessage(channelId, msg, delayMs, signal) {
    if (!msg || !Array.isArray(msg.reactions) || msg.reactions.length === 0) return 0;
    let removed = 0;
    for (const r of msg.reactions) {
      if (!r || (!r.me && !r.me_burst) || !r.emoji) continue;
      await state.runner.waitIfPaused();
      try {
        if (r.me) {
          await state.api.removeOwnReaction(channelId, msg.id, r.emoji, signal, false);
          removed += 1;
        }
        if (r.me_burst) {
          await state.api.removeOwnReaction(channelId, msg.id, r.emoji, signal, true);
          removed += 1;
        }
      } catch (err) {
        if (err && err.name === 'AbortError') throw err;
        if (err && err.status === 401) {
          await handleMidRunUnauthorized();
          throw err;
        }
      }
      await state.runner.waitDelay(Math.max(400, Math.floor(delayMs * 0.6)));
    }
    return removed;
  }

  async function purgeBySearch({ guildId = null, channelId = null, label = '', keyword = '', minId = null, maxId = null, has = '', delayMs = 1500, removeReactions = false, signal = null }) {
    const permanentlySkippedIds = new Set();
    const deletedIds = new Set();
    let initialTotalResults = 0;
    let offset = 0;
    let staleRepeats = 0;
    let deleted = 0;
    let skipped = 0;
    let failed = 0;
    let reactionsRemoved = 0;
    let consecutiveErrors = 0;

    while (true) {
      await state.runner.waitIfPaused();
      const res = await state.api.searchMessages({
        guildId,
        channelId,
        authorId: state.user.id,
        content: keyword,
        minId,
        maxId,
        has,
        offset,
        signal
      });

      const totalResults = res && typeof res.total_results === 'number' ? res.total_results : 0;
      if (initialTotalResults === 0 && totalResults > 0) {
        initialTotalResults = totalResults;
      }
      const groups = Array.isArray(res && res.messages) ? res.messages : [];
      if (groups.length === 0) break;

      const candidates = [];
      let sawStaleDeleted = false;

      for (const group of groups) {
        const hit = Array.isArray(group) ? group.find((m) => m && m.hit) : group;
        if (!hit || !hit.id) continue;
        if (deletedIds.has(hit.id)) {
          sawStaleDeleted = true;
          continue;
        }
        if (permanentlySkippedIds.has(hit.id)) continue;
        if (!hit.author || hit.author.id !== state.user.id) {
          permanentlySkippedIds.add(hit.id);
          continue;
        }
        if (UNDELETABLE_MESSAGE_TYPES.has(hit.type)) {
          permanentlySkippedIds.add(hit.id);
          skipped += 1;
          continue;
        }
        candidates.push(hit);
      }

      if (candidates.length === 0) {
        if (sawStaleDeleted && staleRepeats < 3) {
          staleRepeats += 1;
          await state.runner.waitDelay(2000);
          continue;
        }
        staleRepeats = 0;
        offset += groups.length;
        if (offset >= totalResults || offset >= 5000) break;
        await state.runner.waitDelay(800);
        continue;
      }

      staleRepeats = 0;
      for (const msg of candidates) {
        await state.runner.waitIfPaused();
        const targetChannelId = msg.channel_id || channelId;
        updateProgress(
          deleted + skipped,
          Math.max(initialTotalResults, deleted + skipped + 1),
          `${label}: Deleted ${deleted} · Skipped ${skipped} · Failed ${failed}`
        );

        if (removeReactions && Array.isArray(msg.reactions)) {
          reactionsRemoved += await removeOwnReactionsFromMessage(targetChannelId, msg, delayMs, signal);
        }

        try {
          await state.api.deleteMessage(targetChannelId, msg.id, signal);
          deletedIds.add(msg.id);
          deleted += 1;
          consecutiveErrors = 0;
          if (deleted % 10 === 0) {
            addLog(`${label}: ${deleted} messages deleted...`, 'ok');
          }
        } catch (err) {
          if (err && err.name === 'AbortError') throw err;
          if (err && err.status === 404) {
            deletedIds.add(msg.id);
          } else if (err && (err.status === 403 || err.code === 50021)) {
            permanentlySkippedIds.add(msg.id);
            skipped += 1;
          } else {
            failed += 1;
            consecutiveErrors += 1;
            permanentlySkippedIds.add(msg.id);
            addLog(`Failed to delete ${msg.id}: ${err.message || err}`, 'err');
            if (err && err.status === 401) {
              await handleMidRunUnauthorized();
              throw err;
            }
            if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
              addLog(`Paused after ${MAX_CONSECUTIVE_ERRORS} consecutive errors.`, 'warn');
              state.runner.pause();
              $('pauseBtn').classList.add('hidden');
              $('resumeBtn').classList.remove('hidden');
              consecutiveErrors = 0;
              await state.runner.waitIfPaused();
            }
          }
        }
        await state.runner.waitDelay(delayMs);
      }

      offset = permanentlySkippedIds.size;
      if (offset >= 5000) {
        addLog(`${label}: reached 5,000 search offset cap.`, 'warn');
        break;
      }
      await state.runner.waitDelay(1400);
    }

    return { deleted, skipped, failed, reactionsRemoved };
  }

  async function runPurgeMessages() {
    if (state.runner.running || !state.api) return;
    const target = getSelectedTarget('purge');
    if (!target.channelId) {
      addLog('Please select a valid DM or Server Channel to purge.', 'warn');
      return;
    }

    const mode = $('purgeMode').value;
    const keyword = $('purgeKeyword').value.trim();
    const has = $('purgeHas').value;
    const afterDate = $('purgeAfterDate').value;
    const beforeDate = $('purgeBeforeDate').value;
    const delayMs = Math.max(600, Number($('purgeDelay').value) || 1500);

    if (afterDate && beforeDate && afterDate > beforeDate) {
      addLog('Invalid date range: "After Date" must be on or before "Before Date".', 'warn');
      return;
    }

    const minId = afterDate ? dateToSnowflake(new Date(`${afterDate}T00:00:00`).getTime()) : null;
    const maxId = beforeDate ? dateToSnowflake(new Date(`${beforeDate}T23:59:59.999`).getTime()) : null;

    const ok = await showConfirm(
      'Purge your messages?',
      `This will permanently delete your matching messages in "${target.label}" using ${mode === 'search' ? 'Search API' : 'Full History Scan'}. Deleted messages cannot be recovered.`
    );
    if (!ok || !state.api || state.runner.running) return;

    let signal;
    try {
      signal = state.runner.start();
    } catch (err) {
      addLog(err.message || String(err), 'warn');
      return;
    }

    showProgress(`Purging: ${target.label}`, 0);
    addLog(`Starting purge in ${target.label} (mode: ${mode}, delay ~${delayMs}ms).`, 'info');

    let deleted = 0;
    let skipped = 0;
    let failed = 0;
    let consecutiveErrors = 0;

    try {
      if (mode === 'search') {
        const res = await purgeBySearch({
          guildId: target.guildId,
          channelId: target.channelId,
          label: target.label,
          keyword,
          minId,
          maxId,
          has,
          delayMs,
          signal
        });
        deleted = res.deleted;
        skipped = res.skipped;
        failed = res.failed;
      } else {
        let beforeId = maxId || null;
        let scanned = 0;

        while (true) {
          await state.runner.waitIfPaused();
          const batch = await state.api.getChannelMessages(target.channelId, beforeId, 100, signal);
          if (!Array.isArray(batch) || batch.length === 0) break;

          scanned += batch.length;
          beforeId = batch[batch.length - 1].id;

          let reachedMinDate = false;
          for (const msg of batch) {
            if (minId && safeBigInt(msg.id) < safeBigInt(minId)) {
              reachedMinDate = true;
              break;
            }
            if (!msg.author || msg.author.id !== state.user.id) continue;
            if (UNDELETABLE_MESSAGE_TYPES.has(msg.type)) {
              skipped += 1;
              continue;
            }
            if (!messageMatchesLocalFilters(msg, { keyword, has, minSnowflake: minId, maxSnowflake: maxId })) {
              continue;
            }

            await state.runner.waitIfPaused();
            updateProgress(deleted, 0, `Scanned ${scanned} · Deleted ${deleted} · Skipped ${skipped}`);

            try {
              await state.api.deleteMessage(target.channelId, msg.id, signal);
              deleted += 1;
              consecutiveErrors = 0;
              if (deleted % 10 === 0) {
                addLog(`Progress: ${deleted} messages deleted (scanned ${scanned})...`, 'ok');
              }
            } catch (err) {
              if (err && err.name === 'AbortError') throw err;
              if (err && (err.status === 404 || err.status === 403 || err.code === 50021)) {
                skipped += 1;
              } else {
                failed += 1;
                consecutiveErrors += 1;
                addLog(`Failed to delete ${msg.id}: ${err.message || err}`, 'err');
                if (err && err.status === 401) {
                  await handleMidRunUnauthorized();
                  throw err;
                }
                if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
                  addLog(`Paused after ${MAX_CONSECUTIVE_ERRORS} consecutive errors.`, 'warn');
                  state.runner.pause();
                  $('pauseBtn').classList.add('hidden');
                  $('resumeBtn').classList.remove('hidden');
                  consecutiveErrors = 0;
                  await state.runner.waitIfPaused();
                }
              }
            }
            await state.runner.waitDelay(delayMs);
          }

          updateProgress(deleted, 0, `Scanned ${scanned} · Deleted ${deleted} · Skipped ${skipped}`);
          if (reachedMinDate || batch.length < 100) break;
          await state.runner.waitDelay(500);
        }
      }

      addLog(`Purge complete: ${deleted} deleted, ${skipped} skipped, ${failed} failed.`, 'ok');
    } catch (err) {
      if (err && err.name === 'AbortError') {
        addLog(`Purge stopped by user (${deleted} deleted, ${skipped} skipped, ${failed} failed).`, 'warn');
      } else {
        addLog(`Purge error: ${err.message || err}`, 'err');
      }
    } finally {
      state.runner.finish();
      hideProgress();
    }
  }

  async function runExportMessages() {
    if (state.runner.running || !state.api) return;
    const target = getSelectedTarget('export');
    if (!target.channelId) {
      addLog('Please select a valid DM or Server Channel to export.', 'warn');
      return;
    }

    const format = $('exportFormat').value;
    const maxMessages = Math.max(0, Math.floor(Number($('exportMaxMessages').value) || 0));

    let signal;
    try {
      signal = state.runner.start();
    } catch (err) {
      addLog(err.message || String(err), 'warn');
      return;
    }

    showProgress(`Exporting: ${target.label}`, maxMessages);
    addLog(`Starting local ${format.toUpperCase()} export for ${target.label}...`, 'info');

    const collected = [];
    let beforeId = null;

    try {
      while (true) {
        await state.runner.waitIfPaused();
        const remaining = maxMessages > 0 ? Math.min(100, maxMessages - collected.length) : 100;
        if (remaining <= 0) break;

        const batch = await state.api.getChannelMessages(target.channelId, beforeId, remaining, signal);
        if (!Array.isArray(batch) || batch.length === 0) break;

        collected.push(...batch);
        beforeId = batch[batch.length - 1].id;
        updateProgress(collected.length, maxMessages, `Fetched ${collected.length} messages...`);

        if (batch.length < remaining) break;
        if (maxMessages > 0 && collected.length >= maxMessages) break;
        await state.runner.waitDelay(450);
      }

      if (collected.length === 0) {
        addLog('No messages found to export.', 'warn');
        return;
      }

      const { content, mime, ext } = buildExportContent(collected, format, {
        label: target.label,
        channelId: target.channelId
      });
      const stamp = new Date().toISOString().slice(0, 10);
      const filename = `cordclean_${sanitizeFilename(target.label)}_${stamp}.${ext}`;
      triggerLocalDownload(content, mime, filename);
      addLog(`Exported ${collected.length} messages to ${filename}.`, 'ok');
    } catch (err) {
      if (err && err.name === 'AbortError') {
        addLog(`Export cancelled (${collected.length} fetched).`, 'warn');
      } else {
        if (err && err.status === 401) {
          await handleMidRunUnauthorized();
        }
        addLog(`Export failed: ${err.message || err}`, 'err');
      }
    } finally {
      state.runner.finish();
      hideProgress();
    }
  }

  async function applyUpdatedUserResponse(updated) {
    if (!updated || typeof updated !== 'object') return;
    if (updated.token && typeof updated.token === 'string') {
      state.api.setToken(updated.token);
      await sendRuntimeMessage({ type: 'SET_TOKEN', token: updated.token });
    }
    if (updated.id) {
      state.user = updated;
      $('userLabel').textContent = formatUserName(updated);
    }
  }

  async function anonymizeProfileNow(displayName, clearBio, clearServerNicks = false, signal = null) {
    const cleanName = (displayName || 'Deleted Account').trim().slice(0, 32) || 'Deleted Account';
    let anySuccess = false;

    try {
      const avatarRes = await state.api.updateProfile({ avatar: null }, signal);
      await applyUpdatedUserResponse(avatarRes);
      anySuccess = true;
      addLog('Profile picture removed.', 'ok');
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
      if (err && err.status === 401) {
        await handleMidRunUnauthorized();
        throw err;
      }
      addLog(`Avatar removal failed: ${err.message || err}`, 'err');
    }

    await state.runner.waitDelay(650);

    try {
      const nameRes = await state.api.updateProfile({ globalName: cleanName }, signal);
      await applyUpdatedUserResponse(nameRes);
      anySuccess = true;
      addLog(`Display name changed to "${cleanName}".`, 'ok');
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
      if (err && err.status === 401) {
        await handleMidRunUnauthorized();
        throw err;
      }
      addLog(`Display name change failed: ${err.message || err}`, 'err');
    }

    if (clearBio) {
      await state.runner.waitDelay(500);
      try {
        await state.api.updateUserProfileDetails({ bio: '', pronouns: '' }, signal);
        addLog('Cleared profile bio and pronouns.', 'ok');
      } catch (err) {
        if (err && err.name === 'AbortError') throw err;
        if (err && err.status === 401) {
          await handleMidRunUnauthorized();
          throw err;
        }
        addLog(`Could not clear bio/pronouns: ${err.message || err}`, 'warn');
      }
    }

    if (clearServerNicks) {
      if (state.guilds.length === 0) await loadGuilds();
      let cleared = 0;
      for (const g of state.guilds) {
        await state.runner.waitIfPaused();
        try {
          await state.api.clearGuildNickname(g.id, signal);
          cleared += 1;
        } catch (err) {
          if (err && err.name === 'AbortError') throw err;
          if (err && err.status === 401) {
            await handleMidRunUnauthorized();
            throw err;
          }
        }
        await state.runner.waitDelay(550);
      }
      addLog(`Reset server nicknames in ${cleared}/${state.guilds.length} servers.`, 'ok');
    }

    if (!anySuccess) {
      throw new Error('Discord rejected both avatar and display name updates. See Activity Log for details.');
    }
  }

  async function runStandaloneProfileReset() {
    if (state.runner.running || !state.api) return;
    const name = ($('resetDisplayName').value || 'Deleted Account').trim() || 'Deleted Account';
    const clearBio = $('resetClearBio').checked;
    const clearNicks = $('resetServerNicks').checked;

    const ok = await showConfirm(
      'Reset profile picture and display name?',
      `This will remove your avatar, set your display name to "${name}"${clearBio ? ', clear your bio/pronouns' : ''}${clearNicks ? ', and reset server nicknames' : ''}.`
    );
    if (!ok || !state.api || state.runner.running) return;

    let signal;
    try {
      signal = state.runner.start();
    } catch (err) {
      addLog(err.message || String(err), 'warn');
      return;
    }

    showProgress('Updating Profile...', 1);
    try {
      await anonymizeProfileNow(name, clearBio, clearNicks, signal);
      updateProgress(1, 1, 'Profile reset complete.');
    } catch (err) {
      if (err && err.name !== 'AbortError') {
        if (err.status === 401) await handleMidRunUnauthorized();
        addLog(`Profile reset failed: ${err.message || err}`, 'err');
      }
    } finally {
      state.runner.finish();
      hideProgress();
    }
  }

  async function executePanicWorkflow({ deleteAccount = false, password = '', mfaCode = '' } = {}) {
    if (state.runner.running || !state.api) return;

    const doAnonymize = $('panicAnonymize').checked || deleteAccount;
    const doServers = $('panicPurgeServers').checked || deleteAccount;
    const doDms = $('panicPurgeDms').checked || deleteAccount;
    const doReactions = $('panicRemoveReactions').checked || deleteAccount;
    const doUnfriend = $('panicUnfriendAll').checked || deleteAccount;
    const doLeave = $('panicLeaveServers').checked || deleteAccount;
    const doCloseDms = $('panicCloseDms').checked || deleteAccount;
    const delayMs = Math.max(600, Number($('panicDelay').value) || 1200);

    if (!doAnonymize && !doServers && !doDms && !doReactions && !doUnfriend && !doLeave && !doCloseDms && !deleteAccount) {
      addLog('Select at least one Panic Delete option first.', 'warn');
      return;
    }

    const modalTitle = deleteAccount ? 'PANIC DELETE + PERMANENTLY DELETE ACCOUNT?' : 'Run Panic Delete?';
    const modalBody = deleteAccount
      ? 'This will wipe your server messages, DM messages, reactions, friends, servers, DMs, reset your profile, and then PERMANENTLY DELETE your Discord account. This cannot be undone.'
      : 'This will automatically run every selected cleanup action across all servers, DMs, reactions, and friends. You can pause or stop at any time.';

    const ok = await showConfirm(modalTitle, modalBody);
    if (!ok || !state.api || state.runner.running) {
      if (deleteAccount) {
        $('deleteAccountPassword').value = '';
        $('deleteAccountMfa').value = '';
        $('deleteAccountConfirmText').value = '';
        updateDeleteAccountButtonState();
      }
      return;
    }

    let signal;
    try {
      signal = state.runner.start();
    } catch (err) {
      addLog(err.message || String(err), 'warn');
      return;
    }

    showProgress(deleteAccount ? 'Panic Delete + Account Deletion...' : 'Panic Delete Running...', 0);
    addLog(deleteAccount ? 'Starting Panic Delete + Account Deletion...' : 'Starting Panic Delete...', 'warn');

    let totalMsgsDeleted = 0;
    let totalReactionsRemoved = 0;
    let totalUnfriended = 0;
    let totalDmsClosed = 0;
    let totalServersLeft = 0;
    let accountDeleted = false;

    try {
      if (doAnonymize) {
        await state.runner.waitIfPaused();
        updateProgress(0, 0, 'Step 1: Resetting profile...');
        try {
          await anonymizeProfileNow('Deleted Account', true, true, signal);
        } catch (err) {
          if (err && err.name === 'AbortError') throw err;
          if (err && err.status === 401) {
            await handleMidRunUnauthorized();
            throw err;
          }
          addLog(`Profile step warning: ${err.message || err}`, 'warn');
        }
        await state.runner.waitDelay(delayMs);
      }

      if (doServers) {
        await loadGuilds();
        for (let i = 0; i < state.guilds.length; i += 1) {
          const guild = state.guilds[i];
          await state.runner.waitIfPaused();
          updateProgress(i + 1, state.guilds.length, `Purging server ${i + 1}/${state.guilds.length}: ${guild.name}`);
          addLog(`Purging messages in server "${guild.name}"...`, 'info');
          try {
            const res = await purgeBySearch({
              guildId: guild.id,
              label: guild.name,
              delayMs,
              removeReactions: doReactions,
              signal
            });
            totalMsgsDeleted += res.deleted;
            totalReactionsRemoved += res.reactionsRemoved;
          } catch (err) {
            if (err && err.name === 'AbortError') throw err;
            if (err && err.status === 401) throw err;
            addLog(`Skipped server "${guild.name}": ${err.message || err}`, 'warn');
          }
          await state.runner.waitDelay(delayMs);
        }
      }

      if (doDms || doReactions) {
        await loadDMs();
        for (let i = 0; i < state.dms.length; i += 1) {
          const dm = state.dms[i];
          const dmLabel = formatDmLabel(dm);
          await state.runner.waitIfPaused();
          updateProgress(i + 1, state.dms.length, `Cleaning DM ${i + 1}/${state.dms.length}: ${dmLabel}`);

          let dmSearchFailed = false;
          if (doDms) {
            try {
              const res = await purgeBySearch({
                channelId: dm.id,
                label: dmLabel,
                delayMs,
                removeReactions: false,
                signal
              });
              totalMsgsDeleted += res.deleted;
            } catch (err) {
              if (err && err.name === 'AbortError') throw err;
              if (err && err.status === 401) {
                await handleMidRunUnauthorized();
                throw err;
              }
              dmSearchFailed = true;
              addLog(`DM search unavailable for "${dmLabel}", falling back to history scan.`, 'warn');
            }
          }

          if (doReactions || dmSearchFailed) {
            let beforeId = null;
            let pages = 0;
            while (pages < 25) {
              await state.runner.waitIfPaused();
              let batch;
              try {
                batch = await state.api.getChannelMessages(dm.id, beforeId, 100, signal);
              } catch (err) {
                if (err && err.name === 'AbortError') throw err;
                if (err && err.status === 401) {
                  await handleMidRunUnauthorized();
                  throw err;
                }
                break;
              }
              if (!Array.isArray(batch) || batch.length === 0) break;
              pages += 1;
              beforeId = batch[batch.length - 1].id;
              for (const m of batch) {
                if (dmSearchFailed && m.author && m.author.id === state.user.id && !UNDELETABLE_MESSAGE_TYPES.has(m.type)) {
                  try {
                    await state.api.deleteMessage(dm.id, m.id, signal);
                    totalMsgsDeleted += 1;
                  } catch (err) {
                    if (err && err.name === 'AbortError') throw err;
                    if (err && err.status === 401) {
                      await handleMidRunUnauthorized();
                      throw err;
                    }
                  }
                  await state.runner.waitDelay(delayMs);
                } else if (doReactions) {
                  totalReactionsRemoved += await removeOwnReactionsFromMessage(dm.id, m, delayMs, signal);
                }
              }
              if (batch.length < 100) break;
              await state.runner.waitDelay(450);
            }
          }

          await state.runner.waitDelay(Math.max(500, Math.floor(delayMs * 0.7)));
        }
      }

      if (doUnfriend) {
        await loadRelationships();
        const relTargets = state.relationships.filter((r) => r.type === 1 || r.type === 3 || r.type === 4);
        addLog(`Removing ${relTargets.length} friends and pending requests...`, 'info');
        for (let i = 0; i < relTargets.length; i += 1) {
          const rel = relTargets[i];
          await state.runner.waitIfPaused();
          updateProgress(i + 1, relTargets.length, `Unfriending ${i + 1}/${relTargets.length}...`);
          try {
            await state.api.removeRelationship(rel.id, signal);
            totalUnfriended += 1;
            state.relationships = state.relationships.filter((r) => r.id !== rel.id);
            state.selectedRelIds.delete(rel.id);
          } catch (err) {
            if (err && err.name === 'AbortError') throw err;
            if (err && err.status === 401) {
              await handleMidRunUnauthorized();
              throw err;
            }
            if (err && err.status === 404) {
              totalUnfriended += 1;
              state.relationships = state.relationships.filter((r) => r.id !== rel.id);
              state.selectedRelIds.delete(rel.id);
            } else {
              addLog(`Unfriend error (${rel.id}): ${err.message || err}`, 'warn');
            }
          }
          if (i + 1 < relTargets.length) await state.runner.waitDelay(delayMs);
        }
      }

      if (doLeave) {
        await loadGuilds();
        const guildList = [...state.guilds];
        for (let i = 0; i < guildList.length; i += 1) {
          const g = guildList[i];
          await state.runner.waitIfPaused();
          if (g.owner) {
            addLog(`Cannot auto-leave owned server "${g.name}" — transfer or delete it in Discord.`, 'warn');
            continue;
          }
          updateProgress(i + 1, guildList.length, `Leaving server ${i + 1}/${guildList.length}: ${g.name}`);
          try {
            await state.api.leaveGuild(g.id, signal);
            totalServersLeft += 1;
            state.guilds = state.guilds.filter((item) => item.id !== g.id);
            state.guildChannelsCache.delete(g.id);
            addLog(`Left server: ${g.name}`, 'ok');
          } catch (err) {
            if (err && err.name === 'AbortError') throw err;
            if (err && err.status === 401) {
              await handleMidRunUnauthorized();
              throw err;
            }
            addLog(`Could not leave "${g.name}": ${err.message || err}`, 'warn');
          }
          if (i + 1 < guildList.length) await state.runner.waitDelay(delayMs);
        }
      }

      if (doCloseDms) {
        await loadDMs();
        addLog(`Closing ${state.dms.length} DM & Group DM channels...`, 'info');
        const dmList = [...state.dms];
        for (let i = 0; i < dmList.length; i += 1) {
          const dm = dmList[i];
          await state.runner.waitIfPaused();
          updateProgress(i + 1, dmList.length, `Closing DM ${i + 1}/${dmList.length}...`);
          try {
            await state.api.closeDMChannel(dm.id, dm.type === 3, signal);
            totalDmsClosed += 1;
            state.dms = state.dms.filter((d) => d.id !== dm.id);
            state.selectedDmIds.delete(dm.id);
          } catch (err) {
            if (err && err.name === 'AbortError') throw err;
            if (err && err.status === 401) {
              await handleMidRunUnauthorized();
              throw err;
            }
            if (err && err.status === 404) {
              totalDmsClosed += 1;
              state.dms = state.dms.filter((d) => d.id !== dm.id);
              state.selectedDmIds.delete(dm.id);
            } else {
              addLog(`Could not close DM ${dm.id}: ${err.message || err}`, 'warn');
            }
          }
          if (i + 1 < dmList.length) await state.runner.waitDelay(Math.max(500, Math.floor(delayMs * 0.8)));
        }
      }

      if (deleteAccount) {
        await state.runner.waitIfPaused();
        updateProgress(0, 0, 'Final step: Deleting Discord account...');
        try {
          await state.api.deleteAccount(password, mfaCode, signal);
          accountDeleted = true;
          addLog('Discord account deletion request accepted.', 'ok');
        } catch (err) {
          if (err && err.name === 'AbortError') throw err;
          const mfaTicket = err && err.payload && err.payload.mfa && err.payload.mfa.ticket ? err.payload.mfa.ticket : null;
          if (mfaTicket || (err && err.code === 60003)) {
            const freshCode = typeof window !== 'undefined' && window.prompt
              ? window.prompt('Enter a fresh 6-digit Discord 2FA code to complete account deletion:')
              : '';
            if (freshCode && freshCode.trim()) {
              try {
                if (mfaTicket) {
                  const mfaRes = await state.api.finishMfa(mfaTicket, freshCode.trim(), signal);
                  const mfaAuth = mfaRes && mfaRes.token ? mfaRes.token : null;
                  await state.api.deleteAccount(password, '', signal, mfaAuth);
                } else {
                  await state.api.deleteAccount(password, freshCode.trim(), signal);
                }
                accountDeleted = true;
                addLog('Discord account deletion request accepted after 2FA verification.', 'ok');
              } catch (mfaErr) {
                if (mfaErr && mfaErr.status === 401) await handleMidRunUnauthorized();
                addLog(`Account deletion failed after 2FA: ${mfaErr.message || mfaErr}`, 'err');
              }
            } else {
              addLog('Account deletion cancelled: 2FA code was not entered.', 'warn');
            }
          } else {
            if (err && err.status === 401) await handleMidRunUnauthorized();
            addLog(`Account deletion failed: ${err.message || err}`, 'err');
          }
        }
      }

      addLog(
        `Panic summary: ${totalMsgsDeleted} msgs deleted, ${totalReactionsRemoved} reactions removed, ${totalUnfriended} unfriended, ${totalServersLeft} servers left, ${totalDmsClosed} DMs closed${accountDeleted ? ', account deleted' : ''}.`,
        'ok'
      );
    } catch (err) {
      if (err && err.name === 'AbortError') {
        addLog('Panic Delete stopped by user.', 'warn');
      } else {
        addLog(`Panic Delete error: ${err.message || err}`, 'err');
      }
    } finally {
      $('deleteAccountPassword').value = '';
      $('deleteAccountMfa').value = '';
      $('deleteAccountConfirmText').value = '';
      state.runner.finish();
      hideProgress();
      if (accountDeleted) {
        await disconnectAndLock('Account deletion submitted and session token wiped from RAM.');
      } else {
        renderRelationships();
        renderDMs();
        populateDmSelects();
        populateGuildSelects();
      }
    }
  }

  async function reloadAllTargets() {
    state.guildChannelsCache.clear();
    state.guildChannelsInFlight.clear();
    await Promise.all([loadDMs(), loadGuilds()]);
  }

  async function connectManualToken() {
    const raw = $('manualTokenInput').value.trim().replace(/^"|"$/g, '');
    if (!raw) {
      setAuthStatus('Please paste a Discord token first.', 'error');
      return;
    }
    const res = await sendRuntimeMessage({ type: 'SET_TOKEN', token: raw });
    if (!res.ok) {
      setAuthStatus(res.error || 'Invalid token format.', 'error');
      return;
    }
    await connectWithToken(raw);
  }

  function initEventListeners() {
    $('detectTokenBtn').addEventListener('click', () => tryAutoDetect(true));

    $('reloadDiscordBtn').addEventListener('click', async () => {
      setAuthStatus('Opening / refreshing discord.com tab...');
      const res = await sendRuntimeMessage({ type: 'RELOAD_DISCORD_TAB' });
      if (res.ok) {
        setAuthStatus('Discord tab refreshed. Wait 3 seconds for it to load, then click "Detect Token Now".', 'ok');
      } else {
        setAuthStatus(`Could not open Discord tab: ${res.error}`, 'error');
      }
    });

    $('manualConnectBtn').addEventListener('click', connectManualToken);
    $('manualTokenInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        connectManualToken();
      }
    });

    $('lockBtn').addEventListener('click', () => disconnectAndLock());

    document.querySelectorAll('.tab').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    $('pauseBtn').addEventListener('click', () => {
      state.runner.pause();
      $('pauseBtn').classList.add('hidden');
      $('resumeBtn').classList.remove('hidden');
      $('progressDetail').textContent = 'Paused by user.';
      addLog('Operation paused.', 'warn');
    });

    $('resumeBtn').addEventListener('click', () => {
      state.runner.resume();
      $('resumeBtn').classList.add('hidden');
      $('pauseBtn').classList.remove('hidden');
      $('progressDetail').textContent = 'Resuming...';
      addLog('Operation resumed.', 'info');
    });

    $('stopBtn').addEventListener('click', () => {
      state.runner.stop();
      addLog('Stopping operation...', 'warn');
    });

    $('refreshFriendsBtn').addEventListener('click', loadRelationships);
    $('relFilterBar').addEventListener('click', (e) => {
      const pill = e.target.closest('.pill');
      if (!pill) return;
      const nextType = Number(pill.dataset.reltype);
      if (nextType !== state.relFilterType) {
        state.relFilterType = nextType;
        state.selectedRelIds.clear();
        $('relFilterBar').querySelectorAll('.pill').forEach((p) => p.classList.toggle('active', p === pill));
        renderRelationships();
      }
    });
    $('friendsSearch').addEventListener('input', renderRelationships);
    $('friendsSelectAll').addEventListener('click', () => {
      for (const r of getVisibleRelationships()) state.selectedRelIds.add(r.id);
      renderRelationships();
    });
    $('friendsClearSel').addEventListener('click', () => {
      state.selectedRelIds.clear();
      renderRelationships();
    });
    $('unfriendSelectedBtn').addEventListener('click', runMassUnfriend);

    $('refreshDmsBtn').addEventListener('click', loadDMs);
    $('dmFilterBar').addEventListener('click', (e) => {
      const pill = e.target.closest('.pill');
      if (!pill) return;
      const nextType = Number(pill.dataset.dmtype);
      if (nextType !== state.dmFilterType) {
        state.dmFilterType = nextType;
        state.selectedDmIds.clear();
        $('dmFilterBar').querySelectorAll('.pill').forEach((p) => p.classList.toggle('active', p === pill));
        renderDMs();
      }
    });
    $('dmsSearch').addEventListener('input', renderDMs);
    $('dmsSelectAll').addEventListener('click', () => {
      for (const ch of getVisibleDMs()) state.selectedDmIds.add(ch.id);
      renderDMs();
    });
    $('dmsClearSel').addEventListener('click', () => {
      state.selectedDmIds.clear();
      renderDMs();
    });
    $('closeDmsSelectedBtn').addEventListener('click', runMassCloseDMs);

    for (const prefix of ['purge', 'export']) {
      $(`${prefix}TargetType`).addEventListener('change', (e) => {
        const isGuild = e.target.value === 'guild';
        $(`${prefix}DmWrap`).classList.toggle('hidden', isGuild);
        $(`${prefix}GuildWrap`).classList.toggle('hidden', !isGuild);
        $(`${prefix}ChannelWrap`).classList.toggle('hidden', !isGuild);
        if (isGuild && $(`${prefix}GuildSelect`).value) {
          loadChannelsForGuild($(`${prefix}GuildSelect`).value, $(`${prefix}ChannelSelect`));
        }
      });

      $(`${prefix}GuildSelect`).addEventListener('change', (e) => {
        loadChannelsForGuild(e.target.value, $(`${prefix}ChannelSelect`));
      });
    }

    $('refreshTargetsBtn').addEventListener('click', reloadAllTargets);
    $('refreshExportTargetsBtn').addEventListener('click', reloadAllTargets);

    $('startPurgeBtn').addEventListener('click', runPurgeMessages);
    $('startExportBtn').addEventListener('click', runExportMessages);

    $('resetProfileBtn').addEventListener('click', runStandaloneProfileReset);
    $('panicDeleteBtn').addEventListener('click', () => executePanicWorkflow({ deleteAccount: false }));
    $('deleteAccountPassword').addEventListener('input', updateDeleteAccountButtonState);
    $('deleteAccountConfirmText').addEventListener('input', updateDeleteAccountButtonState);
    $('panicDeleteAccountBtn').addEventListener('click', () => {
      const password = $('deleteAccountPassword').value;
      const mfaCode = $('deleteAccountMfa').value;
      if (!password) return;
      executePanicWorkflow({ deleteAccount: true, password, mfaCode });
    });

    $('clearLogBtn').addEventListener('click', () => {
      $('logBox').innerHTML = '';
    });
    $('copyLogBtn').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText($('logBox').innerText);
        addLog('Copied log to clipboard.', 'info');
      } catch {
        addLog('Clipboard copy unavailable.', 'warn');
      }
    });

    $('confirmCancelBtn').addEventListener('click', () => closeConfirm(false));
    $('confirmOkBtn').addEventListener('click', () => closeConfirm(true));
    $('confirmModal').addEventListener('click', (e) => {
      if (e.target === $('confirmModal')) closeConfirm(false);
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !$('confirmModal').classList.contains('hidden')) {
        closeConfirm(false);
      }
    });

    window.addEventListener('beforeunload', (e) => {
      if (state.runner.running) {
        e.preventDefault();
        e.returnValue = '';
      }
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    initEventListeners();
    tryAutoDetect(false);
  });
})();
