(() => {
  const MAP = window.JETFIGHT_MAP || { world: { width: 2400, height: 900 }, platforms: [], rechargeStations: [] };
  const audio = window.JetfightAudio;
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
  const joystick = { pointerId: null, x: 0, y: 0 };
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
  let touchControlsBound = false;
  let lastAudiblePhase = null;
  let lastCountdown = null;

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
      const { width, height } = MAP.world;
      const sky = this.add.graphics().setDepth(-40).setScrollFactor(0);
      sky.fillGradientStyle(0x14264a, 0x14264a, 0x080d19, 0x080d19, 1);
      sky.fillRect(0, 0, width, height);
      sky.fillStyle(0x274876, 0.12).fillCircle(width * 0.5, 315, 510);
      sky.fillStyle(0x391b69, 0.08).fillCircle(width * 0.79, 270, 420);
      for (let x = 0; x < width; x += 96) {
        sky.lineStyle(1, 0x71a4d5, 0.035).lineBetween(x, 0, x, height);
      }

      const farHangar = this.add.graphics().setDepth(-32).setScrollFactor(0.14, 0.2);
      for (let index = 0; index < 11; index++) {
        const x = index * 250 - 35;
        const towerHeight = 210 + (index % 4) * 52;
        farHangar.fillStyle(index % 2 ? 0x1b2b4a : 0x202c50, 0.55)
          .fillRect(x, 680 - towerHeight, 184, towerHeight);
        farHangar.fillStyle(0x263e65, 0.38).fillRect(x + 16, 690 - towerHeight, 152, towerHeight - 22);
        farHangar.lineStyle(2, 0x5c83b6, 0.22).strokeRect(x + 9, 690 - towerHeight, 166, towerHeight - 8);
        for (let windowY = 720 - towerHeight; windowY < 630; windowY += 34) {
          farHangar.fillStyle(index % 3 ? 0x63c7e4 : 0xa579ff, 0.15)
            .fillRect(x + 26, windowY, 20, 3);
          farHangar.fillRect(x + 62, windowY, 32, 3);
          farHangar.fillRect(x + 112, windowY, 38, 3);
        }
      }
      farHangar.lineStyle(2, 0x6e9ac5, 0.16);
      for (let x = 0; x <= width; x += 240) {
        farHangar.lineBetween(x, 0, x + 120, 310);
        farHangar.lineBetween(x + 120, 310, x + 240, 0);
      }

      const midHangar = this.add.graphics().setDepth(-24).setScrollFactor(0.42, 0.52);
      for (let index = 0; index < 9; index++) {
        const x = 70 + index * 285;
        const top = 140 + (index % 3) * 34;
        midHangar.fillStyle(0x0b1425, 0.8).fillRect(x, top, 132, 610 - top);
        midHangar.fillStyle(0x1a3150, 0.66).fillRect(x + 13, top + 14, 106, 580 - top);
        midHangar.fillStyle(0x7d56d8, 0.2).fillRect(x + 19, top + 24, 4, 510 - top);
        midHangar.fillStyle(0x44e5dc, 0.34).fillRect(x + 108, top + 24, 3, 510 - top);
        for (let boltY = top + 48; boltY < 570; boltY += 70) {
          midHangar.fillStyle(0x8ad8ec, 0.34).fillCircle(x + 66, boltY, 2);
        }
      }
      midHangar.lineStyle(6, 0x172944, 0.58);
      for (let x = 0; x <= width; x += 480) {
        midHangar.lineBetween(x, 0, x + 135, 120);
        midHangar.lineBetween(x + 135, 120, x + 270, 0);
      }

      const foreground = this.add.graphics().setDepth(-16).setScrollFactor(0.78, 0.8);
      for (let index = 0; index < 8; index++) {
        const x = 90 + index * 345;
        const top = 235 + (index % 3) * 58;
        foreground.fillStyle(0x09111f, 0.68).fillRect(x, top, 24, 500 - top);
        foreground.fillStyle(0x284568, 0.58).fillRect(x + 25, top + 14, 6, 490 - top);
        foreground.fillStyle(0x61dff0, 0.36).fillRect(x + 32, top + 24, 2, 450 - top);
        foreground.lineStyle(3, 0x344c6c, 0.45).lineBetween(x - 24, top + 14, x + 56, top + 14);
      }

      for (let index = 0; index < 46; index++) {
        const x = (index * 317 + 73) % width;
        const y = (index * 191 + 39) % 620;
        const color = index % 4 === 0 ? 0xc19aff : index % 3 ? 0x8beeff : 0xffdc8c;
        const star = this.add.circle(x, y, index % 7 === 0 ? 2 : 1.2, color, 0.42)
          .setDepth(-30)
          .setScrollFactor(0.22, 0.28);
        this.tweens.add({
          targets: star,
          alpha: { from: 0.18, to: 0.78 },
          scale: { from: 0.75, to: 1.45 },
          duration: 900 + (index % 6) * 260,
          delay: (index % 9) * 110,
          repeat: -1,
          yoyo: true
        });
      }

      const structure = this.add.graphics().setDepth(-8);
      structure.fillStyle(0x0b1423, 0.78).fillRect(0, 0, width, 25);
      structure.fillStyle(0x14243a, 0.9).fillRect(0, 28, width, 8);
      structure.lineStyle(2, 0x477596, 0.32);
      for (let x = 28; x < width; x += 145) {
        structure.lineBetween(x, 0, x + 52, 33);
        structure.lineBetween(x + 52, 33, x + 104, 0);
        structure.fillStyle(0x3c617f, 0.55).fillRect(x + 49, 24, 6, 10);
      }
      for (let x = 95; x < width; x += 390) {
        const lamp = this.add.ellipse(x, 45, 54, 7, x % 2 ? 0x53e8df : 0xa579ff, 0.65)
          .setDepth(-7);
        this.add.ellipse(x, 45, 84, 18, 0x67c7ff, 0.08).setDepth(-8);
        this.tweens.add({
          targets: lamp,
          alpha: { from: 0.3, to: 0.95 },
          duration: 900 + (x % 5) * 170,
          repeat: -1,
          yoyo: true
        });
      }

      for (const platform of MAP.platforms) {
        const floor = platform.kind === 'floor';
        structure.fillStyle(0x050a13, 0.72)
          .fillRoundedRect(platform.x - 9, platform.y + 12, platform.width + 18, platform.height + 12, 10);
        structure.fillStyle(floor ? 0x101e32 : 0x182b43, 1)
          .fillRoundedRect(platform.x, platform.y, platform.width, platform.height, 8);
        structure.fillStyle(0x294969, 0.82)
          .fillRoundedRect(platform.x + 4, platform.y + 7, platform.width - 8, Math.max(8, platform.height - 9), 5);
        structure.fillStyle(0x75f5e1, 0.94)
          .fillRoundedRect(platform.x + 9, platform.y + 2, platform.width - 18, 4, 2);
        structure.fillStyle(0xd2fff8, 0.68)
          .fillRoundedRect(platform.x + 14, platform.y + 2, Math.min(42, platform.width - 24), 2, 1);
        structure.lineStyle(1, 0x88b6d6, 0.24)
          .lineBetween(platform.x + 14, platform.y + platform.height - 4, platform.x + platform.width - 14, platform.y + platform.height - 4);
        for (let bolt = platform.x + 22; bolt < platform.x + platform.width - 12; bolt += 74) {
          structure.fillStyle(0x9fc8dd, 0.62).fillCircle(bolt, platform.y + platform.height - 7, 2);
          structure.fillStyle(0x06121c, 0.8).fillCircle(bolt, platform.y + platform.height - 7, 0.8);
        }
        for (let seam = platform.x + 55; seam < platform.x + platform.width - 30; seam += 170) {
          structure.fillStyle(0x07121f, 0.6).fillRect(seam, platform.y + 10, 2, platform.height - 14);
        }
      }

      for (const station of MAP.rechargeStations) {
        const halo = this.add.circle(station.x, station.y, station.radius + 18, 0x63f6e8, 0.035).setDepth(-5);
        const ring = this.add.circle(station.x, station.y, station.radius, 0x5df6e4, 0)
          .setStrokeStyle(2, 0x8fffee, 0.78)
          .setDepth(-4);
        const core = this.add.circle(station.x, station.y, 9, 0x93fff2, 0.82).setDepth(-3);
        this.add.circle(station.x, station.y, station.radius - 12, 0x34e6d3, 0.06)
          .setStrokeStyle(1, 0x64ffec, 0.3)
          .setDepth(-4);
        this.tweens.add({
          targets: ring,
          scale: { from: 0.86, to: 1.12 },
          alpha: { from: 0.38, to: 0.9 },
          duration: 1700,
          repeat: -1,
          yoyo: true
        });
        this.tweens.add({
          targets: [halo, core],
          alpha: { from: 0.22, to: 0.72 },
          scale: { from: 0.94, to: 1.08 },
          duration: 980,
          repeat: -1,
          yoyo: true
        });
        const stationMark = this.add.graphics().setDepth(-2);
        stationMark.lineStyle(3, 0xc3fff9, 0.8);
        stationMark.lineBetween(station.x - 17, station.y, station.x + 17, station.y);
        stationMark.lineBetween(station.x, station.y - 17, station.x, station.y + 17);
      }

      const boundary = this.add.graphics().setDepth(-1);
      boundary.fillStyle(0x4be9e0, 0.08).fillRect(0, 0, 12, height);
      boundary.fillStyle(0x4be9e0, 0.08).fillRect(width - 12, 0, 12, height);
      boundary.lineStyle(4, 0x56f3df, 0.65).strokeRect(5, 5, width - 10, height - 10);
      boundary.lineStyle(1, 0xd1fff7, 0.7).strokeRect(12, 12, width - 24, height - 24);
      for (let y = 55; y < height - 40; y += 92) {
        boundary.fillStyle(0x9fffee, 0.65).fillRect(3, y, 14, 3);
        boundary.fillRect(width - 17, y, 14, 3);
      }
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
        const previousMode = avatar?.data?.mode;
        if (!avatar) {
          avatar = this.createAvatar(player);
          this.avatars.set(player.id, avatar);
        }
        avatar.data = player;
        avatar.receivedAt = performance.now();
        avatar.targetX = player.x;
        avatar.targetY = player.y;
        avatar.container.setVisible(player.active !== false);
        if (player.id === playerId) {
          this.localAvatar = avatar;
          if (previousMode && previousMode !== player.mode) {
            if (player.mode === 'landing') audio.play('landing');
            else if (previousMode === 'respawning') audio.play('respawn');
          }
        }
      }
      if (this.localAvatar) {
        this.cameras.main.startFollow(this.localAvatar.container, true, 0.11, 0.11);
      }
      updateHud(snapshot);
    }

    createAvatar(player) {
      const graphics = this.add.graphics();
      const name = this.add.text(0, -66, player.name, {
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
        avatar.container.setRotation(player.mode === 'flying'
          ? clamp(player.vx / 650, -1, 1) * 0.11
          : player.mode === 'falling' ? clamp(player.vx / 650, -1, 1) * 0.07 : 0);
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
    const phase = time / (player.mode === 'flying' ? 46 : 135);
    const idle = player.mode === 'idle';
    const flying = player.mode === 'flying';
    const landing = player.mode === 'landing';
    const boosting = Boolean(player.boosting);
    const victory = player.mode === 'victory';
    const tagging = player.mode === 'tagging';
    const respawning = player.mode === 'respawning';
    const bob = idle || victory ? Math.sin(phase) * 2.1 : 0;
    const yOffset = landing ? 3 : bob;
    const flyingKick = flying ? Math.sin(time / 55) * 3 : 0;
    const leftArmY = victory ? -17 : flying ? -13 : landing ? 2 : -4;
    const rightArmY = victory ? -17 : flying ? -13 : landing ? 2 : -4;
    const g = graphics;
    g.clear();

    if (player.cosmetic === 'nebula-trail' && (flying || boosting)) {
      for (let index = 0; index < 3; index++) {
        const trailPulse = Math.sin(time / 80 + index) * 2;
        g.fillStyle(index % 2 ? 0x9b7dff : 0x69e8ff, 0.58 - index * 0.12)
          .fillCircle(-player.facing * (21 + index * 8), 13 + yOffset + trailPulse, 4 - index);
      }
    }

    if (player.protected) {
      const glow = 0.42 + Math.sin(time / 70) * 0.2;
      g.lineStyle(2, palette.accent, glow).strokeRoundedRect(-21, -48 + yOffset, 42, 78, 18);
      g.lineStyle(1, 0xe7fff9, glow * 0.58).strokeRoundedRect(-25, -44 + yOffset, 50, 70, 20);
    }

    const flameColor = player.cosmetic === 'solar-flare' ? 0xff813d : 0x4fe9dc;
    if (flying || boosting) {
      const flame = (boosting ? 29 : 18) + Math.sin(time / (boosting ? 15 : 24)) * (boosting ? 9 : 5);
      g.fillStyle(flameColor, 0.18).fillRoundedRect(-14, 8 + yOffset, 28, flame + 18, 10);
      g.fillStyle(flameColor, 0.88)
        .fillTriangle(-8, 12 + yOffset, 8, 12 + yOffset, 0, flame + 30 + yOffset);
      g.fillStyle(player.cosmetic === 'solar-flare' ? 0xffdf75 : 0xd7fff7, 0.94)
        .fillTriangle(-3, 14 + yOffset, 3, 14 + yOffset, 0, flame + 20 + yOffset);
    }

    // Compact twin thrusters and a hard-shell backpack give each pilot a clear jetpack silhouette.
    g.fillStyle(0x07121f, 1).fillRoundedRect(-17, -10 + yOffset, 8, 31, 4);
    g.fillStyle(0x07121f, 1).fillRoundedRect(9, -10 + yOffset, 8, 31, 4);
    g.fillStyle(palette.dark, 1).fillRoundedRect(-15, -12 + yOffset, 7, 28, 3);
    g.fillStyle(palette.dark, 1).fillRoundedRect(8, -12 + yOffset, 7, 28, 3);
    g.fillStyle(palette.accent, 0.85).fillRoundedRect(-13, -7 + yOffset, 3, 11, 1);
    g.fillStyle(palette.accent, 0.85).fillRoundedRect(10, -7 + yOffset, 3, 11, 1);
    g.lineStyle(2, palette.trim, 0.7).lineBetween(-14, 12 + yOffset, -8, 12 + yOffset);
    g.lineStyle(2, palette.trim, 0.7).lineBetween(8, 12 + yOffset, 14, 12 + yOffset);

    // Pose silhouettes shift with server-authoritative game states.
    const armAngle = landing ? 9 : flying ? 14 : 0;
    g.lineStyle(8, palette.dark, 1);
    g.lineBetween(-10, -8 + yOffset, -17, leftArmY + yOffset + armAngle);
    g.lineBetween(10, -8 + yOffset, 17, rightArmY + yOffset - armAngle);
    g.lineStyle(5, palette.trim, 0.98);
    g.lineBetween(-12, -6 + yOffset, -18, leftArmY + yOffset + armAngle);
    g.lineBetween(12, -6 + yOffset, 18, rightArmY + yOffset - armAngle);
    g.fillStyle(palette.accent, 1).fillRoundedRect(-21, leftArmY - 3 + yOffset + armAngle, 7, 8, 3);
    g.fillStyle(palette.accent, 1).fillRoundedRect(14, rightArmY - 3 + yOffset - armAngle, 7, 8, 3);
    g.fillStyle(palette.trim, 0.96).fillRoundedRect(-11, -15 + yOffset, 22, 34, 8);
    g.fillStyle(palette.suit, 1).fillRoundedRect(-9, -17 + yOffset, 18, 30, 7);
    g.fillStyle(palette.dark, 0.92).fillTriangle(-9, -8 + yOffset, -2, -15 + yOffset, -2, 8 + yOffset);
    g.fillStyle(palette.dark, 0.92).fillTriangle(9, -8 + yOffset, 2, -15 + yOffset, 2, 8 + yOffset);
    g.fillStyle(palette.trim, 0.94).fillRoundedRect(-5, -12 + yOffset, 10, 4, 2);
    g.fillStyle(palette.accent, 0.94).fillRoundedRect(-4, -2 + yOffset, 8, 10, 3);
    g.fillStyle(0xeafffb, 0.76).fillRoundedRect(-2, 0 + yOffset, 4, 3, 1);

    const legSpread = player.mode === 'falling' ? 8 : landing ? 5 : flying ? 4 : 0;
    const footY = landing ? 25 : 23 + flyingKick;
    g.lineStyle(7, palette.dark, 1);
    g.lineBetween(-5, 10 + yOffset, -7 - legSpread, footY - 3 + yOffset);
    g.lineBetween(5, 10 + yOffset, 7 + legSpread, footY - 3 + yOffset);
    g.lineStyle(4, palette.trim, 1);
    g.lineBetween(-5, 11 + yOffset, -7 - legSpread, footY - 4 + yOffset);
    g.lineBetween(5, 11 + yOffset, 7 + legSpread, footY - 4 + yOffset);
    g.fillStyle(palette.dark, 1).fillRoundedRect(-13 - legSpread, footY - 5 + yOffset, 10, 7, 3);
    g.fillStyle(palette.dark, 1).fillRoundedRect(3 + legSpread, footY - 5 + yOffset, 10, 7, 3);
    g.fillStyle(palette.accent, 0.95).fillRect(-12 - legSpread, footY - 1 + yOffset, 8, 2);
    g.fillStyle(palette.accent, 0.95).fillRect(4 + legSpread, footY - 1 + yOffset, 8, 2);

    if (player.character === 'Pixel') {
      // Pixel's squared sensor head and pixel-grid display remain unmistakable at match scale.
      g.fillStyle(palette.dark, 1).fillRoundedRect(-14, -43 + yOffset, 28, 27, 7);
      g.fillStyle(palette.suit, 1).fillRoundedRect(-12, -45 + yOffset, 24, 24, 5);
      g.fillStyle(palette.dark, 1).fillRoundedRect(-9, -39 + yOffset, 18, 12, 3);
      g.fillStyle(palette.visor, 0.98).fillRoundedRect(-7, -37 + yOffset, 5, 7, 1);
      g.fillStyle(palette.visor, 0.98).fillRoundedRect(2, -37 + yOffset, 5, 7, 1);
      g.fillStyle(palette.accent, 1).fillRect(-5, -27 + yOffset, 10, 2);
      g.lineStyle(2, palette.trim, 0.92).lineBetween(0, -45 + yOffset, 0, -51 + yOffset);
      g.fillStyle(palette.accent, 1).fillRoundedRect(-4, -54 + yOffset, 8, 5, 2);
      g.fillStyle(palette.trim, 0.86).fillRect(-15, -34 + yOffset, 3, 10);
      g.fillStyle(palette.trim, 0.86).fillRect(12, -34 + yOffset, 3, 10);
    } else {
      const headWidth = player.character === 'Bolt' ? 15 : player.character === 'Aero' ? 13 : 12;
      g.fillStyle(palette.dark, 1).fillRoundedRect(-headWidth - 2, -43 + yOffset, headWidth * 2 + 4, 27, 11);
      g.fillStyle(palette.suit, 1).fillRoundedRect(-headWidth, -45 + yOffset, headWidth * 2, 24, 10);
      g.fillStyle(palette.trim, 0.92).fillRoundedRect(-headWidth - 1, -35 + yOffset, headWidth * 2 + 2, 5, 2);
      g.fillStyle(palette.dark, 1).fillRoundedRect(-9, -35 + yOffset, 18, 8, 3);
      g.fillStyle(palette.visor, 0.98).fillRoundedRect(-7, -34 + yOffset, 14, 5, 2);
      g.fillStyle(0xffffff, 0.7).fillRect(-5, -33 + yOffset, 4, 1);

      if (player.character === 'Nova') {
        g.fillStyle(palette.accent, 1).fillTriangle(-6, -43 + yOffset, 6, -43 + yOffset, 0, -53 + yOffset);
        g.lineStyle(2, 0xe6fffb, 0.92).lineBetween(0, -10 + yOffset, 0, -3 + yOffset);
        g.lineStyle(2, 0xe6fffb, 0.92).lineBetween(-4, -7 + yOffset, 4, -7 + yOffset);
        g.fillStyle(palette.accent, 0.9).fillTriangle(-11, -4 + yOffset, -17, 7 + yOffset, -9, 3 + yOffset);
      } else if (player.character === 'Bolt') {
        g.fillStyle(palette.accent, 1).fillTriangle(-10, -39 + yOffset, -20, -50 + yOffset, -8, -48 + yOffset);
        g.fillStyle(palette.accent, 1).fillTriangle(10, -39 + yOffset, 20, -50 + yOffset, 8, -48 + yOffset);
        g.fillStyle(0xfff0a3, 1).fillTriangle(4, -12 + yOffset, -3, -3 + yOffset, 2, -3 + yOffset);
        g.fillStyle(0xffdc75, 1).fillTriangle(2, -5 + yOffset, 8, -14 + yOffset, 3, -14 + yOffset);
        g.lineStyle(2, palette.trim, 0.95).lineBetween(-14, -7 + yOffset, -10, -12 + yOffset);
        g.lineStyle(2, palette.trim, 0.95).lineBetween(14, -7 + yOffset, 10, -12 + yOffset);
      } else {
        g.fillStyle(palette.accent, 0.95).fillTriangle(-11, -41 + yOffset, -23, -50 + yOffset, -15, -35 + yOffset);
        g.fillStyle(palette.accent, 0.95).fillTriangle(11, -41 + yOffset, 23, -50 + yOffset, 15, -35 + yOffset);
        g.lineStyle(3, palette.trim, 0.95).lineBetween(-6, -11 + yOffset, 0, -6 + yOffset);
        g.lineStyle(3, palette.trim, 0.95).lineBetween(0, -6 + yOffset, 6, -11 + yOffset);
        g.fillStyle(palette.dark, 0.95).fillRoundedRect(-15, -19 + yOffset, 30, 4, 2);
      }
    }

    if (player.cosmetic === 'prism-visor') {
      g.lineStyle(2, 0xf2a8ff, 0.95).strokeRoundedRect(-10, -37 + yOffset, 20, 10, 4);
    }

    if (tagging) {
      const pulse = 9 + Math.sin(time / 20) * 3;
      g.lineStyle(6, palette.trim, 1).lineBetween(12, -4 + yOffset, 25, -5 + yOffset);
      g.lineStyle(3, 0xffffff, 0.98).strokeCircle(30, -5 + yOffset, pulse);
      g.lineStyle(2, palette.accent, 0.65).strokeCircle(30, -5 + yOffset, pulse + 7);
    } else if (victory) {
      g.lineStyle(7, palette.dark, 1);
      g.lineBetween(-11, -9 + yOffset, -19, -23 + yOffset);
      g.lineBetween(11, -9 + yOffset, 19, -23 + yOffset);
      g.lineStyle(4, palette.trim, 1);
      g.lineBetween(-12, -10 + yOffset, -20, -24 + yOffset);
      g.lineBetween(12, -10 + yOffset, 20, -24 + yOffset);
      const sparkle = 0.72 + Math.sin(time / 75) * 0.2;
      g.fillStyle(0xffdf74, sparkle).fillStar(0, -53 + yOffset, 5, 4, 10);
    } else if (respawning) {
      const ringSize = 31 + Math.sin(time / 32) * 5;
      g.lineStyle(3, palette.accent, 0.85).strokeCircle(0, yOffset, ringSize);
      g.lineStyle(1, 0xe4ffff, 0.72).strokeCircle(0, yOffset, ringSize + 7);
      g.fillStyle(palette.accent, 0.2).fillCircle(0, yOffset, 22);
    } else if (boosting) {
      g.fillStyle(0xffedaa, 0.95).fillTriangle(-4, 12 + yOffset, 4, 12 + yOffset, 0, 41 + yOffset);
      g.fillStyle(palette.accent, 0.82).fillTriangle(-2, 13 + yOffset, 2, 13 + yOffset, 0, 34 + yOffset);
    }
  }

  function start(initialRoom, currentPlayerId) {
    roomState = initialRoom;
    playerId = String(currentPlayerId || initialRoom.playerId || '');
    active = true;
    lastAudiblePhase = null;
    lastCountdown = null;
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
      if (event.attackerId === playerId) audio.play('tag-hit');
      else if (event.targetId === playerId) audio.play('tagged');
    } else if (event.type === 'tag-missed') {
      if (event.playerId === playerId) {
        audio.play('tag-miss');
        showNotice('Tag pulse missed — line up your next shot.', false);
      }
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
    const countdown = Math.max(1, snapshot.countdown || 1);
    if (phase === 'countdown' && countdown !== lastCountdown) {
      audio.play('countdown', countdown <= 1);
    } else if (phase === 'playing' && lastAudiblePhase === 'countdown') {
      audio.play('launch');
    }
    lastAudiblePhase = phase;
    lastCountdown = phase === 'countdown' ? countdown : null;
    document.querySelector('#gamePhaseLabel').textContent = phase === 'playing'
      ? 'ENERGY TAG'
      : phase === 'completed' ? 'FINAL RESULTS' : 'COUNTDOWN';
    const overlay = document.querySelector('#countdownOverlay');
    const value = document.querySelector('#countdownValue');
    overlay.classList.toggle('hidden', phase !== 'countdown');
    value.textContent = String(countdown);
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
    const firstDisplay = overlay.classList.contains('hidden');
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
    if (firstDisplay) audio.play(ownResult?.place === 1 ? 'victory' : 'defeat');
    overlay.classList.remove('hidden');
  }

  function setInputState(next) {
    const previous = { ...input };
    for (const key of Object.keys(input)) input[key] = Boolean(next[key]);
    if (input.thrust !== previous.thrust) audio.setThruster(input.thrust);
    if (!active || latestSnapshot?.phase !== 'playing') return;
    if (input.jump && !previous.jump) audio.play('jump');
    if (input.boost && !previous.boost) audio.play('boost');
    if (input.tag && !previous.tag) audio.play('tag-send');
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
    joystick.pointerId = null;
    joystick.x = 0;
    joystick.y = 0;
    const knob = document.querySelector('#joystickKnob');
    if (knob) knob.style.transform = 'translate(0, 0)';
    setInputState({});
    if (hadInput && socket?.connected) socket.emit('jetfight:game:input', input);
  }

  function bindTouchControls() {
    if (touchControlsBound) return;
    touchControlsBound = true;
    const controls = document.querySelector('#touchControls');
    bindJoystick();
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

  function bindJoystick() {
    const pad = document.querySelector('#moveJoystick');
    const knob = document.querySelector('#joystickKnob');
    const move = event => {
      if (joystick.pointerId !== event.pointerId) return;
      event.preventDefault();
      const bounds = pad.getBoundingClientRect();
      const radius = Math.max(1, Math.min(bounds.width, bounds.height) * 0.35);
      const offsetX = event.clientX - (bounds.left + bounds.width / 2);
      const offsetY = event.clientY - (bounds.top + bounds.height / 2);
      const distance = Math.hypot(offsetX, offsetY);
      const scale = distance > radius ? radius / distance : 1;
      const x = offsetX * scale;
      const y = offsetY * scale;
      joystick.x = x / radius;
      joystick.y = y / radius;
      knob.style.transform = `translate(${x}px, ${y}px)`;
      updateTouchInput();
    };
    const release = event => {
      if (joystick.pointerId !== event.pointerId) return;
      event.preventDefault();
      joystick.pointerId = null;
      joystick.x = 0;
      joystick.y = 0;
      knob.style.transform = 'translate(0, 0)';
      updateTouchInput();
    };
    pad.addEventListener('pointerdown', event => {
      event.preventDefault();
      if (joystick.pointerId !== null) return;
      joystick.pointerId = event.pointerId;
      if (pad.setPointerCapture) pad.setPointerCapture(event.pointerId);
      move(event);
    });
    pad.addEventListener('pointermove', move);
    pad.addEventListener('pointerup', release);
    pad.addEventListener('pointercancel', release);
    pad.addEventListener('lostpointercapture', release);
  }

  function updateTouchInput() {
    const touchState = emptyInput();
    for (const control of activePointers.values()) touchState[control] = true;
    touchState.left ||= joystick.x < -0.24;
    touchState.right ||= joystick.x > 0.24;
    touchState.thrust ||= joystick.y < -0.42;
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
  const soundToggle = document.querySelector('#soundToggle');
  const soundVolume = document.querySelector('#sfxVolume');
  const soundVolumeValue = document.querySelector('#sfxVolumeValue');
  soundToggle.addEventListener('click', () => {
    const muted = audio.toggleMuted();
    soundToggle.textContent = muted ? 'Enable sound effects' : 'Mute sound effects';
    soundToggle.setAttribute('aria-pressed', String(muted));
  });
  soundVolume.addEventListener('input', () => {
    const value = Number(soundVolume.value);
    audio.setVolume(value);
    soundVolumeValue.textContent = `${Math.round(value * 100)}%`;
  });
  document.addEventListener('pointerdown', audio.unlock, { once: true, passive: true });
  document.addEventListener('keydown', audio.unlock, { once: true });
  document.addEventListener('click', event => {
    if (event.target.closest('.character-card, #readyButton, #startButton, #saveSettingsButton')) {
      audio.play('ui');
    }
  });
  if (!audio.isAvailable()) {
    soundToggle.disabled = true;
    soundVolume.disabled = true;
    soundVolumeValue.textContent = 'Unavailable';
  }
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
