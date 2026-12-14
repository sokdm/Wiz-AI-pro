(() => {
  const MAP = window.JETFIGHT_MAP || { world: { width: 2400, height: 900 }, platforms: [], rechargeStations: [] };
  const INPUT_CODES = new Set([
    'ArrowLeft', 'ArrowRight', 'ArrowUp', 'Space', 'ShiftLeft', 'ShiftRight',
    'KeyA', 'KeyD', 'KeyW', 'KeyJ', 'KeyZ'
  ]);
  const COLORS = {
    Nova: { suit: 0x31d8c1, trim: 0xb9fff4, dark: 0x14526a, visor: 0x9ffff4, accent: 0x7affdd },
    Bolt: { suit: 0xffaa45, trim: 0xffe6a8, dark: 0x774020, visor: 0xffe5a0, accent: 0xffd043 },
    Aero: { suit: 0x5a9cff, trim: 0xc3e6ff, dark: 0x244d86, visor: 0xb6f4ff, accent: 0x8feaff },
    Pixel: { suit: 0xb77cff, trim: 0xf0d4ff, dark: 0x50367b, visor: 0xe7d0ff, accent: 0xf38cff }
  };
  const input = { left: false, right: false, thrust: false, jump: false, tag: false, boost: false };
  const activePointers = new Map();
  let game = null;
  let scene = null;
  let socket = null;
  let playerId = null;
  let roomState = null;
  let latestSnapshot = null;
  let quality = 'balanced';
  let active = false;
  let lastInputAt = 0;
  let lastHudAt = 0;
  let lastHudKey = '';
  let lastNoticeTimer = null;
  let preventKeysHandler = null;

  class HangarScene extends Phaser.Scene {
    constructor() {
      super('NeonHangar');
      this.avatars = new Map();
      this.snapshot = null;
      this.localAvatar = null;
      this.keys = null;
    }

    create() {
      this.drawHangar();
      this.cameras.main.setBounds(0, 0, MAP.world.width, MAP.world.height);
      this.cameras.main.setBackgroundColor('#0b1120');
      this.keys = this.input.keyboard.addKeys({
        a: Phaser.Input.Keyboard.KeyCodes.A,
        d: Phaser.Input.Keyboard.KeyCodes.D,
        w: Phaser.Input.Keyboard.KeyCodes.W,
        left: Phaser.Input.Keyboard.KeyCodes.LEFT,
        right: Phaser.Input.Keyboard.KeyCodes.RIGHT,
        up: Phaser.Input.Keyboard.KeyCodes.UP,
        space: Phaser.Input.Keyboard.KeyCodes.SPACE,
        shift: Phaser.Input.Keyboard.KeyCodes.SHIFT,
        j: Phaser.Input.Keyboard.KeyCodes.J,
        z: Phaser.Input.Keyboard.KeyCodes.Z
      });
      this.scale.on('resize', () => this.cameras.main.setBounds(0, 0, MAP.world.width, MAP.world.height));
      scene = this;
      if (latestSnapshot) this.applySnapshot(latestSnapshot);
      if (roomState?.status === 'completed' && roomState.match?.results) {
        showResults({
          roomCode: roomState.code,
          completionReason: roomState.match.completionReason,
          results: roomState.match.results
        });
      }
    }

    drawHangar() {
      const art = this.add.graphics().setDepth(-20);
      art.fillStyle(0x0b1325, 1).fillRect(0, 0, MAP.world.width, MAP.world.height);
      for (let band = 0; band < 18; band++) {
        const shade = band % 2 ? 0x12223a : 0x0f1b30;
        art.fillStyle(shade, 0.25).fillRect(0, band * 52, MAP.world.width, 52);
      }
      art.lineStyle(1, 0x58a7d8, 0.075);
      for (let x = 0; x <= MAP.world.width; x += 80) art.lineBetween(x, 0, x, MAP.world.height);
      for (let y = 0; y <= MAP.world.height; y += 80) art.lineBetween(0, y, MAP.world.width, y);

      for (let index = 0; index < 70; index++) {
        const x = (index * 317 + 73) % MAP.world.width;
        const y = (index * 191 + 39) % 540;
        const radius = index % 5 === 0 ? 2 : 1;
        art.fillStyle(index % 3 ? 0x8beeff : 0xffdc8c, index % 4 === 0 ? 0.65 : 0.3)
          .fillCircle(x, y, radius);
      }

      for (let index = 0; index < 7; index++) {
        const x = 150 + index * 350;
        const height = 190 + (index % 3) * 55;
        art.fillStyle(0x14233b, 0.8).fillRect(x, 660 - height, 130, height);
        art.fillStyle(0x1d3853, 0.85).fillRect(x + 12, 674 - height, 106, height - 14);
        art.fillStyle(index % 2 ? 0x5adfd0 : 0x67a8ff, 0.4).fillRect(x + 16, 660 - height, 4, height);
        art.fillStyle(0x9aefff, 0.5).fillRect(x + 25, 690 - height, 24, 3);
        art.fillStyle(0xffbf67, 0.4).fillRect(x + 60, 690 - height, 38, 3);
      }

      for (const platform of MAP.platforms) {
        art.fillStyle(0x070b14, 0.55).fillRoundedRect(platform.x - 7, platform.y + 10, platform.width + 14, platform.height + 8, 8);
        art.fillStyle(platform.kind === 'floor' ? 0x172b42 : 0x20344c, 1)
          .fillRoundedRect(platform.x, platform.y, platform.width, platform.height, 7);
        art.fillStyle(0x5debd7, 0.92).fillRoundedRect(platform.x + 7, platform.y + 3, platform.width - 14, 4, 2);
        art.fillStyle(0x82a8c8, 0.2).fillRect(platform.x + 12, platform.y + 12, platform.width - 24, 2);
        for (let bolt = platform.x + 18; bolt < platform.x + platform.width - 10; bolt += 82) {
          art.fillStyle(0xa6c8df, 0.42).fillCircle(bolt, platform.y + platform.height / 2, 2);
        }
      }

      for (const station of MAP.rechargeStations) {
        art.lineStyle(3, 0x75fff0, 0.25).strokeCircle(station.x, station.y, station.radius + 13);
        art.lineStyle(2, 0x72fbea, 0.8).strokeCircle(station.x, station.y, station.radius);
        art.fillStyle(0x38e5d0, 0.12).fillCircle(station.x, station.y, station.radius - 6);
        art.fillStyle(0xaffff2, 0.75).fillCircle(station.x, station.y, 6);
        art.lineStyle(2, 0xaffff2, 0.75).lineBetween(station.x - 23, station.y, station.x + 23, station.y);
        art.lineStyle(2, 0xaffff2, 0.75).lineBetween(station.x, station.y - 23, station.x, station.y + 23);
      }

      art.lineStyle(5, 0x4fead3, 0.55).strokeRect(3, 3, MAP.world.width - 6, MAP.world.height - 6);
      art.lineStyle(1, 0xb8fff4, 0.7).strokeRect(9, 9, MAP.world.width - 18, MAP.world.height - 18);
      art.setScrollFactor(1);
    }

    applySnapshot(snapshot) {
      if (!snapshot) return;
      this.snapshot = snapshot;
      const currentIds = new Set(snapshot.players.map(player => player.id));
      for (const [id, avatar] of this.avatars) {
        if (!currentIds.has(id)) {
          avatar.container.destroy(true);
          this.avatars.delete(id);
        }
      }

      for (const player of snapshot.players) {
        let avatar = this.avatars.get(player.id);
        if (!avatar) {
          avatar = this.createAvatar(player);
          this.avatars.set(player.id, avatar);
        }
        avatar.data = player;
        avatar.receivedAt = performance.now();
        avatar.targetX = player.x;
        avatar.targetY = player.y;
        avatar.container.setVisible(player.active !== false);
        if (player.id === playerId) this.localAvatar = avatar;
      }
      if (this.localAvatar) {
        this.cameras.main.startFollow(this.localAvatar.container, true, 0.11, 0.11);
      }
      updateHud(snapshot);
    }

    createAvatar(player) {
      const graphics = this.add.graphics();
      const name = this.add.text(0, -47, player.name, {
        fontFamily: 'Segoe UI, Arial, sans-serif',
        fontSize: '12px',
        fontStyle: 'bold',
        color: '#f4fbff',
        stroke: '#09111f',
        strokeThickness: 4
      }).setOrigin(0.5);
      const container = this.add.container(player.x, player.y, [graphics, name]).setDepth(20);
      return { container, graphics, name, data: player, targetX: player.x, targetY: player.y, receivedAt: performance.now() };
    }

    update(time, delta) {
      const dt = Math.min(0.05, Math.max(0, delta / 1000));
      if (active && this.snapshot?.phase === 'playing') {
        updateTouchInput();
      } else {
        releaseInput();
      }

      for (const avatar of this.avatars.values()) {
        const player = avatar.data;
        const age = Math.min(0.095, Math.max(0, (performance.now() - avatar.receivedAt) / 1000));
        const extrapolatedX = clamp(player.x + player.vx * age, PLAYER_BOUNDS.left, PLAYER_BOUNDS.right);
        const extrapolatedY = clamp(player.y + player.vy * age, PLAYER_BOUNDS.top, PLAYER_BOUNDS.bottom);
        const blend = Math.min(1, Math.max(0.08, dt * 13));
        avatar.container.x += (extrapolatedX - avatar.container.x) * blend;
        avatar.container.y += (extrapolatedY - avatar.container.y) * blend;
        avatar.container.setScale(player.facing < 0 ? -1 : 1, player.mode === 'landing' ? 0.92 : 1);
        avatar.container.setAlpha(player.mode === 'respawning' ? 0.35 + Math.sin(time / 55) * 0.3 : 1);
        avatar.name.setScale(player.facing < 0 ? -1 : 1, 1);
        drawPilot(avatar.graphics, player, time);
      }
      sendInputIfChanged();
      updateClock(this.snapshot, Date.now());
    }

    showTagEffect(event) {
      const effect = this.add.circle(event.x, event.y, 16, 0x74fff0, 0.3)
        .setStrokeStyle(3, 0xd2fff9, 0.95)
        .setDepth(16);
      this.tweens.add({
        targets: effect,
        radius: quality === 'lite' ? 45 : 64,
        alpha: 0,
        duration: 420,
        ease: 'Cubic.easeOut',
        onComplete: () => effect.destroy()
      });
      if (quality === 'balanced') {
        for (let index = 0; index < 5; index++) {
          const spark = this.add.circle(event.x, event.y, 3, index % 2 ? 0xffdc75 : 0x8bfaf0, 0.95).setDepth(17);
          this.tweens.add({
            targets: spark,
            x: event.x + Math.cos(index * Math.PI * 0.4) * 42,
            y: event.y + Math.sin(index * Math.PI * 0.4) * 42,
            alpha: 0,
            duration: 300,
            onComplete: () => spark.destroy()
          });
        }
      }
    }

    setQuality(value) {
      quality = value === 'lite' ? 'lite' : 'balanced';
    }
  }

  const PLAYER_BOUNDS = {
    left: 18,
    top: 24,
    right: MAP.world.width - 18,
    bottom: MAP.world.height - 12
  };

  function drawPilot(graphics, player, time) {
    const palette = COLORS[player.character] || COLORS.Nova;
    const phase = time / (player.mode === 'flying' ? 38 : 115);
    const bob = player.mode === 'idle' || player.mode === 'victory' ? Math.sin(phase) * 2.4 : 0;
    const yOffset = player.mode === 'landing' ? 3 : bob;
    const g = graphics;
    g.clear();

    if (player.cosmetic === 'nebula-trail' && player.mode === 'flying') {
      for (let index = 0; index < 3; index++) {
        g.fillStyle(index % 2 ? 0x9b7dff : 0x69e8ff, 0.58 - index * 0.12)
          .fillCircle(-player.facing * (21 + index * 8), 13 + yOffset, 4 - index);
      }
    }

    if (player.protected) {
      const glow = 0.42 + Math.sin(time / 70) * 0.2;
      g.lineStyle(2, palette.accent, glow).strokeCircle(0, yOffset, 31 + Math.sin(time / 90) * 2);
    }
    if (player.boosting || player.mode === 'flying') {
      const flame = 18 + Math.sin(time / 22) * 6;
      const outerFlame = player.cosmetic === 'solar-flare' ? 0xff813d : 0x63fff0;
      const innerFlame = player.cosmetic === 'solar-flare' ? 0xffdf75 : 0xffdc75;
      g.fillStyle(outerFlame, 0.92).fillTriangle(-7, 16 + yOffset, 7, 16 + yOffset, 0, flame + 19 + yOffset);
      g.fillStyle(innerFlame, 0.95).fillTriangle(-3, 18 + yOffset, 3, 18 + yOffset, 0, flame + 12 + yOffset);
    } else {
      g.fillStyle(palette.dark, 0.95).fillRoundedRect(-13, 1 + yOffset, 7, 18, 3);
      g.fillStyle(palette.dark, 0.95).fillRoundedRect(6, 1 + yOffset, 7, 18, 3);
    }

    if (player.mode === 'falling') {
      g.lineStyle(5, palette.trim, 0.96).lineBetween(-10, -5 + yOffset, -21, -17 + yOffset);
      g.lineStyle(5, palette.trim, 0.96).lineBetween(10, -5 + yOffset, 21, -17 + yOffset);
    } else {
      g.lineStyle(5, palette.trim, 0.96).lineBetween(-10, -4 + yOffset, -18, 7 + yOffset);
      g.lineStyle(5, palette.trim, 0.96).lineBetween(10, -4 + yOffset, 18, 7 + yOffset);
    }

    g.fillStyle(palette.dark, 1).fillRoundedRect(-14, -13 + yOffset, 28, 31, 9);
    g.fillStyle(palette.suit, 1).fillRoundedRect(-11, -16 + yOffset, 22, 30, 8);
    g.fillStyle(palette.trim, 0.95).fillRoundedRect(-8, -8 + yOffset, 16, 4, 2);
    g.fillStyle(palette.dark, 0.98).fillRoundedRect(-8, 10 + yOffset, 6, 15, 3);
    g.fillStyle(palette.dark, 0.98).fillRoundedRect(2, 10 + yOffset, 6, 15, 3);
    g.fillStyle(palette.trim, 0.95).fillCircle(-9, 24 + yOffset, 5);
    g.fillStyle(palette.trim, 0.95).fillCircle(9, 24 + yOffset, 5);

    if (player.character === 'Pixel') {
      g.fillStyle(palette.dark, 1).fillRoundedRect(-13, -31 + yOffset, 26, 22, 6);
      g.fillStyle(palette.suit, 1).fillRoundedRect(-11, -34 + yOffset, 22, 20, 5);
      g.lineStyle(2, palette.trim, 0.95).lineBetween(0, -34 + yOffset, 0, -41 + yOffset);
      g.fillStyle(palette.accent, 1).fillCircle(0, -43 + yOffset, 3);
    } else {
      g.fillStyle(palette.dark, 1).fillCircle(0, -23 + yOffset, 13);
      g.fillStyle(palette.suit, 1).fillCircle(0, -25 + yOffset, 12);
      g.fillStyle(palette.trim, 0.9).fillRoundedRect(-13, -29 + yOffset, 26, 7, 3);
    }
    g.fillStyle(palette.visor, 0.98).fillRoundedRect(-8, -27 + yOffset, 16, 5, 2);
    if (player.cosmetic === 'prism-visor') {
      g.lineStyle(2, 0xf2a8ff, 0.95).strokeRoundedRect(-9, -28 + yOffset, 18, 7, 3);
    }

    if (player.character === 'Nova') {
      g.lineStyle(2, 0xecfffd, 0.95).lineBetween(0, -4 + yOffset, 0, 4 + yOffset);
      g.lineStyle(2, 0xecfffd, 0.95).lineBetween(-4, 0 + yOffset, 4, 0 + yOffset);
    } else if (player.character === 'Bolt') {
      g.fillStyle(palette.accent, 1).fillTriangle(3, -5 + yOffset, 10, -5 + yOffset, 2, 5 + yOffset);
      g.fillStyle(palette.trim, 1).fillTriangle(1, 0 + yOffset, 8, 0 + yOffset, 0, 8 + yOffset);
    } else if (player.character === 'Aero') {
      g.lineStyle(2, palette.trim, 0.95).lineBetween(-8, 3 + yOffset, 0, 0 + yOffset);
      g.lineStyle(2, palette.trim, 0.95).lineBetween(0, 0 + yOffset, 8, 3 + yOffset);
    } else {
      g.fillStyle(palette.accent, 1).fillRect(-3, -3 + yOffset, 6, 6);
    }

    if (player.mode === 'tagging') {
      g.lineStyle(7, palette.trim, 1).lineBetween(10, -4 + yOffset, 25, -5 + yOffset);
      g.lineStyle(3, 0xffffff, 0.95).strokeCircle(31, -5 + yOffset, 7 + Math.sin(time / 18) * 2);
    } else if (player.mode === 'victory') {
      g.lineStyle(5, palette.trim, 0.98).lineBetween(-10, -5 + yOffset, -17, -19 + yOffset);
      g.lineStyle(5, palette.trim, 0.98).lineBetween(10, -5 + yOffset, 17, -19 + yOffset);
      g.fillStyle(0xffdf74, 0.85).fillStar(0, -48 + yOffset, 5, 4, 10);
    } else if (player.mode === 'respawning') {
      g.lineStyle(2, 0xffffff, 0.85).strokeCircle(0, yOffset, 34 + Math.sin(time / 25) * 4);
    }
  }

  function start(initialRoom, currentPlayerId) {
    roomState = initialRoom;
    playerId = String(currentPlayerId || initialRoom.playerId || '');
    active = true;
    document.body.classList.add('game-active');
    const screen = document.querySelector('#gameScreen');
    screen.classList.remove('hidden');
    document.querySelector('#gameRoomCode').textContent = initialRoom.code || '';
    const ownPlayer = (initialRoom.players || []).find(player => player.id === playerId);
    document.querySelector('#gamePlayerName').textContent = ownPlayer?.name || 'Pilot';
    document.querySelector('#gameCharacterName').textContent = ownPlayer?.character || 'Pilot';
    document.querySelector('#gamePilotGlyph').textContent = {
      Nova: '✦',
      Bolt: 'ϟ',
      Aero: '➤',
      Pixel: '▦'
    }[ownPlayer?.character] || '✦';

    if (!window.Phaser || !window.JETFIGHT_MAP) {
      showNotice('The local game engine could not load. Reload the page or contact the bot owner.', true);
      return false;
    }
    if (!game) {
      game = new Phaser.Game({
        type: Phaser.AUTO,
        parent: 'jetfightCanvas',
        width: 960,
        height: 540,
        backgroundColor: '#0b1120',
        antialias: true,
        render: {
          antialias: true,
          roundPixels: true,
          powerPreference: 'high-performance'
        },
        scale: {
          mode: Phaser.Scale.RESIZE,
          width: 960,
          height: 540,
          autoCenter: Phaser.Scale.CENTER_BOTH
        },
        scene: [HangarScene]
      });
      bindTouchControls();
      bindKeyboardGuards();
    }
    if (initialRoom.status === 'completed' && initialRoom.match?.results) {
      showResults({
        roomCode: initialRoom.code,
        completionReason: initialRoom.match.completionReason,
        results: initialRoom.match.results
      });
    }
    if (latestSnapshot) receive(latestSnapshot);
    return true;
  }

  function receive(snapshot) {
    if (!snapshot) return;
    latestSnapshot = { ...snapshot, receivedAt: performance.now() };
    if (scene) scene.applySnapshot(latestSnapshot);
    updateHud(latestSnapshot);
    setPhase(latestSnapshot);
    if (latestSnapshot.phase === 'completed') showResults(latestSnapshot);
  }

  function handleEvent(event) {
    if (!event) return;
    if (event.type === 'tag-hit') {
      showNotice(`${event.attackerName} tagged ${event.targetName}!`, false);
      scene?.showTagEffect(event);
    } else if (event.type === 'tag-missed') {
      if (event.playerId === playerId) showNotice('Tag pulse missed — line up your next shot.', false);
    } else if (event.type === 'phase' && event.phase === 'playing') {
      showNotice('Launch! Tag opponents and keep an eye on your fuel.', false);
    } else if (event.type === 'phase' && event.phase === 'completed') {
      if (latestSnapshot) latestSnapshot.phase = 'completed';
    }
  }

  function setSocket(value) {
    socket = value;
  }

  function setConnection(connected) {
    const dot = document.querySelector('#gameConnectionDot');
    const label = document.querySelector('#gameConnectionLabel');
    dot.classList.toggle('online', connected);
    dot.classList.toggle('offline', !connected);
    label.textContent = connected ? 'Live match' : 'Reconnecting…';
  }

  function setPhase(snapshot) {
    const phase = snapshot.phase || 'countdown';
    document.querySelector('#gamePhaseLabel').textContent = phase === 'playing'
      ? 'ENERGY TAG'
      : phase === 'completed' ? 'FINAL RESULTS' : 'COUNTDOWN';
    const overlay = document.querySelector('#countdownOverlay');
    const value = document.querySelector('#countdownValue');
    overlay.classList.toggle('hidden', phase !== 'countdown');
    value.textContent = String(Math.max(1, snapshot.countdown || 1));
    if (phase === 'completed') showResults(snapshot);
  }

  function updateHud(snapshot) {
    if (!snapshot?.players) return;
    const now = performance.now();
    if (now - lastHudAt < 220) return;
    lastHudAt = now;
    const ownPlayer = snapshot.players.find(player => player.id === playerId);
    if (ownPlayer) {
      document.querySelector('#gamePlayerName').textContent = ownPlayer.name;
      document.querySelector('#gameCharacterName').textContent = ownPlayer.character;
      document.querySelector('#gameOwnScore').textContent = `${ownPlayer.score} tags`;
      document.querySelector('#fuelValue').textContent = `${Math.round(ownPlayer.fuel)}%`;
      document.querySelector('#fuelFill').style.width = `${Math.max(0, Math.min(100, ownPlayer.fuel))}%`;
      document.querySelector('#boostValue').textContent = ownPlayer.boostReadyMs <= 0
        ? 'READY'
        : `${(ownPlayer.boostReadyMs / 1000).toFixed(1)}s`;
      document.querySelector('#tagValue').textContent = ownPlayer.tagReadyMs <= 0
        ? 'READY'
        : `${(ownPlayer.tagReadyMs / 1000).toFixed(1)}s`;
    }
    updateClock(snapshot, Date.now());
    const ordered = [...snapshot.players]
      .filter(player => player.active !== false)
      .sort((a, b) => b.score - a.score || b.tags - a.tags || a.name.localeCompare(b.name));
    const key = ordered.map(player => `${player.id}:${player.score}:${player.connected}`).join('|');
    if (key !== lastHudKey) {
      lastHudKey = key;
      const standings = document.querySelector('#gameStandings');
      standings.replaceChildren(...ordered.map((player, index) => {
        const item = document.createElement('li');
        item.className = player.id === playerId ? 'is-you' : '';
        const name = document.createElement('span');
        name.textContent = player.name;
        const score = document.createElement('strong');
        score.textContent = String(player.score);
        item.append(name, score);
        return item;
      }));
    }
  }

  function updateClock(snapshot, now) {
    const milliseconds = snapshot?.phase === 'countdown'
      ? Math.max(0, snapshot.countdown * 1000)
      : Math.max(0, Number(snapshot?.remainingMs) || 0);
    const seconds = Math.ceil(milliseconds / 1000);
    document.querySelector('#gameTimer').textContent =
      `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
  }

  function showResults(result) {
    active = false;
    releaseInput();
    document.querySelector('#gameLeaveButton').disabled = true;
    document.querySelector('#countdownOverlay').classList.add('hidden');
    const overlay = document.querySelector('#resultsOverlay');
    const list = document.querySelector('#gameResults');
    const results = [...(result.results || [])].sort((a, b) => a.place - b.place || b.score - a.score);
    list.replaceChildren(...results.map(entry => {
      const item = document.createElement('li');
      item.className = entry.playerId === playerId ? 'is-you' : '';
      const place = document.createElement('span');
      place.className = 'result-place';
      place.textContent = entry.place === 1 ? '★' : `#${entry.place}`;
      const name = document.createElement('span');
      name.className = 'result-name';
      name.textContent = `${entry.name}${entry.playerId === playerId ? ' (you)' : ''}`;
      const score = document.createElement('strong');
      score.textContent = `${entry.score} tags · +${entry.xpEarned || 0} XP`;
      item.append(place, name, score);
      return item;
    }));
    const ownResult = results.find(entry => entry.playerId === playerId);
    document.querySelector('#resultsProgress').textContent = ownResult
      ? `+${ownResult.xpEarned || 0} XP earned · ${ownResult.tags} successful tags`
      : 'Your pilot left before the final standings were recorded.';
    const winner = results[0];
    document.querySelector('#resultsTitle').textContent = winner
      ? `${winner.name} takes the crown`
      : 'Match results';
    overlay.classList.remove('hidden');
  }

  function setInputState(next) {
    for (const key of Object.keys(input)) input[key] = Boolean(next[key]);
  }

  function sendInputIfChanged() {
    if (!socket?.connected || !active) return;
    const now = performance.now();
    const current = JSON.stringify(input);
    if (current === sendInputIfChanged.lastValue && now - lastInputAt < 220) return;
    if (now - lastInputAt < 48) return;
    sendInputIfChanged.lastValue = current;
    lastInputAt = now;
    socket.emit('jetfight:game:input', input);
  }

  function releaseInput() {
    const hadInput = Object.values(input).some(Boolean);
    activePointers.clear();
    setInputState({});
    if (hadInput && socket?.connected) socket.emit('jetfight:game:input', input);
  }

  function bindTouchControls() {
    const controls = document.querySelector('#touchControls');
    controls.querySelectorAll('[data-control]').forEach(button => {
      const control = button.dataset.control;
      const releasePointer = event => {
        event.preventDefault();
        activePointers.delete(event.pointerId);
        updateTouchInput();
      };
      button.addEventListener('pointerdown', event => {
        event.preventDefault();
        if (button.setPointerCapture) button.setPointerCapture(event.pointerId);
        activePointers.set(event.pointerId, control);
        updateTouchInput();
      });
      button.addEventListener('pointerup', releasePointer);
      button.addEventListener('pointercancel', releasePointer);
      button.addEventListener('lostpointercapture', releasePointer);
    });
  }

  function updateTouchInput() {
    const touchState = emptyInput();
    for (const control of activePointers.values()) touchState[control] = true;
    if (scene?.keys && active && latestSnapshot?.phase === 'playing') {
      const keys = scene.keys;
      touchState.left ||= keys.a.isDown || keys.left.isDown;
      touchState.right ||= keys.d.isDown || keys.right.isDown;
      touchState.thrust ||= keys.w.isDown || keys.up.isDown;
      touchState.jump ||= keys.space.isDown;
      touchState.boost ||= keys.shift.isDown;
      touchState.tag ||= keys.j.isDown || keys.z.isDown;
    }
    setInputState(touchState);
  }

  function emptyInput() {
    return { left: false, right: false, thrust: false, jump: false, tag: false, boost: false };
  }

  function bindKeyboardGuards() {
    if (preventKeysHandler) return;
    preventKeysHandler = event => {
      if (active && INPUT_CODES.has(event.code) &&
          !['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName)) {
        event.preventDefault();
      }
    };
    window.addEventListener('keydown', preventKeysHandler, { passive: false });
    window.addEventListener('blur', releaseInput);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) releaseInput();
    });
  }

  function showNotice(message, error) {
    const notice = document.querySelector('#gameEventNotice');
    notice.textContent = message;
    notice.classList.toggle('error', Boolean(error));
    notice.hidden = false;
    window.clearTimeout(lastNoticeTimer);
    lastNoticeTimer = window.setTimeout(() => { notice.hidden = true; }, 2500);
  }

  function setQuality(value) {
    quality = value === 'lite' ? 'lite' : 'balanced';
    scene?.setQuality(quality);
  }

  function stop() {
    active = false;
    releaseInput();
    document.body.classList.remove('game-active');
    if (game) {
      game.destroy(true);
      game = null;
      scene = null;
    }
    latestSnapshot = null;
    roomState = null;
    document.querySelector('#gameScreen').classList.add('hidden');
  }

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  document.querySelector('#gameSettingsButton').addEventListener('click', () => {
    const panel = document.querySelector('#gameSettingsPanel');
    const open = panel.classList.toggle('hidden') === false;
    document.querySelector('#gameSettingsButton').setAttribute('aria-expanded', String(open));
  });
  document.querySelector('#gameSettingsClose').addEventListener('click', () => {
    document.querySelector('#gameSettingsPanel').classList.add('hidden');
    document.querySelector('#gameSettingsButton').setAttribute('aria-expanded', 'false');
  });
  document.querySelector('#graphicsQuality').addEventListener('change', event => setQuality(event.target.value));
  document.querySelector('#resultsExitButton').addEventListener('click', () => {
    window.location.assign('/');
  });

  window.JetfightGame = {
    start,
    receive,
    handleEvent,
    setSocket,
    setConnection,
    showNotice,
    showResults,
    stop
  };
})();
