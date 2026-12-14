const { app, activeSessions, authMiddleware, activeSockets } = require('./server_part1');
const { createWhatsAppSession } = require('./server_part3');
const User = require('./models/User');
const { commands } = require('./commands');
const jwt = require('jsonwebtoken');
const axios = require('axios');

// ==================== AUTH ROUTES ====================

app.post('/api/auth/register', async (req, res) => {
  try {
    const { username, email, password } = req.body;
    if (!username || !email || !password || password.length < 8) {
      return res.status(400).json({ error: 'Username, valid email and password (8+ characters) are required' });
    }
    const existingUser = await User.findOne({ $or: [{ email }, { username }] });
    if (existingUser) {
      return res.status(400).json({ error: 'User already exists' });
    }
    const user = new User({
      username,
      email,
      password,
      botSettings: {
        autoReply: true,
        welcomeMessage: true,
        antiDelete: false,
        autoRead: true,
        aiMode: true
      }
    });
    await user.save();
    if (!process.env.JWT_SECRET) return res.status(500).json({ error: 'JWT_SECRET is not configured' });
    const token = jwt.sign({ userId: user._id }, process.env.JWT_SECRET, { expiresIn: '7d' });
    res.json({ token, user: { id: user._id, username, email } });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    if (!process.env.JWT_SECRET) return res.status(500).json({ error: 'JWT_SECRET is not configured' });
    const identifier = username?.trim();
    if (!identifier || !password) return res.status(400).json({ error: 'Username and password are required' });
    const user = await User.findOne({
      $or: [{ username: identifier }, { email: identifier }]
    });
    if (!user) return res.status(400).json({ error: 'Invalid credentials' });
    const isMatch = await user.comparePassword(password);
    if (!isMatch) return res.status(400).json({ error: 'Invalid credentials' });
    const token = jwt.sign({ userId: user._id }, process.env.JWT_SECRET, { expiresIn: '7d' });
    res.json({
      token,
      user: {
        id: user._id,
        username: user.username,
        email: user.email,
        whatsappSession: user.whatsappSession,
        botSettings: user.botSettings,
        serverSelection: user.serverSelection,
        subscription: user.subscription
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/auth/me', authMiddleware, async (req, res) => {
  res.json({
    user: {
      id: req.user._id,
      username: req.user.username,
      email: req.user.email,
      phoneNumber: req.user.phoneNumber,
      whatsappSession: req.user.whatsappSession,
      botSettings: req.user.botSettings,
      stats: req.user.stats,
      serverSelection: req.user.serverSelection,
      subscription: req.user.subscription
    }
  });
});

// ==================== WHATSAPP ROUTES ====================

app.post('/api/whatsapp/pair', authMiddleware, async (req, res) => {
  try {
    const { phoneNumber } = req.body;
    if (!phoneNumber || phoneNumber.length < 10) {
      return res.status(400).json({ error: 'Valid phone number required' });
    }
    await createWhatsAppSession(req.user._id, phoneNumber, res);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/whatsapp/status/:sessionId', authMiddleware, async (req, res) => {
  try {
    const { sessionId } = req.params;
    const session = activeSessions.get(sessionId);
    if (!session) {
      const user = await User.findById(req.user._id);
      return res.json({
        status: user.whatsappSession?.connected ? 'connected' : 'disconnected',
        connected: user.whatsappSession?.connected || false,
        phone: user.whatsappSession?.phone
      });
    }
    res.json({
      status: session.status,
      phone: session.phoneNumber,
      pairingCode: session.pairingCode,
      qrCode: session.qrCode,
      connected: session.status === 'connected'
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/whatsapp/disconnect', authMiddleware, async (req, res) => {
  try {
    const session = activeSessions.get(req.user.whatsappSession?.sessionId);
    if (session) {
      try {
        await session.sock.logout();
      } catch (e) {}
      activeSessions.delete(req.user.whatsappSession.sessionId);
    }
    await User.findByIdAndUpdate(req.user._id, {
      'whatsappSession.connected': false,
      'whatsappSession.sessionId': null
    });
    res.json({ message: 'Disconnected successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/whatsapp/settings', authMiddleware, async (req, res) => {
  try {
    const {
      autoReply, welcomeMessage, antiDelete, autoRead, aiMode,
      privateChatAutoReply, groupAutoReply, personality,
      systemInstructions, allowedChats
    } = req.body;
    const allowed = Array.isArray(allowedChats)
      ? allowedChats.filter(jid => typeof jid === 'string').slice(0, 100)
      : req.user.botSettings.allowedChats || [];
    await User.findByIdAndUpdate(req.user._id, {
      'botSettings.autoReply': autoReply,
      'botSettings.welcomeMessage': welcomeMessage,
      'botSettings.antiDelete': antiDelete,
      'botSettings.autoRead': autoRead,
      'botSettings.aiMode': aiMode,
      'botSettings.privateChatAutoReply': privateChatAutoReply,
      'botSettings.groupAutoReply': groupAutoReply,
      'botSettings.personality': personality,
      'botSettings.systemInstructions': systemInstructions,
      'botSettings.allowedChats': allowed
    });
    const user = await User.findById(req.user._id);
    res.json({ message: 'Settings updated', botSettings: user.botSettings });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==================== DASHBOARD ROUTES ====================

app.get('/api/dashboard/stats', authMiddleware, async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    res.json({
      stats: user.stats,
      commands: Object.keys(commands).length,
      uptime: process.uptime(),
      memory: process.memoryUsage(),
      platform: process.platform
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/commands', (req, res) => {
  const commandList = Object.entries(commands).map(([name, cmd]) => ({
    name,
    category: cmd.category,
    adminOnly: cmd.adminOnly || false,
    ownerOnly: cmd.ownerOnly || false
  }));
  res.json({ commands: commandList });
});

app.get('/api/servers', authMiddleware, async (req, res) => {
  const serverOneUrl = process.env.SERVER_ONE_URL;
  const serverTwoUrl = process.env.SERVER_TWO_URL;
  const probe = async (url) => {
    if (!url) return { status: 'offline', ping: 'unavailable' };
    const started = Date.now();
    try {
      await axios.get(url.replace(/\/$/, '') + '/healthz', { timeout: 5000 });
      return { status: 'online', ping: `${Date.now() - started}ms` };
    } catch {
      return { status: 'offline', ping: 'unavailable' };
    }
  };
  const [oneStatus, twoStatus] = await Promise.all([
    probe(serverOneUrl),
    probe(serverTwoUrl)
  ]);
  const servers = [
    {
      id: 'server-one',
      name: 'SERVER ONE',
      location: process.env.SERVER_ONE_LOCATION || 'Primary',
      status: serverOneUrl ? oneStatus.status : 'online',
      endpointConfigured: Boolean(serverOneUrl) || true,
      ping: serverOneUrl ? oneStatus.ping : `${Math.round(process.uptime() * 10) / 10}s uptime`,
      activeUsers: activeSockets.size,
      load: `${Math.round(process.memoryUsage().rss / 1024 / 1024)}MB`
    },
    {
      id: 'server-two',
      name: 'SERVER TWO',
      location: process.env.SERVER_TWO_LOCATION || 'Secondary',
      status: serverTwoUrl ? twoStatus.status : 'offline',
      endpointConfigured: Boolean(serverTwoUrl),
      ping: serverTwoUrl ? twoStatus.ping : 'unavailable'
    }
  ];
  res.json({
    servers,
    current: req.user.serverSelection?.serverId || 'server-one'
  });
});

app.post('/api/servers/select', authMiddleware, async (req, res) => {
  const { serverId } = req.body;
  if (!['server-one', 'server-two'].includes(serverId)) {
    return res.status(400).json({ error: 'Unknown server' });
  }
  if (serverId === 'server-two' && !process.env.SERVER_TWO_URL) {
    return res.status(409).json({ error: 'SERVER TWO is offline or not configured' });
  }
  if (serverId === 'server-two') {
    try {
      await axios.get(process.env.SERVER_TWO_URL.replace(/\/$/, '') + '/healthz', { timeout: 5000 });
    } catch {
      return res.status(409).json({ error: 'SERVER TWO is currently offline' });
    }
  }
  const user = await User.findByIdAndUpdate(req.user._id, {
    'serverSelection.serverId': serverId,
    'serverSelection.selectedAt': new Date()
  }, { new: true });
  res.json({
    message: 'Server selection saved',
    serverId,
    current: user.serverSelection.serverId
  });
});

// ==================== HEALTH CHECK (Keep-Alive) ====================

app.get('/health', (req, res) => {
  res.json({
    status: 'online',
    bot: 'Wiz AI Pro',
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
    memory: process.memoryUsage(),
    activeSessions: activeSockets.size
  });
});

app.get('/healthz', (req, res) => {
  res.json({ status: 'ok' });
});

// ==================== START SERVER ====================

const PORT = process.env.PORT || 8090;

app.listen(PORT, () => {
  console.log(`
╔════════════════════════════════════╗
║     🤖 WIZ AI PRO SERVER 🤖        ║
║                                    ║
║  ✅ Server running on port ${PORT}     ║
║  📱 WhatsApp Bot Ready             ║
║  🌐 API Endpoints Active           ║
║  🔄 Auto-Reconnect Enabled         ║
║  💓 Keep-Alive Enabled             ║
║                                    ║
║  👑 Created by: WISDOM             ║
╚════════════════════════════════════╝
  `);
  
  // Self-ping to prevent Render idle timeout
  if (process.env.RENDER_EXTERNAL_URL) {
    const selfUrl = process.env.RENDER_EXTERNAL_URL + '/health';
    setInterval(async () => {
      try {
        await axios.get(selfUrl, { timeout: 30000 });
        console.log(`[KeepAlive] Self-ping success at ${new Date().toISOString()}`);
      } catch (err) {
        console.error(`[KeepAlive] Self-ping failed: ${err.message}`);
      }
    }, 10 * 60 * 1000); // Every 10 minutes
    
    console.log(`✅ Self-ping started: ${selfUrl}`);
  }
});

module.exports = {};
