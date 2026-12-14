(() => {
  const $ = selector => document.querySelector(selector);
  const gate = $('#gate');
  const lobby = $('#lobby');
  const gameScreen = $('#gameScreen');
  const gateError = $('#gateError');
  const notice = $('#notice');
  const query = new URLSearchParams(location.search);
  let roomState = null;
  let socket = null;
  let selectedAction = false;
  let progressRequest = 0;
  let loadedProgressFor = null;

  function setConnection(state, label) {
    $('#connectionDot').className = `connection-dot ${state}`;
    $('#connectionLabel').textContent = label;
  }

  function showGate(message) {
    window.JetfightGame?.stop();
    gate.classList.remove('hidden');
    lobby.classList.add('hidden');
    gameScreen.classList.add('hidden');
    gateError.textContent = '';
    gateError.hidden = true;
    if (message) {
      gateError.textContent = message;
      gateError.hidden = false;
    }
    const roomCode = query.get('room');
    if (roomCode) {
      $('#gateRoomCode').textContent = roomCode.toUpperCase();
      $('#gateRoomRow').hidden = false;
    }
    setConnection('offline', 'Waiting for WhatsApp link');
  }

  function flash(message, error = false) {
    notice.textContent = message;
    notice.classList.toggle('error', error);
    notice.hidden = false;
    window.clearTimeout(flash.timeout);
    flash.timeout = window.setTimeout(() => { notice.hidden = true; }, 5000);
  }

  async function api(path, options = {}) {
    const response = await fetch(path, {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(result.error || `Request failed (${response.status}).`);
      error.status = response.status;
      throw error;
    }
    return result;
  }

  function createButton(text, className, action, playerId) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.textContent = text;
    button.dataset.action = action;
    if (playerId) button.dataset.playerId = playerId;
    return button;
  }

  function renderPlayers(state) {
    const list = $('#players');
    list.replaceChildren();
    for (const player of state.players) {
      const row = document.createElement('div');
      row.className = 'player-row';

      const avatar = document.createElement('span');
      avatar.className = `player-avatar character-${player.character.toLowerCase()}`;
      avatar.textContent = { Nova: '✦', Bolt: 'ϟ', Aero: '➤', Pixel: '▦' }[player.character] || '✦';

      const info = document.createElement('span');
      info.className = 'player-info';
      const name = document.createElement('span');
      name.className = 'player-name';
      name.textContent = player.name + (player.id === state.playerId ? ' (you)' : '');
      const character = document.createElement('span');
      character.className = 'player-character';
      character.textContent = player.joined ? player.character : `${player.character} · invite sent`;
      info.append(name, character);

      const status = document.createElement('span');
      status.className = `player-status${player.ready ? ' ready' : ''}`;
      status.textContent = player.isHost ? 'HOST' : player.ready ? 'READY' : player.joined ? 'NOT READY' : 'INVITED';

      row.append(avatar, info, status);
      if (state.isHost && !player.isHost && ['waiting', 'match_ready', 'countdown', 'playing'].includes(state.status)) {
        row.append(createButton('Remove', 'icon-button', 'remove', player.id));
      }
      list.append(row);
    }
  }

  function renderProgress(profile, leaderboard) {
    const level = Math.floor(profile.totalXp / 100) + 1;
    $('#profileLevel').textContent = `LEVEL ${level}`;
    $('#profileXp').textContent = String(profile.totalXp);
    $('#profileWins').textContent = String(profile.wins);
    $('#profileTags').textContent = String(profile.successfulTags);
    $('#profileMatches').textContent = String(profile.matchesPlayed);
    const cosmeticNames = {
      standard: 'Standard suit',
      'nebula-trail': 'Nebula trail · 250 XP',
      'prism-visor': 'Prism visor · 600 XP',
      'solar-flare': 'Solar flare · 1,200 XP'
    };
    const cosmeticSelect = $('#cosmeticSelect');
    cosmeticSelect.replaceChildren(...profile.unlockedCosmetics.map(cosmetic => {
      const option = document.createElement('option');
      option.value = cosmetic;
      option.textContent = cosmeticNames[cosmetic] || cosmetic;
      return option;
    }));
    cosmeticSelect.value = profile.equippedCosmetic;

    const achievementNames = {
      'first-flight': 'First Flight',
      'tag-specialist': 'Tag Specialist',
      'arena-champion': 'Arena Champion'
    };
    const achievements = $('#profileAchievements');
    achievements.replaceChildren(...(profile.achievements.length
      ? profile.achievements.map(id => {
        const badge = document.createElement('span');
        badge.className = 'achievement-badge';
        badge.textContent = achievementNames[id] || id;
        return badge;
      })
      : [document.createTextNode('Complete a match to earn your first achievement.')]));

    const history = $('#profileHistory');
    history.replaceChildren(...(profile.recentMatches.length
      ? profile.recentMatches.slice(0, 5).map(match => {
        const row = document.createElement('div');
        row.className = 'history-row';
        const label = document.createElement('span');
        label.textContent = `${match.roomCode} · ${match.place === 1 ? 'WIN' : `#${match.place}`}`;
        const score = document.createElement('strong');
        score.textContent = `${match.score} tags · +${match.xpEarned} XP`;
        row.append(label, score);
        return row;
      })
      : [document.createTextNode('No completed matches yet.')]));

    const list = $('#groupLeaderboard');
    list.replaceChildren(...(leaderboard.length
      ? leaderboard.map((entry, index) => {
        const row = document.createElement('li');
        const rank = document.createElement('span');
        rank.className = 'leaderboard-rank';
        rank.textContent = `#${index + 1}`;
        const name = document.createElement('span');
        name.className = 'leaderboard-name';
        name.textContent = entry.name;
        const wins = document.createElement('strong');
        wins.textContent = `${entry.wins} W`;
        row.append(rank, name, wins);
        return row;
      })
      : [document.createTextNode('Completed matches will appear here.')]));
  }

  async function loadProgress() {
    if (!roomState?.code || !roomState.playerId) return;
    const requestId = ++progressRequest;
    const code = encodeURIComponent(roomState.code);
    const [profileResult, leaderboardResult] = await Promise.all([
      api(`/api/jetfight/rooms/${code}/profile`),
      api(`/api/jetfight/rooms/${code}/leaderboard`)
    ]);
    if (requestId !== progressRequest || roomState?.code !== decodeURIComponent(code)) return;
    renderProgress(profileResult.profile, leaderboardResult.leaderboard);
    loadedProgressFor = `${roomState.code}:${roomState.playerId}`;
  }

  function renderHostPlayers(state) {
    const container = $('#gameHostPlayers');
    const visible = state.isHost && ['countdown', 'playing'].includes(state.status);
    container.classList.toggle('hidden', !visible);
    container.replaceChildren();
    if (!visible) return;
    const heading = document.createElement('strong');
    heading.textContent = 'HOST: REMOVE PILOT';
    container.append(heading);
    const select = document.createElement('select');
    select.className = 'host-remove-select';
    select.setAttribute('aria-label', 'Pilot to remove');
    for (const player of state.players.filter(entry => !entry.isHost)) {
      const option = document.createElement('option');
      option.value = player.id;
      option.textContent = player.name;
      select.append(option);
    }
    const removeButton = createButton('Remove pilot', 'icon-button', 'remove', select.value);
    removeButton.disabled = !select.value;
    select.addEventListener('change', () => { removeButton.dataset.playerId = select.value; });
    container.append(select, removeButton);
  }

  function render(state) {
    if (state.status === 'cancelled' || state.status === 'expired') {
      showGate(state.status === 'cancelled'
        ? 'This Jetfight room was cancelled. Ask your group to create another room.'
        : 'This Jetfight room has expired. Ask your group to create another room.');
      return;
    }
    roomState = state;
    if (['countdown', 'playing', 'completed'].includes(state.status)) {
      lobby.classList.add('hidden');
      gameScreen.classList.remove('hidden');
      window.JetfightGame?.start(state, state.playerId);
      if (socket) window.JetfightGame?.setSocket(socket);
      $('#gameLeaveButton').disabled = state.status === 'completed';
      $('#replayButton').classList.toggle('hidden', !state.isHost || state.status !== 'completed');
      renderHostPlayers(state);
      if (state.status === 'completed') {
        loadProgress().catch(() => flash('Pilot progression could not be loaded.', true));
      }
      return;
    }
    gameScreen.classList.add('hidden');
    gate.classList.add('hidden');
    lobby.classList.remove('hidden');
    $('#roomCode').textContent = state.code;
    $('#playerCount').textContent = `${state.playerCount} / ${state.maxPlayers}`;
    $('#arenaName').textContent = state.arenaLabel;
    $('#lobbyStatus').textContent = state.status.replace(/_/g, ' ').toUpperCase();
    renderPlayers(state);

    const ownPlayer = state.players.find(player => player.id === state.playerId);
    const ownCosmetic = ownPlayer?.cosmetic || 'standard';
    if (ownPlayer && Array.from($('#cosmeticSelect').options).some(option => option.value === ownCosmetic)) {
      $('#cosmeticSelect').value = ownCosmetic;
    }
    for (const card of document.querySelectorAll('[data-character]')) {
      const selected = ownPlayer?.character === card.dataset.character;
      card.classList.toggle('selected', selected);
      card.setAttribute('aria-pressed', String(selected));
      card.disabled = !state.playerId || state.status !== 'waiting';
    }

    $('#readinessTitle').textContent = ownPlayer?.ready ? 'Ready for launch' : 'Not ready';
    $('#readinessHint').textContent = ownPlayer?.ready
      ? 'You are locked in. You can change this while the lobby is open.'
      : 'Choose a character, then signal your readiness.';
    $('#readinessDot').classList.toggle('ready', Boolean(ownPlayer?.ready));
    $('#readyButton').textContent = ownPlayer?.ready ? 'Cancel ready' : 'Ready up';
    $('#readyButton').classList.toggle('is-ready', Boolean(ownPlayer?.ready));
    $('#readyButton').disabled = !ownPlayer?.joined || state.status !== 'waiting';
    $('#cosmeticSelect').disabled = !ownPlayer?.joined || state.status !== 'waiting';

    $('#hostControls').classList.toggle('hidden', !state.isHost);
    const joinedPlayers = state.players.filter(player => player.joined);
    const allJoinedReady = joinedPlayers.length >= state.minPlayers && joinedPlayers.every(player => player.ready);
    const canStart = ['waiting', 'match_ready'].includes(state.status);
    $('#startButton').disabled = !state.isHost || !canStart || !allJoinedReady;
    $('#startButton').textContent = 'Start match';
    $('#startButton').append(document.createTextNode(' ↗'));
    $('#leaveButton').textContent = state.isHost ? 'Cancel room' : 'Leave lobby';
    $('#leaveButton').disabled = state.status !== 'waiting' && state.status !== 'match_ready';
    $('#matchReadyPanel').classList.toggle('hidden', state.status !== 'match_ready');

    const settings = state.matchSettings || {};
    if (!['settingMaxPlayers', 'settingDuration', 'settingScoreTarget'].includes(document.activeElement?.id)) {
      $('#settingMaxPlayers').value = String(state.maxPlayers);
      $('#settingDuration').value = String(settings.roundDurationSeconds || 120);
      $('#settingScoreTarget').value = String(settings.scoreTarget || 5);
    }
    for (const input of document.querySelectorAll('.match-settings-form select, #saveSettingsButton')) {
      input.disabled = !state.isHost || state.status !== 'waiting';
    }
    if (loadedProgressFor !== `${state.code}:${state.playerId}`) {
      loadProgress().catch(() => {
        flash('Pilot progression could not be loaded.', true);
      });
    }
  }

  async function post(path, payload) {
    const result = await api(path, { method: 'POST', body: JSON.stringify(payload || {}) });
    if (result.room) render(result.room);
    if (result.announcementSent === false) {
      flash('The lobby action succeeded, but WhatsApp could not post the group announcement.', true);
    }
    return result;
  }

  function connectSocket() {
    if (!window.io || !roomState) return;
    if (socket) socket.disconnect();
    socket = window.io('/jetfight', {
      withCredentials: true,
      reconnection: true,
      reconnectionAttempts: Infinity
    });
    window.JetfightGame?.setSocket(socket);
    socket.on('connect', () => {
      setConnection('online', gameScreen.classList.contains('hidden') ? 'Live lobby' : 'Live match');
      window.JetfightGame?.setConnection(true);
    });
    socket.on('disconnect', () => {
      setConnection('offline', 'Reconnecting…');
      window.JetfightGame?.setConnection(false);
    });
    socket.on('connect_error', () => {
      setConnection('offline', 'Reconnecting…');
      window.JetfightGame?.setConnection(false);
    });
    socket.on('jetfight:room:update', render);
    socket.on('jetfight:game:state', snapshot => window.JetfightGame?.receive(snapshot));
    socket.on('jetfight:game:event', event => window.JetfightGame?.handleEvent(event));
    socket.on('jetfight:game:results', result => {
      window.JetfightGame?.showResults(result);
      if (roomState?.code) {
        api(`/api/jetfight/rooms/${encodeURIComponent(roomState.code)}`)
          .then(response => render(response.room))
          .catch(() => flash('Results are visible, but the room status could not be refreshed.', true));
      }
      loadedProgressFor = null;
    });
    socket.on('jetfight:game:unavailable', payload => {
      window.JetfightGame?.showNotice(payload?.error || 'Live match state is unavailable.', true);
    });
    socket.on('jetfight:game:cancelled', payload => {
      showGate(payload?.reason === 'host-left'
        ? 'The host left and cancelled the match.'
        : 'This match was cancelled.');
    });
    socket.on('jetfight:session:revoked', () => {
      socket.disconnect();
      showGate('Your access to this Jetfight room was removed or revoked.');
    });
  }

  async function boot() {
    const roomCode = query.get('room');
    const invitationState = query.get('invite');
    if (invitationState) {
      showGate(invitationState === 'invalid'
        ? 'This private link is invalid, expired, or already used. Request a fresh link in WhatsApp.'
        : 'Jetfight could not validate this link right now. Please try again later.');
      return;
    }
    try {
      if (roomCode) {
        const result = await api(`/api/jetfight/rooms/${encodeURIComponent(roomCode)}`);
        render(result.room);
        connectSocket();
      } else {
        showGate();
      }
    } catch (error) {
      if (error.status === 401 || error.status === 403 || error.status === 410) {
        showGate(error.message);
      } else {
        showGate(error.message || 'This Jetfight room could not be loaded.');
      }
    }
  }

  $('#readyButton').addEventListener('click', async () => {
    const ownPlayer = roomState?.players.find(player => player.id === roomState.playerId);
    if (!ownPlayer) return;
    try {
      await post(`/api/jetfight/rooms/${roomState.code}/ready`, { ready: !ownPlayer.ready });
    } catch (error) {
      flash(error.message, true);
    }
  });

  $('#startButton').addEventListener('click', async () => {
    if (!roomState || !window.confirm('Start the match? Ready pilots will enter a three-second countdown.')) return;
    try {
      await post(`/api/jetfight/rooms/${roomState.code}/start`);
    } catch (error) {
      flash(error.message, true);
    }
  });

  $('#saveSettingsButton').addEventListener('click', async () => {
    if (!roomState) return;
    const settings = {
      maxPlayers: Number($('#settingMaxPlayers').value),
      roundDurationSeconds: Number($('#settingDuration').value),
      scoreTarget: Number($('#settingScoreTarget').value)
    };
    try {
      await post(`/api/jetfight/rooms/${roomState.code}/settings`, settings);
      flash('Match settings saved.');
    } catch (error) {
      flash(error.message, true);
    }
  });

  $('#replayButton').addEventListener('click', async () => {
    if (!roomState || !roomState.isHost) return;
    try {
      const result = await post(`/api/jetfight/rooms/${roomState.code}/replay`);
      if (result.announcementSent === false) {
        flash('Another round is open, but WhatsApp could not announce it.', true);
      }
    } catch (error) {
      flash(error.message, true);
    }
  });

  $('#leaveButton').addEventListener('click', async () => {
    if (!roomState || !window.confirm(roomState.isHost
      ? 'Cancel this Jetfight room for everyone?'
      : 'Leave this Jetfight lobby?')) return;
    try {
      const result = await post(`/api/jetfight/rooms/${roomState.code}/leave`);
      if (socket) socket.disconnect();
      showGate(result.roomCancelled
        ? (result.announcementSent
          ? 'You cancelled the Jetfight room. Your WhatsApp group has been notified.'
          : 'You cancelled the room, but WhatsApp could not post the group announcement.')
        : 'You left the lobby. Run the Jetfight join command in WhatsApp if you want to rejoin.');
    } catch (error) {
      flash(error.message, true);
    }
  });

  $('#characters').addEventListener('click', async event => {
    const card = event.target.closest('[data-character]');
    if (!card || !roomState || card.disabled) return;
    if (selectedAction) return;
    selectedAction = true;
    try {
      await post(`/api/jetfight/rooms/${roomState.code}/character`, {
        character: card.dataset.character
      });
    } catch (error) {
      flash(error.message, true);
    } finally {
      selectedAction = false;
    }
  });

  $('#cosmeticSelect').addEventListener('change', async event => {
    if (!roomState || !event.target.value) return;
    try {
      await post(`/api/jetfight/rooms/${roomState.code}/cosmetic`, {
        cosmetic: event.target.value
      });
    } catch (error) {
      flash(error.message, true);
      const ownPlayer = roomState.players.find(player => player.id === roomState.playerId);
      if (ownPlayer) event.target.value = ownPlayer.cosmetic || 'standard';
    }
  });

  document.addEventListener('click', async event => {
    const target = event.target.closest('[data-action="remove"]');
    if (!target || !roomState || !roomState.isHost) return;
    if (!window.confirm('Remove this pilot? Their current session and invitation will be revoked.')) return;
    try {
      await post(`/api/jetfight/rooms/${roomState.code}/remove`, {
        playerId: target.dataset.playerId
      });
    } catch (error) {
      flash(error.message, true);
    }
  });

  $('#gameLeaveButton').addEventListener('click', async () => {
    if (!roomState || !window.confirm(roomState.isHost
      ? 'Leave and cancel this match for everyone?'
      : 'Leave this match? Your pilot will forfeit the round.')) return;
    try {
      const result = await post(`/api/jetfight/rooms/${roomState.code}/leave`);
      if (socket) socket.disconnect();
      window.JetfightGame?.stop();
      showGate(result.roomCancelled
        ? 'You cancelled the Jetfight match for everyone.'
        : 'You left the match.');
    } catch (error) {
      window.JetfightGame?.showNotice(error.message, true);
    }
  });

  boot();
})();
