const CATEGORY_PRESENTATION = Object.freeze({
  group: ['👥', 'GROUP MANAGEMENT'],
  moderation: ['🛡️', 'MODERATION'],
  ai: ['🧠', 'AI & SMART TOOLS'],
  media: ['🎞️', 'MEDIA'],
  economy: ['💰', 'ECONOMY'],
  games: ['🎮', 'GAMES'],
  fun: ['🎭', 'FUN'],
  utility: ['🛠️', 'UTILITY'],
  owner: ['👑', 'OWNER TOOLS'],
  info: ['ℹ️', 'INFORMATION'],
  other: ['📌', 'OTHER']
});

function listPublicCommands(commands) {
  return Object.entries(commands)
    .filter(([, command]) => command.public !== false)
    .sort(([a], [b]) => a.localeCompare(b));
}

function buildCommandMenu(commands) {
  const publicCommands = listPublicCommands(commands);
  const categories = new Map();

  for (const [name, command] of publicCommands) {
    const category = String(command.category || 'other').toLowerCase();
    if (!categories.has(category)) categories.set(category, []);
    const access = command.ownerOnly ? ' 🔐' : command.adminOnly ? ' 🛡️' : '';
    categories.get(category).push(`• .${name}${access}`);
  }

  const orderedCategories = Array.from(categories.entries()).sort(([a], [b]) => {
    const order = Object.keys(CATEGORY_PRESENTATION);
    const left = order.indexOf(a);
    const right = order.indexOf(b);
    return (left === -1 ? order.length : left) - (right === -1 ? order.length : right) || a.localeCompare(b);
  });

  const sections = orderedCategories.map(([category, entries]) => {
    const [icon, label] = CATEGORY_PRESENTATION[category] || CATEGORY_PRESENTATION.other;
    return `*${icon} ${label}*\n${entries.join('\n')}`;
  });

  return `🤖 *WIZ AI PRO — COMMAND MENU*\n_${publicCommands.length} available commands_\n\n${sections.join('\n\n')}\n\n🛡️ = Group admins only  •  🔐 = Workspace owner only\nUse *.help <command>* for command access details.`;
}

function buildCommandHelp(commands, name) {
  const normalizedName = String(name || '').replace(/^\./, '').toLowerCase();
  const command = commands[normalizedName];
  if (!command || command.public === false) return `❌ Command .${normalizedName || '?'} is not available.`;

  const access = command.ownerOnly
    ? 'Workspace owner only'
    : command.adminOnly
      ? 'Group admins only'
      : 'Available to workspace users';
  return `🤖 *.${normalizedName}*\nCategory: ${command.category || 'other'}\nAccess: ${access}`;
}

module.exports = { listPublicCommands, buildCommandMenu, buildCommandHelp };
