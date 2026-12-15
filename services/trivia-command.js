const TriviaPlayer = require('../models/TriviaPlayer');
const engine = require('./trivia-engine');
const { handleJetfightCommand } = require('./jetfight-command');
const { handleSnookerCommand } = require('./snooker-command');

function publicBaseUrl() {
  const configured = process.env.PUBLIC_APP_URL || process.env.RENDER_EXTERNAL_URL;
  if (configured) return configured.replace(/\/+$/, '');
  return `http://localhost:${process.env.PORT || 8090}`;
}

function senderJid(msg) {
  return msg.key.participant || msg.key.remoteJid;
}

function mentionedJid(msg) {
  return msg.message?.extendedTextMessage?.contextInfo?.mentionedJid?.[0] || null;
}

function sameParticipant(left, right) {
  try {
    return engine.normalizeIdentity(left) === engine.normalizeIdentity(right);
  } catch {
    return false;
  }
}

async function sendPrivateLink(sock, jid, link, label) {
  try {
    const sent = await sock.sendMessage(engine.normalizeIdentity(jid), {
      text: `🎮 *Trivia Clash ${label} dashboard*\n\nOpen this private, one-time link within 10 minutes:\n${link}\n\nDo not forward it.`
    });
    return Boolean(sent?.key?.id);
  } catch (error) {
    console.error(`[Trivia] Private ${label} link delivery failed (${error.name || 'Error'}).`);
    return false;
  }
}

function registerTriviaCommand({ registerCommand, getGroupMetadata, isAdmin }) {
  registerCommand('game', async (sock, msg, args, user) => {
    try {
      const action = String(args[0] || 'help').toLowerCase();
      if (action === 'jetfight') {
        return handleJetfightCommand({
          sock,
          msg,
          args: args.slice(1),
          user,
          getGroupMetadata,
          isAdmin
        });
      }
      if (action === 'snooker') {
        return handleSnookerCommand({
          sock,
          msg,
          args: args.slice(1),
          user,
          getGroupMetadata
        });
      }
      const remoteJid = msg.key.remoteJid;
      const hostJid = senderJid(msg);

      if (action === 'help') {
        return [
          '🎮 *Trivia Clash*',
          '',
          '`.game trivia` — create a game in this group.',
          '`.game join CODE` — get your private player dashboard link.',
          '`.game jetfight help` — open Jetfight Arena instructions.',
          '`.game snooker help` — open WIZ SNOOKER instructions.',
          '`.game host` — resend the current host dashboard link.',
          '`.game status` — check the active game.',
          '`.game leaderboard` — view this group’s all-time standings.',
          '`.game transfer @player` — transfer the host role (host or group admin).',
          '',
          'Players must join from this group. Questions come live from Open Trivia Database.'
        ].join('\n');
      }

      if (!remoteJid.endsWith('@g.us')) {
        return '❌ Run this game command in the WhatsApp group where you want to play.';
      }

      const group = await getGroupMetadata(sock, remoteJid);
      if (!group) return '❌ I could not verify this WhatsApp group. Try again when the connection is stable.';
      const sender = group.participants.find(participant => sameParticipant(participant.id, hostJid));
      if (!sender) return '❌ Your WhatsApp group membership could not be verified.';

      if (action === 'trivia') {
        const { room, hostUrl } = await engine.createRoom({
          groupJid: remoteJid,
          botUserId: user._id,
          hostJid,
          hostName: msg.pushName || sender.name || 'Host'
        });
        const hostDelivered = await sendPrivateLink(sock, hostJid, hostUrl, 'host');
        if (!hostDelivered) {
          await engine.cancelRoom(room._id);
          return '❌ I could not deliver your private host link. Enable messages from the bot and run `.game trivia` again.';
        }

        const roomUrl = `${publicBaseUrl()}/trivia.html?room=${room.code}`;
        try {
          const announcement = await sock.sendMessage(remoteJid, {
            text: `🎮 *Trivia Clash is ready!*\n\nRoom code: *${room.code}*\nJoin the live room: ${roomUrl}\n\nPlayers: run *.game join ${room.code}* here, then open the private link I send you.\nThe host dashboard has the round settings and Start button.`
          });
          if (!announcement?.key?.id) throw new Error('WhatsApp did not confirm the group announcement.');
        } catch (error) {
          await engine.cancelRoom(room._id);
          console.error(`[Trivia ${room.code}] Room announcement failed (${error.name || 'Error'}).`);
          return '❌ WhatsApp could not announce the room, so the game was cancelled. Please try again.';
        }
        return null;
      }

      if (action === 'join') {
        const code = String(args[1] || '').toUpperCase();
        if (!/^[A-HJ-NP-Z2-9]{6}$/.test(code)) return '❌ Usage: .game join <6-character room code>';
        const { room, playerUrl } = await engine.createPlayerLink(
          remoteJid,
          code,
          hostJid,
          msg.pushName || sender.name || 'Player'
        );
        const delivered = await sendPrivateLink(sock, hostJid, playerUrl, 'player');
        if (!delivered) {
          return `❌ I could not deliver your private player link. Enable messages from the bot, then run *.game join ${room.code}* again.`;
        }
        return null;
      }

      if (action === 'host') {
        const room = await engine.findActiveRoom(remoteJid);
        if (!room) return '❌ There is no active game in this group.';
        const link = await engine.createHostLink(room.code, hostJid);
        const delivered = await sendPrivateLink(sock, hostJid, link, 'host');
        return delivered
          ? null
          : '❌ I could not deliver the private host link. Enable messages from the bot and try again.';
      }

      if (action === 'status') {
        const room = await engine.findActiveRoom(remoteJid);
        if (!room) return 'ℹ️ There is no active Trivia Clash game in this group.';
        const activePlayers = room.players.filter(player => !player.kicked && player.joinedAt).length;
        return `🎮 *Trivia Clash ${room.code}*\nStatus: ${room.status.replace('_', ' ')}\nPlayers: ${activePlayers}\nOpen: ${publicBaseUrl()}/trivia.html?room=${room.code}`;
      }

      if (action === 'leaderboard') {
        const leaderboard = await engine.getGroupLeaderboard(remoteJid);
        if (!leaderboard.length) return '🏆 This group has no completed Trivia Clash games yet.';
        return `🏆 *Trivia Clash — Group Leaderboard*\n\n${leaderboard.map((player, index) =>
          `${index + 1}. ${player.name} — ${player.score} pts (${player.games} games)`
        ).join('\n')}`;
      }

      if (action === 'transfer') {
        const targetJid = mentionedJid(msg);
        if (!targetJid) return '❌ Mention the new host: .game transfer @player';
        const room = await engine.findActiveRoom(remoteJid);
        if (!room || room.status !== 'waiting') return '❌ Host transfer is only available in a waiting game.';
        const targetMember = group.participants.find(participant => sameParticipant(participant.id, targetJid));
        if (!targetMember) return '❌ The new host must be a current member of this group.';
        const targetPlayer = await TriviaPlayer.findOne({ identityHash: engine.identityHash(targetJid) }).select('_id');
        if (!targetPlayer) return '❌ The new host must first join this game with `.game join ' + room.code + '`.';
        const actorPlayer = await TriviaPlayer.findOne({ identityHash: engine.identityHash(hostJid) }).select('_id');
        const groupAdmin = await isAdmin(sock, remoteJid, sender.id);
        const updated = await engine.transferHost(
          room,
          actorPlayer?._id,
          targetPlayer._id,
          Boolean(groupAdmin)
        );
        const targetLink = await engine.createHostLink(updated.code, targetJid);
        const delivered = await sendPrivateLink(sock, targetJid, targetLink, 'host');
        return delivered
          ? `👑 Hosting was transferred to ${targetMember.name || 'the selected player'}.`
          : '⚠️ Hosting was transferred, but the private link could not be delivered. The new host can run `.game host` after enabling bot messages.';
      }

      return '❌ Unknown game action. Run `.game help` for the available commands.';
    } catch (error) {
      const internalFailure = Boolean(error.code) ||
        error.name === 'MongoError' ||
        error.name === 'MongoServerError' ||
        error.name === 'ValidationError' ||
        error.name === 'CastError' ||
        String(error.name || '').startsWith('Mongoose');
      if (internalFailure) {
        console.error(`[Trivia] WhatsApp command failed (${error.name || 'Error'}).`);
        return '❌ Trivia Clash could not complete that request. Please try again.';
      }
      throw error;
    }
  }, { category: 'games' });
}

module.exports = { registerTriviaCommand };
