const engine = require('./snooker-engine');

function publicBaseUrl() {
  const configured = process.env.PUBLIC_APP_URL || process.env.RENDER_EXTERNAL_URL;
  return configured ? configured.replace(/\/+$/, '') : `http://localhost:${process.env.PORT || 8090}`;
}
function senderJid(msg) { return msg.key.participant || msg.key.remoteJid; }
function sameParticipant(left, right) {
  try { return engine.normalizeIdentity(left) === engine.normalizeIdentity(right); }
  catch { return false; }
}
async function sendPrivateLink(sock, jid, url, role) {
  try {
    const sent = await sock.sendMessage(engine.normalizeIdentity(jid), {
      text: `🎱 *WIZ SNOOKER ${role} link*\n\nOpen this private, one-time link within 10 minutes:\n${url}\n\nDo not forward it.`,
      linkPreview: null
    });
    return Boolean(sent?.key?.id);
  } catch (error) {
    console.error(`[Snooker] Private ${role} link delivery failed (${error.name || 'Error'}).`);
    return false;
  }
}

async function handleSnookerCommand({ sock, msg, args, user, getGroupMetadata, isAdmin }) {
  const action = String(args[0] || 'create').toLowerCase();
  const remoteJid = msg.key.remoteJid;
  const sender = senderJid(msg);
  if (action === 'help') return [
    '🎱 *WIZ SNOOKER*', '',
    '`.game snooker` — create a public best-of-3 match.',
    '`.game snooker create private 5` — create a private best-of-5 match.',
    '`.game snooker join CODE` — take the second player seat.',
    '`.game snooker watch CODE` — get a read-only link for a public room.',
    '`.game snooker status` — check your group’s active room.',
    '`.game snooker host` — resend your player link.',
    '`.game snooker leave` — leave a waiting room.',
    '`.game snooker leaderboard` — see group results.', '',
    '`.game snooker stop` - stop the active room (host or group admin).',
    'Both players open their private links, ready up, then either player can start the match and edit lobby settings.'
  ].join('\n');

  if (!remoteJid?.endsWith('@g.us')) return '❌ Run WIZ SNOOKER commands in the WhatsApp group where you want to play.';
  const group = await getGroupMetadata(sock, remoteJid);
  if (!group) return '❌ I could not verify this WhatsApp group. Please try again when the connection is stable.';
  const participant = group.participants.find(member => sameParticipant(member.id, sender));
  if (!participant) return '❌ Your WhatsApp group membership could not be verified.';
  const displayName = msg.pushName || participant.name || 'Player';

  if (['create', 'public', 'private'].includes(action)) {
    const visibility = action === 'private' || args.includes('private') ? 'private' : 'public';
    const bestOf = Number(args.slice(1).find(value => ['1', '3', '5', '7'].includes(String(value))) || 3);
    const { room, hostUrl } = await engine.createRoom({
      groupJid: remoteJid, botUserId: user._id, hostJid: sender, hostName: displayName, visibility, bestOf
    });
    if (!await sendPrivateLink(sock, sender, hostUrl, 'player')) {
      await engine.leaveRoom(room, sender);
      return '❌ I could not deliver your private link. Enable messages from the bot and run `.game snooker` again.';
    }
    try {
      const announcement = await sock.sendMessage(remoteJid, {
        text: [
          '🎱 *WIZ SNOOKER*', '', 'A table is open!',
          `Room code: *${room.code}*`, `Match: best of ${bestOf} · ${visibility}`,
          `Lobby: ${publicBaseUrl()}/snooker.html?room=${encodeURIComponent(room.code)}`,
          `Join as player: *.game snooker join ${room.code}*`,
          visibility === 'public' ? `Watch: *.game snooker watch ${room.code}*` : 'Private room — share the code with invited group members.',
          'Open the private player link WIZ sent you.'
        ].join('\n')
      });
      if (!announcement?.key?.id) throw new Error('WhatsApp did not confirm the Snooker room announcement.');
    } catch (error) {
      await engine.leaveRoom(room, sender);
      console.error(`[Snooker ${room.code}] Group announcement failed (${error.name || 'Error'}).`);
      return '❌ WhatsApp could not announce the room, so it was cancelled. Please try again.';
    }
    return null;
  }

  if (action === 'join') {
    const code = String(args[1] || '').toUpperCase();
    if (!/^[A-HJ-NP-Z2-9]{6}$/.test(code)) return '❌ Usage: `.game snooker join CODE`';
    const { room, playerUrl } = await engine.createPlayerLink(remoteJid, code, sender, displayName);
    if (!await sendPrivateLink(sock, sender, playerUrl, 'player')) {
      return `❌ I could not deliver your player link. Enable messages from the bot, then run .game snooker join ${room.code} again.`;
    }
    return null;
  }

  if (action === 'watch') {
    const code = String(args[1] || '').toUpperCase();
    if (!/^[A-HJ-NP-Z2-9]{6}$/.test(code)) return '❌ Usage: `.game snooker watch CODE`';
    const { spectatorUrl } = await engine.createSpectatorLink(remoteJid, code, sender, displayName);
    return await sendPrivateLink(sock, sender, spectatorUrl, 'spectator')
      ? null : '❌ I could not deliver the spectator link. Enable messages from the bot and try again.';
  }

  if (action === 'status') {
    const room = await engine.findActiveRoom(remoteJid);
    return room
      ? `🎱 *WIZ SNOOKER ${room.code}*\nStatus: ${room.status}\nPlayers: ${room.players.length}/2\nBest of ${room.bestOf}\n${publicBaseUrl()}/snooker.html?room=${room.code}`
      : 'ℹ️ There is no active WIZ SNOOKER room in this group.';
  }

  if (action === 'host') {
    const room = await engine.findActiveRoom(remoteJid);
    if (!room) return '❌ There is no active WIZ SNOOKER room in this group.';
    const link = await engine.createHostLink(room.code, sender);
    return await sendPrivateLink(sock, sender, link, 'player') ? null : '❌ I could not deliver the player link. Enable messages from the bot and try again.';
  }

  if (action === 'leave') {
    const room = await engine.findActiveRoom(remoteJid);
    if (!room) return 'ℹ️ There is no waiting WIZ SNOOKER room in this group.';
    const result = await engine.leaveRoom(room, sender);
    if (!result.left) return 'ℹ️ You do not have a player seat in this room.';
    return result.cancelled ? `⏹️ WIZ SNOOKER ${room.code} was cancelled by the host.` : '👋 You left the waiting Snooker room.';
  }

  if (action === 'stop') {
    const room = await engine.findActiveRoom(remoteJid);
    if (!room) return 'No running WIZ SNOOKER game exists in this group.';
    const groupAdmin = typeof isAdmin === 'function'
      ? Boolean(await isAdmin(sock, remoteJid, participant.id))
      : false;
    await engine.stopRoom(room, sender, groupAdmin);
    return `WIZ SNOOKER ${room.code} has been stopped. The room and player links are closed.`;
  }

  if (action === 'leaderboard') {
    const leaderboard = await engine.getLeaderboard(remoteJid);
    if (!leaderboard.length) return '🏆 No completed Snooker matches are recorded for this group yet.';
    return `🏆 *WIZ SNOOKER — GROUP LEADERBOARD*\n\n${leaderboard.map((entry, index) => `${index + 1}. ${entry.name} — ${entry.wins} wins · highest break ${entry.highestBreak}`).join('\n')}`;
  }
  return '❌ Unknown WIZ SNOOKER action. Run `.game snooker help`.';
}

module.exports = { handleSnookerCommand };
