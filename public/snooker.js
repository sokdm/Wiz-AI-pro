(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const query = new URLSearchParams(location.search);
  const roomCode = (query.get('room') || '').toUpperCase();
  const COLOR_HEX = { white: 0xf4f1e5, red: 0xc92e32, yellow: 0xf2d342, green: 0x27a657, brown: 0x74421f, blue: 0x3677d0, pink: 0xe981a6, black: 0x171b1a };
  const COLOR_CSS = { white: '#f4f1e5', red: '#c92e32', yellow: '#f2d342', green: '#27a657', brown: '#74421f', blue: '#3677d0', pink: '#e981a6', black: '#171b1a' };
  let room = null;
  let socket = null;
  let game = null;
  let localPlayer = false;
  let pendingShot = false;
  let aimAngle = Math.PI;
  let aimDrag = null;
  let power = 0.45;
  let spin = { x: 0, y: 0 };
  let cuePreview = null;
  let trajectory = null;
  let audio = null;
  let tableApp = null;
  let experienceActive = false;
  let toastTimer = null;
  let shotCountdown = null;
  let previousTurn = null;

  function api(path, options = {}) {
    return fetch(path, {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options
    }).then(async response => {
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        const error = new Error(result.error || `Request failed (${response.status}).`);
        error.status = response.status;
        throw error;
      }
      return result;
    });
  }

  function toast(message) {
    const node = $('toast');
    node.textContent = message;
    node.classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.remove('visible'), 2800);
  }

  function connection(state, label) {
    const node = $('connection');
    node.className = `connection ${state}`;
    node.lastChild.textContent = ` ${label}`;
  }

  async function loadDirectory() {
    if (experienceActive) leaveExperience();
    $('directory').hidden = false;
    $('roomShell').hidden = true;
    const message = query.get('invite') === 'invalid'
      ? 'That invitation is invalid, expired or already used. Ask the sender for a fresh link.'
      : query.get('invite') === 'unavailable' ? 'The invitation service is temporarily unavailable. Try the link again.'
        : query.get('stopped') === '1' ? 'This Snooker room was stopped by the host or a group admin.'
          : roomCode ? `Room ${roomCode} is listed below. In its WhatsApp group, run .game snooker join ${roomCode} to play or .game snooker watch ${roomCode} to watch, then open the private link WIZ sends you.` : '';
    $('directoryMessage').textContent = message;
    await refreshPublicRooms();
  }

  async function refreshPublicRooms() {
    const list = $('publicRooms');
    list.innerHTML = '<div class="empty-room">Checking for open tables…</div>';
    try {
      const result = await api('/api/snooker/public');
      list.replaceChildren();
      if (!result.rooms.length) {
        list.innerHTML = '<div class="empty-room">No public tables are open right now. Create one with <code>.game snooker</code>.</div>';
        return;
      }
      for (const item of result.rooms) {
        const card = document.createElement('article');
        card.className = 'public-room';
        const top = document.createElement('div');
        top.className = 'public-room-top';
        const state = document.createElement('span');
        state.textContent = item.status === 'playing' ? `FRAME ${item.frameNo || 1}` : 'WAITING';
        const code = document.createElement('strong');
        code.textContent = item.code;
        top.append(state, code);
        const players = document.createElement('p');
        players.textContent = item.players.map(entry => entry.name).join('  ·  ') || 'Seats open';
        const help = document.createElement('small');
        help.textContent = `Play: .game snooker join ${item.code}  ·  Watch: .game snooker watch ${item.code}. Run the command in this room’s WhatsApp group; WIZ will DM your private link.`;
        card.append(top, players, help);
        list.append(card);
      }
    } catch (error) {
      list.innerHTML = '<div class="empty-room">Public rooms are temporarily unavailable.</div>';
    }
  }

  async function enterRoom() {
    const invitationToken = query.get('token');
    if (invitationToken) {
      $('directory').hidden = true;
      $('joiningScreen').hidden = false;
      $('joinTitle').textContent = 'Opening invitation…';
      $('joinMessage').textContent = 'Validating your private link with WIZ SNOOKER.';
    }
    try {
      if (invitationToken) $('joinMessage').textContent = 'Validating invitation and confirming your player seat…';
      const result = invitationToken
        ? await api('/api/snooker/session', {
          method: 'POST',
          body: JSON.stringify({ token: invitationToken })
        })
        : roomCode
          ? await api(`/api/snooker/rooms/${encodeURIComponent(roomCode)}`)
          : null;
      if (!result) return loadDirectory();
      if (invitationToken) {
        $('joinTitle').textContent = 'Joining Snooker room…';
        $('joinMessage').textContent = `WIZ confirmed your seat in room ${result.room.code}. Loading the lobby…`;
      }
      $('directory').hidden = true;
      $('joiningScreen').hidden = true;
      $('roomShell').hidden = false;
      room = result.room;
      history.replaceState(null, '', `/snooker.html?room=${encodeURIComponent(room.code)}`);
      renderRoom(room);
      connectSocket();
      loadProfile().catch(() => {});
    } catch (error) {
      if (invitationToken) {
        const category = error.status === 410 ? 'expired'
          : error.status === 404 ? 'invalid'
            : error.status === 409 ? 'used' : error.status == null || error.status >= 500 ? 'unavailable' : 'invalid';
        history.replaceState(null, '', `/snooker.html?invite=${category}`);
        $('joiningScreen').hidden = true;
      }
      await loadDirectory();
      $('directoryMessage').textContent = error.status === 410 ? 'This invitation expired or the room is no longer available. Ask for a fresh link.'
        : error.status === 409 ? 'This invitation was already used. Run the join command again to get a fresh link.'
          : error.status === 404 || error.status === 400 ? 'This invitation link is invalid. Run the join command again to get a fresh link.'
            : error.status == null || error.status >= 500 ? 'WIZ could not validate the invitation right now. Check your connection and try again shortly.'
              : error.message;
    }
  }

  function connectSocket() {
    if (!window.io) {
      connection('offline', 'Live connection unavailable');
      return;
    }
    socket = window.io('/snooker', { transports: ['websocket', 'polling'], reconnection: true, reconnectionDelayMax: 5000 });
    socket.on('connect', () => connection('online', 'Live table'));
    socket.on('disconnect', () => connection('offline', 'Reconnecting…'));
    socket.on('connect_error', () => {
      connection('offline', 'Reconnect pending');
      if (room) {
        $('notice').textContent = 'Room loaded, but the live connection failed. Check your connection and reload to reconnect.';
        $('notice').hidden = false;
      }
    });
    socket.on('snooker:room:update', state => {
      if (state.status === 'cancelled') {
        socket.disconnect();
        history.replaceState(null, '', '/snooker.html?stopped=1');
        return loadDirectory();
      }
      const wasPlaying = room?.status === 'playing';
      room = state;
      renderRoom(state);
      if (!wasPlaying && state.status === 'playing') beginTableExperience();
    });
    socket.on('snooker:room:joined', details => {
      const notice = $('notice');
      notice.textContent = details.role === 'player'
        ? `Successfully joined room ${details.code}. ${details.playerCount}/2 players seated. Host: ${details.hostName}.`
        : `Connected to room ${details.code} as a spectator. Host: ${details.hostName}.`;
      notice.hidden = false;
    });
    socket.on('snooker:match:start', payload => {
      beginTableExperience();
      const ends = Date.now() + (Number(payload?.countdownMs) || 3000);
      clearInterval(shotCountdown);
      sound('countdown');
      shotCountdown = setInterval(() => {
        const seconds = Math.max(0, Math.ceil((ends - Date.now()) / 1000));
        if (seconds === 2 || seconds === 1) sound('countdown');
        $('lastEvent').textContent = seconds ? `Break-off in ${seconds}…` : 'Break off — play away';
        if (!seconds) clearInterval(shotCountdown);
      }, 150);
    });
    socket.on('snooker:shot:result', result => {
      if (result.trajectory?.length) {
        trajectory = { frames: result.trajectory, startedAt: performance.now(), duration: Math.max(700, Number(result.elapsed || 0) * 1000) };
        tableApp?.scene?.getScene('SnookerTable')?.animateTrajectory(trajectory);
      }
      playShotSounds(result);
      for (const event of result.events || []) {
        if (event.type === 'foul') toast(`Foul · ${event.penalty} penalty points`);
        if (event.type === 'score') toast(`${event.points} point${event.points === 1 ? '' : 's'} · break ${event.break}`);
        if (event.type === 'frame-over' || event.type === 'match-over') toast(`${room?.players?.[event.winner]?.name || 'Player'} wins`);
      }
    });
    socket.on('snooker:frame:start', () => toast('New frame — good luck.'));
    socket.on('snooker:spectators:update', data => { if (room) room.spectatorCount = data.count; renderSpectatorCount(); });
    socket.on('snooker:chat:event', event => appendChat(event));
    socket.on('snooker:unavailable', event => toast(event?.error || 'This table is unavailable.'));
    socket.on('snooker:error', event => toast(event?.error || 'The table rejected that action.'));
    socket.on('snooker:session:revoked', () => loadDirectory());
  }

  function renderRoom(state) {
    if (state.status === 'waiting' && experienceActive) leaveExperience();
    $('roomCode').textContent = state.code;
    $('roleBadge').textContent = state.role === 'spectator' ? 'SPECTATOR · READ ONLY' : 'PLAYER';
    $('spectatorCount').textContent = `${state.spectatorCount || 0} watching`;
    $('lobbyPanel').hidden = state.status !== 'waiting';
    $('gamePanel').hidden = !['playing', 'completed'].includes(state.status);
    $('lobbyPlayers').replaceChildren();
    for (let seat = 0; seat < 2; seat++) {
      const player = state.players[seat];
      const card = document.createElement('div');
      card.className = 'seat';
      const top = document.createElement('div'); top.className = 'seat-top';
      const seatLabel = document.createElement('span'); seatLabel.textContent = seat === 0 ? 'PLAYER ONE' : 'PLAYER TWO';
      const status = document.createElement('span'); status.textContent = player ? (player.ready ? 'READY' : 'SEATED') : 'OPEN SEAT';
      top.append(seatLabel, status);
      const name = document.createElement('div'); name.className = 'seat-name';
      const ball = document.createElement('i'); ball.className = `avatar-ball ${player?.avatar || 'cue-01'}`;
      const text = document.createElement('span'); text.textContent = player?.name || 'Waiting for a player';
      name.append(ball, text);
      const ready = document.createElement('div'); ready.className = `ready-status${player?.ready ? ' ready' : ''}`;
      ready.textContent = player?.ready ? 'Ready at the table' : 'Not ready';
      card.append(top, name, ready);
      $('lobbyPlayers').append(card);
    }
    localPlayer = state.role === 'player';
    const me = state.players.find(player => player.isYou);
    $('lobbyControls').hidden = !localPlayer;
    $('readyButton').hidden = !localPlayer;
    $('readyButton').textContent = me?.ready ? 'Cancel ready' : 'I’m ready';
    $('readyButton').classList.toggle('is-ready', Boolean(me?.ready));
    $('readyButton').disabled = !localPlayer || state.status !== 'waiting';
    $('startButton').hidden = !localPlayer;
    $('startButton').textContent = state.isHost ? 'Start match' : 'Start when ready';
    $('startButton').disabled = state.players.length !== 2 || !state.players.every(player => player.ready);
    $('leaveButton').hidden = false;
    $('leaveButton').textContent = state.role === 'spectator' ? 'Leave gallery' : state.status === 'completed' ? 'Back to room list' : 'Leave room';
    $('bestOf').value = String(state.bestOf || 3);
    $('visibility').value = state.visibility;
    $('spectatorChatSetting').checked = Boolean(state.spectatorChat);
    $('chatPermission').textContent = state.role === 'spectator' && !state.spectatorChat ? 'Reactions only' : 'Players & spectators';
    $('chatForm').hidden = state.role === 'spectator' && !state.spectatorChat;
    $('chatMessages').hidden = state.role === 'spectator' && !state.spectatorChat;
    $('readyButton').hidden = !localPlayer;

    if (state.status === 'playing' || state.status === 'completed') {
      game = state.game;
      if (!tableApp) createTable();
      renderGame(state);
      beginTableExperience();
    }
  }

  function renderGame(state) {
    const current = state.game;
    if (!current) return;
    game = current;
    $('frameLabel').textContent = `FRAME ${current.frameNo}`;
    $('onLabel').textContent = current.tiedBlack ? 'BLACK DECIDER' : current.on === 'color' ? 'COLOUR' : current.on.toUpperCase();
    $('redCount').textContent = current.redsRemaining ? `${current.redsRemaining} red${current.redsRemaining === 1 ? '' : 's'}` : 'Colours';
    $('currentBreak').textContent = state.players[current.currentPlayer]?.currentBreak || 0;
    $('lastEvent').textContent = current.lastEvent || 'Play your shot';
    $('gamePlayers').replaceChildren();
    state.players.forEach((player, index) => {
      const card = document.createElement('div');
      card.className = `score-player${index === current.currentPlayer ? ' active' : ''}`;
      const name = document.createElement('strong'); name.textContent = player.name;
      const score = document.createElement('b'); score.textContent = current.frameScores[index] || 0;
      const meta = document.createElement('small'); meta.textContent = `${player.framesWon || 0} frames · match ${current.matchPoints?.[index] || 0} pts · high break ${player.highestBreak || 0}`;
      card.append(name, score, meta);
      $('gamePlayers').append(card);
    });
    const currentPlayer = state.players[current.currentPlayer];
    const breakOffWait = new Date(current.breakOffEndsAt || 0).getTime() - Date.now();
    const mayShoot = localPlayer && currentPlayer?.isYou && current.phase === 'ready' && breakOffWait <= 0 && !pendingShot && state.status === 'playing';
    $('turnPill').textContent = breakOffWait > 0 ? `BREAK IN ${Math.ceil(breakOffWait / 1000)}` : mayShoot ? 'YOUR TURN' : state.role === 'spectator' ? 'LIVE MATCH' : `${currentPlayer?.name || 'PLAYER'} TO PLAY`;
    $('turnPill').style.color = mayShoot ? 'var(--gold-bright)' : '';
    if (previousTurn !== null && previousTurn !== current.currentPlayer && current.phase === 'ready') sound('turn');
    previousTurn = current.currentPlayer;
    $('shootButton').disabled = !mayShoot;
    $('shootButton').textContent = current.ballInHand && mayShoot ? 'Place & strike' : 'Strike';
    $('tableHint').textContent = state.role === 'spectator'
      ? 'SPECTATING · player controls disabled'
      : current.ballInHand ? 'Tap inside the baulk D to place the cue ball, then drag back to strike' : mayShoot ? 'Drag back from the cue ball to aim and set power' : 'Waiting for the table to open';
    $('tableFrame')?.classList.toggle('is-spectator', state.role === 'spectator');
    $('colorControl').hidden = !(current.on === 'color' && current.redsRemaining > 0 && mayShoot);
    $('nextFrameButton').hidden = current.phase !== 'frame-over' || !localPlayer;
    $('rematchButton').hidden = state.status !== 'completed' || !localPlayer;
    if (state.status === 'completed') $('lastEvent').textContent = `${state.players[current.currentPlayer]?.name || 'Player'} wins the match`;
    if (current.balls) tableApp?.scene?.getScene('SnookerTable')?.setState(current);
    if (breakOffWait > 0) setTimeout(() => { if (room?.status === 'playing') renderGame(room); }, Math.min(1000, breakOffWait));
    renderSpectatorCount();
  }

  function renderSpectatorCount() { $('spectatorCount').textContent = `${room?.spectatorCount || 0} watching`; }

  function createTable() {
    if (!window.Phaser || tableApp) return;
    class SnookerTable extends Phaser.Scene {
      constructor() { super('SnookerTable'); this.ballSprites = new Map(); this.aimGraphics = null; this.shotTrace = null; this.currentGame = null; this.localCue = null; }
      create() {
        this.createTextures();
        this.add.image(500, 250, 'snooker-cloth').setDepth(0);
        this.aimGraphics = this.add.graphics().setDepth(4);
        this.shotTrace = this.add.graphics().setDepth(3);
        this.input.on('pointermove', pointer => this.pointerMove(pointer));
        this.input.on('pointerdown', pointer => this.pointerDown(pointer));
        this.input.on('pointerup', pointer => this.pointerUp(pointer));
        this.scale.on('resize', () => this.drawAim());
        if (game) this.setState(game);
      }
      createTextures() {
        const table = this.textures.createCanvas('snooker-cloth', 1000, 500);
        const ctx = table.getContext();
        ctx.clearRect(0, 0, 1000, 500);
        ctx.fillStyle = '#0c442d'; ctx.fillRect(0, 0, 1000, 500);
        const cloth = ctx.createRadialGradient(500, 245, 50, 500, 250, 590);
        cloth.addColorStop(0, '#1d724a'); cloth.addColorStop(.65, '#145b39'); cloth.addColorStop(1, '#0c482f');
        ctx.fillStyle = cloth; ctx.fillRect(42, 42, 916, 416);
        ctx.save(); ctx.beginPath(); ctx.rect(42, 42, 916, 416); ctx.clip();
        for (let i = 0; i < 3400; i++) {
          const x = (i * 7919) % 916 + 42; const y = (i * 1543) % 416 + 42;
          ctx.fillStyle = i % 3 === 0 ? 'rgba(220,255,223,.022)' : 'rgba(2,20,11,.022)';
          ctx.fillRect(x, y, 1.2, 1.2);
        }
        ctx.restore();
        ctx.strokeStyle = 'rgba(231,215,158,.62)'; ctx.lineWidth = 1.4;
        ctx.beginPath(); ctx.moveTo(200, 42); ctx.lineTo(200, 458); ctx.stroke();
        ctx.beginPath(); ctx.arc(200, 250, 72, -Math.PI / 2, Math.PI / 2); ctx.stroke();
        for (const x of [200, 500, 700, 855]) {
          ctx.fillStyle = 'rgba(255,255,235,.2)'; ctx.beginPath(); ctx.arc(x, x === 500 ? 250 : 250, 2, 0, Math.PI * 2); ctx.fill();
        }
        for (const pocket of [[35,35],[500,35],[965,35],[35,465],[500,465],[965,465]]) {
          const gradient = ctx.createRadialGradient(pocket[0], pocket[1], 1, pocket[0], pocket[1], 24);
          gradient.addColorStop(0, '#020604'); gradient.addColorStop(.72, '#07110b'); gradient.addColorStop(1, 'rgba(3,10,6,.35)');
          ctx.fillStyle = gradient; ctx.beginPath(); ctx.arc(pocket[0], pocket[1], 24, 0, Math.PI * 2); ctx.fill();
          ctx.strokeStyle = 'rgba(214,176,102,.48)'; ctx.lineWidth = 2; ctx.stroke();
        }
        for (const [x,y] of [[200,175],[200,325],[200,250],[500,250],[700,250],[855,250]]) {
          ctx.fillStyle = 'rgba(241,217,143,.18)'; ctx.beginPath(); ctx.arc(x,y,2.4,0,Math.PI*2); ctx.fill();
        }
        table.refresh();
        const colors = Object.entries(COLOR_HEX);
        for (const [name, color] of colors) {
          const texture = this.textures.createCanvas(`ball-${name}`, 48, 48);
          const ballCtx = texture.getContext();
          const gradient = ballCtx.createRadialGradient(15, 12, 2, 24, 24, 22);
          const base = COLOR_CSS[name];
          gradient.addColorStop(0, '#fff'); gradient.addColorStop(.16, name === 'white' ? '#fffef1' : this.lighten(base, .42));
          gradient.addColorStop(.55, base); gradient.addColorStop(1, this.darken(base, .55));
          ballCtx.fillStyle = gradient; ballCtx.beginPath(); ballCtx.arc(24,24,20.5,0,Math.PI*2); ballCtx.fill();
          ballCtx.strokeStyle = 'rgba(255,255,255,.42)'; ballCtx.lineWidth = 1; ballCtx.stroke();
          ballCtx.fillStyle = 'rgba(255,255,255,.54)'; ballCtx.beginPath(); ballCtx.ellipse(16,13,5,2.8,-.6,0,Math.PI*2); ballCtx.fill();
          texture.refresh();
        }
      }
      lighten(hex, amount) { return this.tint(hex, amount); }
      darken(hex, amount) { return this.tint(hex, -amount); }
      tint(hex, amount) {
        const number = parseInt(hex.slice(1), 16);
        const channels = [number >> 16, number >> 8 & 255, number & 255].map(channel => Math.max(0, Math.min(255, Math.round(channel + (amount > 0 ? 255 - channel : channel) * amount))));
        return `rgb(${channels.join(',')})`;
      }
      worldPoint(pointer) { return this.cameras.main.getWorldPoint(pointer.x, pointer.y); }
      cueBall() { return this.currentGame?.balls?.find(ball => ball.id === 'cue' && !ball.potted); }
      canAim() { return localPlayer && room?.role === 'player' && game?.phase === 'ready' && game.currentPlayer === room.players.findIndex(player => player.isYou) && !pendingShot; }
      pointerDown(pointer) {
        if (!this.canAim()) return;
        const point = this.worldPoint(pointer);
        const cue = this.cueBall();
        if (!cue) return;
        if (game.ballInHand && Math.hypot(point.x - cue.x, point.y - cue.y) > 26) {
          if (point.x <= 200 && Math.hypot(point.x - 200, point.y - 250) <= 72 && !game.balls.some(ball => !ball.potted && ball.id !== 'cue' && Math.hypot(point.x - ball.x, point.y - ball.y) < 22)) {
            cuePreview = { x: point.x, y: point.y };
            this.drawAim();
          }
        }
        aimDrag = { x: point.x, y: point.y, startedAt: performance.now(), moved: false };
        this.input.setDefaultCursor('grabbing');
      }
      pointerMove(pointer) {
        if (!this.canAim()) return;
        const point = this.worldPoint(pointer);
        const cue = cuePreview || this.cueBall();
        if (!cue) return;
        if (aimDrag) {
          const dx = point.x - aimDrag.x; const dy = point.y - aimDrag.y;
          aimDrag.moved = aimDrag.moved || Math.hypot(dx,dy) > 8;
          if (aimDrag.moved) {
            aimAngle = Math.atan2(cue.y - point.y, cue.x - point.x);
            power = Math.max(.08, Math.min(1, Math.hypot(dx,dy) / 210));
            $('powerSlider').value = String(Math.round(power * 100));
            updatePower();
          } else aimAngle = Math.atan2(point.y - cue.y, point.x - cue.x);
        } else {
          aimAngle = Math.atan2(point.y - cue.y, point.x - cue.x);
        }
        this.drawAim();
      }
      pointerUp(pointer) {
        if (!aimDrag) return;
        const moved = aimDrag.moved;
        aimDrag = null;
        this.input.setDefaultCursor('default');
        const point = this.worldPoint(pointer);
        const cue = cuePreview || this.cueBall();
        if (!cue) return;
        if (!moved) aimAngle = Math.atan2(point.y - cue.y, point.x - cue.x);
        this.drawAim();
        if (moved) fireShot();
      }
      drawAim() {
        if (!this.aimGraphics) return;
        const g = this.aimGraphics; g.clear();
        if (!this.canAim()) return;
        const cue = cuePreview || this.cueBall();
        if (!cue) return;
        const direction = { x: Math.cos(aimAngle), y: Math.sin(aimAngle) };
        const guideEnd = { x: cue.x + direction.x * 220, y: cue.y + direction.y * 220 };
        g.lineStyle(1, 0xf4e8c6, .35); g.lineBetween(cue.x, cue.y, guideEnd.x, guideEnd.y);
        const cueEndX = cue.x - direction.x * (30 + power * 85);
        const cueEndY = cue.y - direction.y * (30 + power * 85);
        g.lineStyle(4, 0xb98d50, .95); g.lineBetween(cueEndX, cueEndY, cue.x - direction.x * 14, cue.y - direction.y * 14);
        g.lineStyle(1, 0xf6e4b4, .75); g.lineBetween(cueEndX, cueEndY, cueEndX + direction.y * 3, cueEndY - direction.x * 3);
        if (cuePreview) { g.lineStyle(1, 0xd6b66e, .8); g.strokeCircle(cue.x, cue.y, 14); }
      }
      setState(next) {
        if (!next?.balls) return;
        this.currentGame = next;
        if (!this.sys.isActive() || !this.textures.exists('ball-white')) return;
        const showTrajectory = trajectory && performance.now() < trajectory.startedAt + trajectory.duration;
        for (const ball of next.balls) {
          let sprite = this.ballSprites.get(ball.id);
          if (!sprite) {
            sprite = this.add.image(ball.x, ball.y, `ball-${ball.color}`).setDisplaySize(22,22).setDepth(2);
            sprite.setShadow?.(1, 2, 0x000000, .35, true, 1, 1);
            this.ballSprites.set(ball.id, sprite);
          }
          if (!showTrajectory) sprite.setPosition(ball.x, ball.y);
          sprite.setVisible(!ball.potted || showTrajectory);
          if (ball.potted && showTrajectory && trajectory?.frames?.length) sprite.setVisible(true);
        }
        if (!showTrajectory) { trajectory = null; cuePreview = null; }
        this.drawAim();
      }
      animateTrajectory(next) {
        trajectory = next;
        const scene = this;
        function step() {
          if (!trajectory || !scene.sys?.isActive()) return;
          const data = trajectory;
          const elapsed = performance.now() - data.startedAt;
          const frames = data.frames;
          const duration = data.duration;
          const ratio = Math.min(1, elapsed / duration);
          const scaled = ratio * Math.max(0, frames.length - 1);
          const index = Math.floor(scaled);
          const mix = scaled - index;
          const before = frames[index] || frames[frames.length - 1];
          const after = frames[Math.min(index + 1, frames.length - 1)] || before;
          for (const a of before) {
            const b = after.find(entry => entry.id === a.id) || a;
            const sprite = scene.ballSprites.get(a.id);
            if (!sprite) continue;
            sprite.setPosition(a.x + (b.x - a.x) * mix, a.y + (b.y - a.y) * mix);
            sprite.setVisible(!a.potted && (!b.potted || mix < .35));
          }
          if (ratio >= 1) {
            trajectory = null;
            if (game?.balls) scene.setState(game);
            return;
          }
          requestAnimationFrame(step);
        }
        requestAnimationFrame(step);
      }
    }
    tableApp = new Phaser.Game({
      type: Phaser.AUTO, parent: 'gameCanvas', width: 1000, height: 500,
      transparent: true, backgroundColor: 'rgba(0,0,0,0)',
      scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH, width: 1000, height: 500 },
      render: { antialias: true, roundPixels: false, powerPreference: 'high-performance' },
      scene: [SnookerTable]
    });
    tableApp.events.once('ready', () => { if (game) tableApp.scene.getScene('SnookerTable').setState(game); });
  }

  function updatePower() {
    power = Math.max(.08, Math.min(1, Number($('powerSlider').value) / 100));
    $('powerFill').style.width = `${Math.round(power * 100)}%`;
    $('powerValue').textContent = `${Math.round(power * 100)}%`;
    tableApp?.scene?.getScene('SnookerTable')?.drawAim();
  }

  function fireShot() {
    if (!socket?.connected || !room || !game || pendingShot) return toast('Reconnecting to the table…');
    const seat = room.players.findIndex(player => player.isYou);
    if (room.role !== 'player' || seat !== game.currentPlayer || game.phase !== 'ready') return toast('Wait for your turn.');
    const shot = {
      angle: aimAngle,
      power,
      spin,
      nominatedColor: game.on === 'color' ? $('nominatedColor').value : undefined,
      cuePosition: game.ballInHand ? (cuePreview || { x: 200, y: 250 }) : undefined
    };
    pendingShot = true;
    renderGame(room);
    const actionId = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}_${Math.random().toString(36).slice(2)}`;
    socket.timeout(15000).emit('snooker:game:shot', { shot, actionId }, (error, response) => {
      pendingShot = false;
      if (error) toast('The shot did not reach the table. Check your connection.');
      else if (!response?.ok) toast(response?.error || 'The shot was rejected.');
      if (room) renderGame(room);
    });
    if (navigator.vibrate) navigator.vibrate(18);
    sound('cue');
  }

  function beginTableExperience() {
    if (!room || !['playing', 'completed'].includes(room.status)) return;
    $('gamePanel').hidden = false;
    $('lobbyPanel').hidden = true;
    createTable();
    if (game) tableApp?.scene?.getScene('SnookerTable')?.setState(game);
    if (experienceActive) return;
    experienceActive = true;
    const portrait = matchMedia('(orientation: portrait) and (max-width: 760px)').matches;
    $('portraitNotice').hidden = !portrait;
    if (localPlayer && room.status === 'playing') {
      try { screen.orientation?.lock?.('landscape').catch(() => {}); } catch {}
      if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
    }
  }

  function leaveExperience() {
    experienceActive = false;
    try { screen.orientation?.unlock?.(); } catch {}
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
  }

  async function loadProfile() {
    if (room?.role !== 'player') return;
    const [profileResult, historyResult] = await Promise.all([
      api('/api/snooker/profile'), api('/api/snooker/history')
    ]);
    const profile = profileResult.profile;
    $('profileName').textContent = profile.displayName;
    $('avatarSelect').value = profile.avatar || 'cue-01';
    $('avatarSelect').disabled = false;
    $('profileStats').innerHTML = [
      [profile.matchesPlayed, 'MATCHES'], [profile.matchesWon, 'WINS'], [profile.winPercentage + '%', 'WIN RATE'],
      [profile.highestBreak, 'HIGH BREAK'], [profile.averageBreak, 'AVG BREAK'], [profile.pointsScored, 'POINTS']
    ].map(([value,label]) => `<div><b>${escapeHtml(value)}</b><span>${label}</span></div>`).join('');
    const history = $('matchHistory'); history.replaceChildren();
    if (!historyResult.history.length) { history.textContent = 'No completed matches yet.'; history.className = 'match-history small-note'; return; }
    for (const item of historyResult.history.slice(0, 8)) {
      const row = document.createElement('div'); row.className = 'history-row';
      const desc = document.createElement('span'); desc.textContent = `${item.winner ? 'WIN' : 'LOSS'} · ${item.players.map(player => `${player.name} ${player.framesWon}`).join('–')}`;
      const code = document.createElement('b'); code.textContent = item.code;
      row.append(desc, code); history.append(row);
    }
  }

  function escapeHtml(value) { const node = document.createElement('span'); node.textContent = String(value); return node.innerHTML; }

  function sendSocket(event, payload = {}) {
    return new Promise((resolve, reject) => {
      if (!socket?.connected) return reject(new Error('The live table connection is offline.'));
      socket.timeout(10000).emit(event, payload, (error, response) => {
        if (error) return reject(new Error('The table did not respond. Check your connection.'));
        if (!response?.ok) return reject(new Error(response?.error || 'The table rejected that action.'));
        resolve(response);
      });
    });
  }

  async function toggleReady() {
    const me = room.players.find(player => player.isYou);
    try { await sendSocket('snooker:player:ready', { ready: !me?.ready }); }
    catch (error) { toast(error.message); }
  }

  async function startMatch() {
    try { await api(`/api/snooker/rooms/${room.code}/start`, { method: 'POST', body: '{}' }); }
    catch (error) { toast(error.message); }
  }

  async function saveSettings() {
    try {
      await api(`/api/snooker/rooms/${room.code}/settings`, {
        method: 'POST', body: JSON.stringify({ bestOf: Number($('bestOf').value), visibility: $('visibility').value, spectatorChat: $('spectatorChatSetting').checked })
      });
      toast('Match settings saved.');
    } catch (error) { toast(error.message); }
  }

  async function saveAvatar() {
    try {
      await api('/api/snooker/profile/avatar', { method: 'POST', body: JSON.stringify({ avatar: $('avatarSelect').value }) });
      const result = await api(`/api/snooker/rooms/${room.code}`);
      room = result.room;
      renderRoom(room);
      toast('Your club avatar is saved.');
    } catch (error) { toast(error.message); }
  }

  async function nextFrame() {
    try { await sendSocket('snooker:game:next-frame'); }
    catch (error) { toast(error.message); }
  }
  async function rematch() {
    try { await sendSocket('snooker:match:rematch'); }
    catch (error) { toast(error.message); }
  }
  async function leaveRoom() {
    if (!room) return;
    try {
      await api(`/api/snooker/rooms/${room.code}/leave`, { method: 'POST', body: '{}' });
      leaveExperience(); socket?.disconnect(); location.href = '/snooker.html';
    } catch (error) { toast(error.message); }
  }

  function updateSpinFromPointer(event) {
    const rect = $('spinPad').getBoundingClientRect();
    const x = Math.max(-1, Math.min(1, (event.clientX - rect.left - rect.width / 2) / (rect.width * .4)));
    const y = Math.max(-1, Math.min(1, (event.clientY - rect.top - rect.height / 2) / (rect.height * .4)));
    const length = Math.hypot(x,y);
    spin = length > 1 ? { x: x / length, y: y / length } : { x, y };
    $('spinDot').style.left = `${50 + spin.x * 36}%`;
    $('spinDot').style.top = `${50 + spin.y * 36}%`;
  }

  function appendChat(event) {
    const list = $('chatMessages');
    if (!list || list.hidden) return;
    const row = document.createElement('div');
    row.className = event.type === 'reaction' ? 'chat-reaction' : 'chat-message';
    if (event.type === 'reaction') row.textContent = event.value;
    else {
      const role = document.createElement('small'); role.textContent = event.role === 'spectator' ? 'WATCH' : 'PLAYER';
      const name = document.createElement('b'); name.textContent = event.name;
      const message = document.createElement('span'); message.textContent = event.message;
      row.append(role, name, message);
    }
    list.append(row);
    while (list.children.length > 60) list.firstChild.remove();
    list.scrollTop = list.scrollHeight;
  }

  async function sendChat(event) {
    event.preventDefault();
    const message = $('chatInput').value.trim();
    if (!message) return;
    try { await sendSocket('snooker:chat:send', { type: 'message', message }); $('chatInput').value = ''; }
    catch (error) { toast(error.message); }
  }

  function initAudio() {
    const stored = JSON.parse(localStorage.getItem('wizSnookerAudio') || '{}');
    for (const [key, id, fallback] of [['master','masterVolume',60],['music','musicVolume',22],['effects','effectsVolume',65]]) {
      $(id).value = String(stored[key] ?? fallback);
      $(id).addEventListener('input', saveAudioSettings);
    }
    const muted = stored.muted === true;
    $('soundToggle').classList.toggle('muted', muted);
    $('soundToggle').addEventListener('click', () => {
      const current = JSON.parse(localStorage.getItem('wizSnookerAudio') || '{}');
      current.muted = !current.muted;
      localStorage.setItem('wizSnookerAudio', JSON.stringify(current));
      $('soundToggle').classList.toggle('muted', current.muted);
      if (!current.muted) ensureAudio(); else stopMusic();
    });
    document.addEventListener('pointerdown', ensureAudio, { once: true });
    document.addEventListener('keydown', ensureAudio, { once: true });
  }

  function audioSettings() {
    const stored = JSON.parse(localStorage.getItem('wizSnookerAudio') || '{}');
    return {
      muted: stored.muted === true,
      master: Number($('masterVolume')?.value ?? stored.master ?? 60) / 100,
      music: Number($('musicVolume')?.value ?? stored.music ?? 22) / 100,
      effects: Number($('effectsVolume')?.value ?? stored.effects ?? 65) / 100
    };
  }
  function saveAudioSettings() {
    const current = JSON.parse(localStorage.getItem('wizSnookerAudio') || '{}');
    current.master = Number($('masterVolume').value); current.music = Number($('musicVolume').value); current.effects = Number($('effectsVolume').value);
    localStorage.setItem('wizSnookerAudio', JSON.stringify(current));
  }
  function ensureAudio() {
    if (audioSettings().muted || audio) return;
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return;
    audio = new AudioContext();
    audio.resume?.();
    scheduleMusic();
  }
  let musicTimer = null;
  let musicNote = 0;
  function scheduleMusic() {
    clearTimeout(musicTimer);
    const settings = audioSettings();
    if (!audio || settings.muted || settings.music <= 0 || document.hidden) return;
    const notes = [110, 164.8, 220, 164.8, 130.8, 196, 261.6, 196];
    tone(notes[musicNote++ % notes.length], .42, .075 * settings.music * settings.master, 'sine');
    musicTimer = setTimeout(scheduleMusic, 620);
  }
  function stopMusic() { clearTimeout(musicTimer); }
  function tone(frequency, duration, volume, type = 'sine', endFrequency = null) {
    if (!audio || audioSettings().muted || volume <= 0) return;
    const oscillator = audio.createOscillator(); const gain = audio.createGain();
    oscillator.type = type; oscillator.frequency.setValueAtTime(frequency, audio.currentTime);
    if (endFrequency) oscillator.frequency.exponentialRampToValueAtTime(Math.max(1,endFrequency), audio.currentTime + duration);
    gain.gain.setValueAtTime(.0001, audio.currentTime); gain.gain.exponentialRampToValueAtTime(Math.max(.0002,volume), audio.currentTime + .012);
    gain.gain.exponentialRampToValueAtTime(.0001, audio.currentTime + duration);
    oscillator.connect(gain).connect(audio.destination); oscillator.start(); oscillator.stop(audio.currentTime + duration + .02);
  }
  function sound(type) {
    ensureAudio(); const settings = audioSettings(); const volume = settings.effects * settings.master;
    if (type === 'cue') tone(390, .11, .21 * volume, 'triangle', 105);
    if (type === 'cushion') tone(180, .08, .10 * volume, 'sine', 90);
    if (type === 'collision') tone(510, .055, .075 * volume, 'triangle', 280);
    if (type === 'pocket') tone(92, .2, .19 * volume, 'sine', 45);
    if (type === 'foul') tone(250, .36, .16 * volume, 'triangle', 130);
    if (type === 'score') tone(620, .14, .15 * volume, 'sine', 780);
    if (type === 'win') { tone(523, .22, .14 * volume); setTimeout(() => tone(659,.25,.14*volume),140); setTimeout(() => tone(784,.38,.14*volume),300); }
    if (type === 'countdown') tone(740, .09, .13 * volume, 'triangle', 540);
    if (type === 'turn') tone(510, .12, .10 * volume, 'sine', 620);
    if (type === 'ui') tone(330, .035, .035 * volume, 'sine', 410);
  }
  function playShotSounds(result) {
    if (result.cushionContacts?.length) setTimeout(() => sound('cushion'), 100);
    if (result.collisions?.length) setTimeout(() => sound('collision'), 45);
    if (result.potted?.length) setTimeout(() => sound('pocket'), 160);
    if (result.events?.some(event => event.type === 'foul')) sound('foul');
    if (result.events?.some(event => event.type === 'score')) sound('score');
    if (result.events?.some(event => event.type === 'frame-over' || event.type === 'match-over')) sound('win');
  }

  function requestFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    else document.documentElement.requestFullscreen?.().catch(() => toast('Fullscreen is not available in this browser.'));
  }

  function bindUI() {
    $('refreshRooms').addEventListener('click', refreshPublicRooms);
    $('readyButton').addEventListener('click', toggleReady);
    $('startButton').addEventListener('click', startMatch);
    $('saveSettings').addEventListener('click', saveSettings);
    $('avatarSelect').addEventListener('change', saveAvatar);
    $('shootButton').addEventListener('click', fireShot);
    $('nextFrameButton').addEventListener('click', nextFrame);
    $('rematchButton').addEventListener('click', rematch);
    $('leaveButton').addEventListener('click', leaveRoom);
    $('fullscreenButton').addEventListener('click', requestFullscreen);
    $('powerSlider').addEventListener('input', updatePower);
    $('spinPad').addEventListener('pointerdown', event => { $('spinPad').setPointerCapture(event.pointerId); updateSpinFromPointer(event); });
    $('spinPad').addEventListener('pointermove', event => { if (event.buttons) updateSpinFromPointer(event); });
    $('spinReset').addEventListener('click', () => { spin = { x: 0, y: 0 }; $('spinDot').style.left = '50%'; $('spinDot').style.top = '50%'; });
    $('chatForm').addEventListener('submit', sendChat);
    document.querySelectorAll('[data-reaction]').forEach(button => button.addEventListener('click', async () => {
      try { await sendSocket('snooker:chat:send', { type: 'reaction', value: button.dataset.reaction }); }
      catch (error) { toast(error.message); }
    }));
    document.addEventListener('visibilitychange', () => { if (!document.hidden) scheduleMusic(); else stopMusic(); });
    document.addEventListener('click', event => { if (event.target.closest('button')) sound('ui'); });
    window.addEventListener('orientationchange', () => { $('portraitNotice').hidden = !matchMedia('(orientation: portrait) and (max-width: 760px)').matches; });
    window.addEventListener('keydown', event => {
      if (event.key === 'Escape' && document.fullscreenElement) leaveExperience();
      if (event.code === 'Space' && !event.repeat && room?.role === 'player' && !event.target.matches('input,select,textarea,button')) {
        event.preventDefault(); fireShot();
      }
      if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && room?.role === 'player') {
        aimAngle += event.key === 'ArrowLeft' ? -.035 : .035;
        tableApp?.scene?.getScene('SnookerTable')?.drawAim();
      }
    });
    window.addEventListener('pagehide', leaveExperience);
  }

  bindUI();
  initAudio();
  updatePower();
  if (roomCode || query.get('token')) enterRoom(); else loadDirectory();
})();
