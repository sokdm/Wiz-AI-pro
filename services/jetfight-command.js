const engine = require('./jetfight-engine');

function publicBaseUrl() {
  const configured = process.env.PUBLIC_APP_URL || process.env.RENDER_EXTERNAL_URL;
  if (configured) return configured.replace(/\/+$/, '');
  return `http://localhost:${process.env.PORT || 8090}`;
}

function senderJid(msg) {
  return msg.key.participant || msg.key.remoteJid;
}

function sameParticipant(left, right) {
  try {
    return engine.normalizeIdentity(left) === engine.normalizeIdentity(right);
  } catch {
    return false;
  }
}

async function sendPrivateLink(sock, jid, link, label) {
  const sent = await sock.sendMessage(engine.normalizeIdentity(jid), {
    text: `🚀 *Jetfight Arena ${label} link*\n\nOpen this private, one-use link within 10 minutes:\n${link}\n\nDo not forward it.`,
    linkPreview: null
  });
  return Boolean(sent?.key?.id);
}

function formatStatus(room) {
  const activePlayers = room.players.filter(player => !player.kicked && !player.leftAt);
  return [
    `🚀 *JETFIGHT ARENA — ${room.code}*`,
    `Status: ${room.status.replace(/_/g, ' ')}`,
    `Players: ${activePlayers.length}/${room.maxPlayers}`,
    `Arena: ${room.arena === 'neon-hangar' ? 'Neon Hangar' : room.arena}`
  ].join('\n');
}

async function handleJetfightCommand({ sock, msg, args, user, getGroupMetadata }) {
  const action = String(args[0] || 'create').toLowerCase();
  const remoteJid = msg.key.remoteJid;
  const sender = senderJid(msg);

  if (action === 'help') {
    return [
      '🚀 *JETFight ARENA*',
      '',
      '`.game jetfight` — open a new arena in this group.',
      '`.game jetfight join ROOM_CODE` — reserve your seat and get a private link.',
      '`.game jetfight status` — check this group’s active arena.',
      '`.game jetfight host` — resend the host’s private link.',
      '',
      'Open the private link WIZ sends you to enter the lobby. Up to 12 players can join.'
    ].join('\n');
  }

  if (!remoteJid.endsWith('@g.us')) {
    return '❌ Run Jetfight Arena commands in the WhatsApp group where you want to play.';
  }
  const group = await getGroupMetadata(sock, remoteJid);
  if (!group) return '❌ I could not verify this WhatsApp group. Try again when the connection is stable.';
  const participant = group.participants.find(member => sameParticipant(member.id, sender));
  if (!participant) return '❌ Your WhatsApp group membership could not be verified.';

  if (action === 'join') {
    const code = String(args[1] || '').toUpperCase();
    if (!/^[A-HJ-NP-Z2-9]{6}$/.test(code)) {
      return '❌ Usage: .game jetfight join <6-character room code>';
    }
    const { room, playerUrl } = await engine.createPlayerLink(
      remoteJid,
      code,
      sender,
      msg.pushName || participant.name || 'Player'
    );
    try {
      const delivered = await sendPrivateLink(sock, sender, playerUrl, 'player');
      if (!delivered) {
        return `❌ I could not deliver your private link. Enable messages from the bot, then run *.game jetfight join ${room.code}* again.`;
      }
    } catch (error) {
      console.error(`[Jetfight ${room.code}] Private player link delivery failed (${error.name || 'Error'}).`);
      return `❌ I could not deliver your private link. Enable messages from the bot, then run *.game jetfight join ${room.code}* again.`;
    }
    return null;
  }

  if (action === 'status') {
    const room = await engine.findActiveRoom(remoteJid);
    return room ? formatStatus(room) : 'ℹ️ There is no active Jetfight Arena room in this group.';
  }

  if (action === 'host') {
    const room = await engine.findActiveRoom(remoteJid);
    if (!room) return '❌ There is no active Jetfight Arena room in this group.';
    const link = await engine.createHostLink(room.code, sender);
    try {
      const delivered = await sendPrivateLink(sock, sender, link, 'host');
      return delivered ? null : '❌ I could not deliver the host link. Enable messages from the bot and try again.';
    } catch (error) {
      console.error(`[Jetfight ${room.code}] Private host link delivery failed (${error.name || 'Error'}).`);
      return '❌ I could not deliver the host link. Enable messages from the bot and try again.';
    }
  }

  if (action !== 'create') {
    return '❌ Unknown Jetfight action. Run `.game jetfight help` for instructions.';
  }

  const { room, hostUrl } = await engine.createRoom({
    groupJid: remoteJid,
    botUserId: user._id,
    hostJid: sender,
    hostName: msg.pushName || participant.name || 'Host'
  });
  try {
    const delivered = await sendPrivateLink(sock, sender, hostUrl, 'host');
    if (!delivered) {
      await engine.cancelRoom(room._id, room.hostPlayerId);
      return '❌ I could not deliver your private host link. Enable messages from the bot and run `.game jetfight` again.';
    }

    const announcement = await sock.sendMessage(remoteJid, {
      text: [
        '🚀 *JETFight ARENA*',
        '',
        'A new arena is open!',
        `Room: *${room.code}*`,
        `Join the lobby: ${publicBaseUrl()}/jetfight.html?room=${encodeURIComponent(room.code)}`,
        `Players: 1/${room.maxPlayers}`,
        '',
        `To join securely, run *.game jetfight join ${room.code}* here. WIZ will send your private lobby link.`,
        'Get ready for the match!'
      ].join('\n')
    });
    if (!announcement?.key?.id) throw new Error('WhatsApp did not confirm the group announcement.');
  } catch (error) {
    await engine.cancelRoom(room._id, room.hostPlayerId);
    console.error(`[Jetfight ${room.code}] Room announcement failed (${error.name || 'Error'}).`);
    return '❌ WhatsApp could not announce the room, so it was cancelled. Please try again.';
  }

  return null;
}

module.exports = { handleJetfightCommand };
