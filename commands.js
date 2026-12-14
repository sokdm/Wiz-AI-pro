// This file loads all command parts and exports them
require('./commands_part1');
require('./commands_part2a');
require('./commands_part2b');
require('./commands_part3');
require('./commands_part4');
require('./commands_part5');
require('./commands_part6');
require('./commands_part7');

const { commands, registerCommand, antilinkGroups, welcomeGroups, goodbyeGroups, getGroupMetadata, isAdmin, reply } = require('./commands_part1');

const { warnings, bans, filters, antispamGroups, spamTracker, isBanned, getWarnings } = require('./commands_part5');
const { economy, activeGames, getUser, saveEconomy } = require('./commands_part6');
const { registerMediaAICommands } = require('./services/media-ai');
registerMediaAICommands({ commands, registerCommand });

const PluginManager = require('./services/plugin-manager');
const pluginManager = new PluginManager({ commands, registerCommand });
pluginManager.loadAll();
require('./services/trivia-command').registerTriviaCommand({
  registerCommand,
  getGroupMetadata,
  isAdmin
});

registerCommand('plugins', async (sock, msg, args) => {
  const action = args[0]?.toLowerCase();
  const id = args[1]?.toLowerCase();
  if (!action) {
    const plugins = pluginManager.list();
    if (!plugins.length) return 'No plugins are installed.';
    return `🧩 *Plugins*\n\n${plugins.map(plugin =>
      `${plugin.enabled ? '✅' : '⏸️'} ${plugin.name} (${plugin.id}) — ${plugin.commandCount} commands\nPermissions: ${plugin.permissions.join(', ') || 'none'}${plugin.error ? '\nLoad error' : ''}`
    ).join('\n')}\n\nUse .plugins enable|disable <id> or .plugins config <id> <JSON object>.`;
  }
  if (!['enable', 'disable', 'config'].includes(action) || !id) {
    return '❌ Usage: .plugins [enable|disable <id> | config <id> <JSON object>]';
  }
  try {
    if (action === 'enable') {
      const count = await pluginManager.enable(id);
      return `✅ Plugin ${id} enabled with ${count} command(s).`;
    }
    if (action === 'config') {
      const configText = args.slice(2).join(' ').trim();
      if (!configText) return '❌ Provide a JSON configuration object.';
      let config;
      try {
        config = JSON.parse(configText);
      } catch {
        return '❌ Plugin configuration must be valid JSON.';
      }
      await pluginManager.configure(id, config);
      return `✅ Configuration saved for plugin ${id}.`;
    }
    await pluginManager.disable(id);
    return `✅ Plugin ${id} disabled.`;
  } catch (error) {
    console.error(`[plugins] ${action} failed for ${id} (${error.name || 'Error'}).`);
    return `❌ Plugin ${action} failed. Check server logs for the plugin error.`;
  }
}, { category: 'owner', ownerOnly: true });

registerCommand('level', async (sock, msg, args, user) => {
  const level = Math.floor((user.stats?.xp || 0) / 100) + 1;
  const xp = user.stats?.xp || 0;
  return `📊 *Level:* ${level}\n✨ *XP:* ${xp}\n🎯 *Next level:* ${(level * 100) - xp} XP`;
}, { category: 'economy' });

registerCommand('leaderboard', async (sock, msg, args, user) => {
  return '🏆 Leaderboard data is stored per account. Use .top to view the current economy ranking.';
}, { category: 'economy', public: false });

registerCommand('news', async (sock, msg, args, user) => {
  const { openRouterResponses } = require('./services/openrouter');
  const query = args.join(' ') || 'latest important news';
  try {
    const result = await openRouterResponses({
      input: `Find and summarize the latest reliable news about: ${query}. Include publication names and source links. Clearly mark if no current result is available.`,
      tool: 'web_search'
    });
    return `📰 *Live News: ${query}*\n\n${result.text}`;
  } catch (error) {
    return `❌ ${error.publicMessage || error.message || 'Live news unavailable.'}`;
  }
}, { category: 'utility' });

registerCommand('google', async (sock, msg, args, user) => {
  const { openRouterResponses } = require('./services/openrouter');
  const query = args.join(' ').trim();
  if (!query) return '❌ Usage: .google <search query>';
  try {
    const result = await openRouterResponses({
      input: `Search the web for: ${query}. Return a concise answer with titles and source URLs.`,
      tool: 'web_search'
    });
    return `🔎 *Google Search via OpenRouter*\n\n${result.text}`;
  } catch (error) {
    return `❌ ${error.publicMessage || error.message || 'Web search unavailable.'}`;
  }
}, { category: 'utility' });

registerCommand('web', async (sock, msg, args, user) => {
  const { openRouterResponses } = require('./services/openrouter');
  const input = args.join(' ').trim();
  if (!input) return '❌ Usage: .web <URL or topic>';
  const urlMatch = input.match(/^https?:\/\/\S+/i);
  try {
    const result = await openRouterResponses({
      input: urlMatch
        ? `Fetch and summarize this URL: ${urlMatch[0]}`
        : `Search and summarize live information about: ${input}`,
      tool: urlMatch ? 'web_fetch' : 'web_search'
    });
    return `🌐 *Web Result*\n\n${result.text}`;
  } catch (error) {
    return `❌ ${error.publicMessage || error.message || 'Web retrieval unavailable.'}`;
  }
}, { category: 'utility' });

registerCommand('crypto', async (sock, msg, args, user) => {
  const axios = require('axios');
  const coin = (args[0] || 'bitcoin').toLowerCase();
  try {
    const response = await axios.get(`https://api.coingecko.com/api/v3/simple/price`, {
      params: { ids: coin, vs_currencies: 'usd', include_24hr_change: 'true' },
      timeout: 30000
    });
    const data = response.data[coin];
    if (!data) return '❌ Unknown cryptocurrency. Try .crypto bitcoin.';
    const change = data.usd_24h_change?.toFixed(2) || 'N/A';
    return `💹 *${coin.toUpperCase()}*\nPrice: $${data.usd}\n24h change: ${change}%`;
  } catch {
    return '❌ Crypto market provider unavailable.';
  }
}, { category: 'utility' });

registerCommand('shorten', async (sock, msg, args, user) => {
  const url = args[0];
  if (!url) return '❌ Usage: .shorten <url>';
  if (!/^https?:\/\//i.test(url)) return '❌ Provide a valid http(s) URL.';
  return '❌ .shorten cannot use OpenRouter; URL shortening is not an available OpenRouter capability.';
}, { category: 'utility', public: false });

registerCommand('whois', async (sock, msg, args, user) => {
  const axios = require('axios');
  const domain = args[0]?.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!domain) return '❌ Usage: .whois <domain>';
  try {
    const response = await axios.get(`https://rdap.org/domain/${encodeURIComponent(domain)}`, { timeout: 30000 });
    const name = response.data.ldhName || domain;
    const status = (response.data.status || []).join(', ') || 'unknown';
    return `🌐 *WHOIS/RDAP:* ${name}\nStatus: ${status}`;
  } catch {
    return '❌ Domain lookup unavailable or the domain was not found.';
  }
}, { category: 'utility' });

registerCommand('anime', async (sock, msg, args, user) => {
  const axios = require('axios');
  const query = args.join(' ').trim();
  if (!query) return '❌ Usage: .anime <title>';
  try {
    const response = await axios.get('https://api.jikan.moe/v4/anime', {
      params: { q: query, limit: 1 },
      timeout: 30000
    });
    const anime = response.data.data?.[0];
    if (!anime) return '❌ No anime found.';
    return `🎌 *${anime.title}*\n⭐ ${anime.score || 'N/A'}\nEpisodes: ${anime.episodes || 'N/A'}\n${anime.url}`;
  } catch {
    return '❌ Anime provider unavailable.';
  }
}, { category: 'media' });

module.exports = {
  commands,
  registerCommand,
  antilinkGroups,
  welcomeGroups,
  goodbyeGroups,
  getGroupMetadata,
  isAdmin,
  reply,
  warnings,
  bans,
  filters,
  antispamGroups,
  spamTracker,
  isBanned,
  getWarnings,
  economy,
  activeGames,
  getUser,
  saveEconomy
};
