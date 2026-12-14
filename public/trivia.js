(() => {
  const $ = selector => document.querySelector(selector);
  const gate = $('#gate');
  const game = $('#game');
  const gateError = $('#gateError');
  const notice = $('#notice');
  const query = new URLSearchParams(location.search);
  let roomState = null;
  let socket = null;
  let timerInterval = null;
  let activeQuestion = -1;

  function showGate(message) {
    gate.classList.remove('hidden');
    game.classList.add('hidden');
    if (message) {
      gateError.textContent = message;
      gateError.hidden = false;
    }
    if (query.get('room')) {
      $('#gateRoomCode').textContent = query.get('room').toUpperCase();
      $('#gateRoomRow').hidden = false;
    }
    setConnection('offline', 'Waiting for WhatsApp link');
  }

  function setConnection(state, label) {
    $('#connectionDot').className = `connection-dot ${state}`;
    $('#connectionLabel').textContent = label;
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

  function button(text, className, action, playerId) {
    const element = document.createElement('button');
    element.type = 'button';
    element.className = className;
    element.textContent = text;
    element.dataset.action = action;
    if (playerId) element.dataset.playerId = playerId;
    return element;
  }

  function renderPlayers(state) {
    const list = $('#players');
    list.replaceChildren();
    $('#playerCount').textContent = `${state.players.length} joined`;
    for (const player of state.players) {
      const row = document.createElement('div');
      row.className = 'player-row';
      const avatar = document.createElement('span');
      avatar.className = 'player-avatar';
      avatar.textContent = player.name.slice(0, 1).toUpperCase();
      const name = document.createElement('span');
      name.className = 'player-name';
      name.textContent = player.name + (player.id === state.playerId ? ' (you)' : '');
      const status = document.createElement('span');
      status.className = player.ready ? 'player-ready' : 'player-label';
      status.textContent = player.isHost ? 'HOST' : player.ready ? 'READY' : 'NOT READY';
      row.append(avatar, name, status);
      if (state.isHost && !player.isHost) {
        const actions = document.createElement('span');
        actions.className = 'player-actions';
        actions.append(
          button('Make host', 'icon-button', 'transfer', player.id),
          button('Remove', 'icon-button remove', 'kick', player.id)
        );
        row.append(actions);
      }
      list.append(row);
    }
  }

  function renderScoreRows(container, players, final = false) {
    container.replaceChildren();
    players.forEach((player, index) => {
      const row = document.createElement('div');
      row.className = final ? 'final-score' : 'score-row';
      const rank = document.createElement('span');
      rank.className = final ? 'final-rank' : 'score-rank';
      rank.textContent = final ? ['🥇', '🥈', '🥉'][index] || String(index + 1) : `#${index + 1}`;
      const name = document.createElement('span');
      name.className = final ? 'final-name' : 'score-name';
      name.textContent = player.name + (player.playerId === roomState.playerId ? ' (you)' : '');
      const stat = document.createElement('span');
      stat.className = final ? 'final-stat' : '';
      stat.textContent = final ? `${player.correctAnswers} correct` : '';
      const score = document.createElement('strong');
      score.className = final ? 'final-points' : 'score-points';
      score.textContent = `${player.score} pts`;
      row.append(rank, name);
      if (final) row.append(stat);
      row.append(score);
      container.append(row);
    });
  }

  function renderRoundResult(result) {
    const box = $('#roundResult');
    if (!result) {
      box.classList.add('hidden');
      box.replaceChildren();
      return;
    }
    box.classList.remove('hidden');
    box.replaceChildren();
    const heading = document.createElement('strong');
    heading.textContent = `Correct answer: ${result.correctAnswer}`;
    box.append(heading);
    for (const player of result.players) {
      const line = document.createElement('p');
      line.textContent = `${player.name}: ${player.selectedIndex === null ? 'No answer' : player.isCorrect ? `Correct (+${player.pointsAwarded})` : 'Not quite'}`;
      box.append(line);
    }
  }

  function renderQuestion(state) {
    if (!state.question) return;
    const question = state.question;
    $('#questionNumber').textContent = `QUESTION ${String(question.index + 1).padStart(2, '0')} / ${state.totalQuestions}`;
    $('#categoryLabel').textContent = state.category;
    $('#questionText').textContent = question.text;
    const answers = $('#answers');
    answers.replaceChildren();
    question.options.forEach((option, index) => {
      const answerButton = document.createElement('button');
      answerButton.type = 'button';
      answerButton.className = 'answer-button';
      answerButton.dataset.action = 'answer';
      answerButton.dataset.index = String(index);
      answerButton.disabled = Boolean(state.answerSubmitted);
      const key = document.createElement('span');
      key.className = 'answer-key';
      key.textContent = String.fromCharCode(65 + index);
      const text = document.createElement('span');
      text.textContent = option;
      answerButton.append(key, text);
      answers.append(answerButton);
    });
    $('#answerFeedback').textContent = state.answerSubmitted
      ? 'Answer locked in. The correct answer appears when the round closes.'
      : 'Choose one answer before the timer reaches zero.';
    renderRoundResult(state.lastRoundResult);
    if (activeQuestion !== question.index) {
      activeQuestion = question.index;
      startTimer(question.deadline, state.settings.secondsPerQuestion);
    }
  }

  function startTimer(deadline, duration) {
    window.clearInterval(timerInterval);
    const update = () => {
      const left = Math.max(0, new Date(deadline).getTime() - Date.now());
      const seconds = Math.ceil(left / 1000);
      $('#timerText').textContent = `${seconds}s`;
      const percent = Math.max(0, Math.min(100, left / (duration * 1000) * 100));
      const bar = $('#timerBar');
      bar.style.width = `${percent}%`;
      bar.style.background = percent < 25 ? 'var(--coral)' : 'var(--cyan)';
    };
    update();
    timerInterval = window.setInterval(update, 250);
  }

  function renderResults(state) {
    const results = state.results || [];
    const winner = results[0];
    $('#winnerTitle').textContent = winner ? `${winner.name} takes the win!` : 'Game complete';
    $('#resultSummary').textContent = `${results.length} ${results.length === 1 ? 'player' : 'players'} · ${state.totalQuestions} questions · ${state.category}`;
    renderScoreRows($('#finalScores'), results, true);
  }

  function render(state) {
    if (state.status === 'cancelled') {
      showGate('This game was cancelled. Ask your group to create a new room.');
      return;
    }
    if (state.status === 'cancelled') {
      showGate('This game was cancelled. Ask your group to create a new room.');
      return;
    }
    roomState = state;
    gate.classList.add('hidden');
    game.classList.remove('hidden');
    $('#roomCode').textContent = state.code;
    $('#lobbyStatus').textContent = state.status.replace(/_/g, ' ').toUpperCase();
    renderPlayers(state);

    const waiting = state.status === 'waiting';
    const preparing = state.status === 'preparing';
    const playing = state.status === 'in_progress';
    const completed = state.status === 'completed';
    $('#waitingPanel').classList.toggle('hidden', !waiting && !preparing);
    $('#playingPanel').classList.toggle('hidden', !playing);
    $('#resultsPanel').classList.toggle('hidden', !completed);
    $('#settingsPanel').classList.toggle('hidden', !state.isHost || preparing);
    $('#readyButton').classList.toggle('hidden', !waiting);
    $('#readyButton').textContent = state.players.find(player => player.id === state.playerId)?.ready ? 'Cancel ready' : 'I’m ready';
    $('#readyHint').textContent = state.isHost
      ? 'Everyone must be ready before you start.'
      : 'The host can start once everyone is ready.';
    $('#startButton').disabled = !waiting || !state.isHost || state.players.length < 2 || state.players.some(player => !player.ready);
    $('#endButton').classList.toggle('hidden', !state.isHost || (!waiting && !preparing));
    $('#endGameButton').classList.toggle('hidden', !state.isHost);
    if (preparing) flash('The host is loading real questions from Open Trivia Database…');
    $('#category').value = state.settings.category;
    $('#difficulty').value = state.settings.difficulty;
    $('#questionCount').value = String(state.settings.questionCount);
    $('#secondsPerQuestion').value = String(state.settings.secondsPerQuestion);
    const ownPlayer = state.players.find(player => player.id === state.playerId);
    if (document.activeElement !== $('#displayName') && ownPlayer && $('#displayName').value !== ownPlayer.name) {
      $('#displayName').value = ownPlayer.name;
    }

    if (playing) {
      renderQuestion(state);
      renderScoreRows($('#liveScores'), state.players);
    } else {
      window.clearInterval(timerInterval);
      activeQuestion = -1;
    }
    if (completed) renderResults(state);
  }

  async function refresh() {
    if (!roomState?.code) return;
    const result = await api(`/api/games/rooms/${encodeURIComponent(roomState.code)}`);
    render(result.room);
  }

  async function post(path, payload) {
    const result = await api(path, { method: 'POST', body: JSON.stringify(payload || {}) });
    if (result.room) render(result.room);
    if (result.announcementSent === false) flash('The game action succeeded, but WhatsApp could not post the group announcement.', true);
    return result;
  }

  function connectSocket() {
    if (!window.io || !roomState) return;
    if (socket) socket.disconnect();
    socket = window.io({ withCredentials: true, reconnection: true, reconnectionAttempts: Infinity });
    socket.on('connect', () => setConnection('online', 'Live connection'));
    socket.on('disconnect', () => setConnection('offline', 'Reconnecting…'));
    socket.on('connect_error', () => setConnection('offline', 'Reconnecting…'));
    socket.on('room:update', render);
    socket.on('session:revoked', () => {
      socket.disconnect();
      showGate('Your access to this game was removed by the host.');
    });
  }

  async function boot() {
    const invitation = query.get('token');
    const roomCode = query.get('room');
    try {
      if (invitation) {
        const result = await api('/api/games/session', {
          method: 'POST',
          body: JSON.stringify({ token: invitation })
        });
        history.replaceState({}, '', `/trivia.html?room=${encodeURIComponent(result.room.code)}`);
        render(result.room);
        if (result.announcementSent === false) flash('You joined, but WhatsApp could not announce it in the group.', true);
        connectSocket();
      } else if (roomCode) {
        const result = await api(`/api/games/rooms/${encodeURIComponent(roomCode)}`);
        render(result.room);
        connectSocket();
      } else {
        showGate();
      }
    } catch (error) {
      if (error.status === 401 || error.status === 403) {
        showGate(error.message);
      } else {
        showGate(error.message || 'This room could not be loaded.');
      }
    }
  }

  $('#readyButton').addEventListener('click', async () => {
    const player = roomState?.players.find(item => item.id === roomState.playerId);
    if (!player) return;
    try {
      await post(`/api/games/rooms/${roomState.code}/ready`, { ready: !player.ready });
    } catch (error) { flash(error.message, true); }
  });

  $('#startButton').addEventListener('click', async () => {
    try {
      await post(`/api/games/rooms/${roomState.code}/start`, {
        settings: {
          category: $('#category').value,
          difficulty: $('#difficulty').value,
          questionCount: Number($('#questionCount').value),
          secondsPerQuestion: Number($('#secondsPerQuestion').value)
        }
      });
    } catch (error) { flash(error.message, true); }
  });

  async function endGame() {
    if (!roomState || !window.confirm(roomState.status === 'waiting' ? 'Cancel this room?' : 'End this game now?')) return;
    try {
      const result = await post(`/api/games/rooms/${roomState.code}/end`);
      if (result.announcementSent === false) flash('The room ended, but WhatsApp could not post the group announcement.', true);
    } catch (error) { flash(error.message, true); }
  }
  $('#endButton').addEventListener('click', endGame);
  $('#endGameButton').addEventListener('click', endGame);

  $('#saveNameButton').addEventListener('click', async () => {
    try {
      await post(`/api/games/rooms/${roomState.code}/display-name`, { displayName: $('#displayName').value });
      flash('Your display name was saved.');
    } catch (error) { flash(error.message, true); }
  });

  document.addEventListener('click', async event => {
    const target = event.target.closest('[data-action]');
    if (!target || !roomState) return;
    const action = target.dataset.action;
    try {
      if (action === 'answer') {
        target.blur();
        await post(`/api/games/rooms/${roomState.code}/answer`, { selectedIndex: Number(target.dataset.index) });
      } else if (action === 'kick') {
        if (window.confirm('Remove this player from the room? They will not be able to rejoin.')) {
          await post(`/api/games/rooms/${roomState.code}/kick`, { playerId: target.dataset.playerId });
        }
      } else if (action === 'transfer') {
        if (window.confirm('Transfer host controls to this player?')) {
          await post(`/api/games/rooms/${roomState.code}/transfer`, { playerId: target.dataset.playerId });
        }
      }
    } catch (error) {
      flash(error.message, true);
      if (action === 'answer') refresh().catch(() => {});
    }
  });

  $('#playAgainInfo').addEventListener('click', () => {
    flash('Run .game trivia in your WhatsApp group to create a fresh room.');
  });

  boot();
})();
