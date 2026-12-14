const fs = require('fs');
const path = require('path');

class PluginManager {
  constructor({ commands, registerCommand, directory, settingsFile, logger = console }) {
    this.commands = commands;
    this.registerCommand = registerCommand;
    this.directory = directory || path.join(__dirname, '..', 'plugins');
    this.settingsFile = settingsFile || path.join(__dirname, '..', 'data', 'plugins.json');
    this.logger = logger;
    this.manifests = new Map();
    this.active = new Map();
    this.failures = new Map();
    this.settings = {};
    this.settingsReadable = true;
  }

  readSettings() {
    if (!fs.existsSync(this.settingsFile)) return;
    try {
      this.settings = JSON.parse(fs.readFileSync(this.settingsFile, 'utf8'));
      if (!this.settings || typeof this.settings !== 'object' || Array.isArray(this.settings)) {
        throw new Error('Invalid plugin settings format');
      }
    } catch (error) {
      this.settingsReadable = false;
      this.settings = {};
      this.logger.error('[plugins] Settings could not be read; plugins will remain disabled.');
    }
  }

  loadAll() {
    this.readSettings();
    if (!fs.existsSync(this.directory)) return this.list();

    let files;
    try {
      files = fs.readdirSync(this.directory)
      .filter(file => file.endsWith('.js') && !file.startsWith('_'))
      .sort();
    } catch (error) {
      this.logger.error(`[plugins] Plugin directory could not be read (${error.name || 'Error'}).`);
      return this.list();
    }
    for (const file of files) {
      const filePath = path.join(this.directory, file);
      let plugin;
      try {
        plugin = require(filePath);
        this.validateManifest(plugin);
        if (this.manifests.has(plugin.id)) {
          throw new Error('Duplicate plugin id');
        }
        this.manifests.set(plugin.id, plugin);
        const storedEnabled = this.settings[plugin.id]?.enabled;
        const enabled = this.settingsReadable &&
          (storedEnabled === true || (storedEnabled === undefined && plugin.enabledByDefault === true));
        if (enabled) this.activate(plugin);
      } catch (error) {
        const id = plugin?.id || file;
        this.failures.set(id, 'load_failed');
        this.logger.error(`[plugins] Plugin ${id} could not be loaded (${error.name || 'Error'}).`);
      }
    }
    return this.list();
  }

  validateManifest(plugin) {
    if (!plugin || typeof plugin !== 'object' ||
        typeof plugin.id !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(plugin.id) ||
        typeof plugin.name !== 'string' || typeof plugin.register !== 'function') {
      throw new Error('Invalid plugin manifest');
    }
    if (!Array.isArray(plugin.permissions) ||
        plugin.permissions.some(permission => typeof permission !== 'string')) {
      throw new Error('Plugin permissions must be declared as an array');
    }
    if (plugin.defaultConfig !== undefined &&
        (!plugin.defaultConfig || typeof plugin.defaultConfig !== 'object' || Array.isArray(plugin.defaultConfig))) {
      throw new Error('Plugin defaultConfig must be an object');
    }
    if (plugin.validateConfig !== undefined && typeof plugin.validateConfig !== 'function') {
      throw new Error('Plugin validateConfig must be a function');
    }
  }

  activate(plugin) {
    if (this.active.has(plugin.id)) return this.active.get(plugin.id).commands.length;
    const registered = [];
    const declaredPermissions = new Set(plugin.permissions);
    const scopedRegister = (name, handler, options = {}) => {
      const normalizedName = String(name).toLowerCase();
      if (this.commands[normalizedName]) {
        throw new Error(`Command collision: ${normalizedName}`);
      }
      const requestedPermissions = options.permissions || [];
      if (!Array.isArray(requestedPermissions) ||
          requestedPermissions.some(permission => !declaredPermissions.has(permission))) {
        throw new Error(`Undeclared permission for command ${normalizedName}`);
      }
      if (typeof handler !== 'function') throw new Error(`Invalid handler for ${normalizedName}`);
      this.registerCommand(normalizedName, handler, {
        ...options,
        pluginId: plugin.id,
        permissions: requestedPermissions
      });
      registered.push(normalizedName);
    };

    try {
      const storedConfig = this.settings[plugin.id]?.config;
      const config = storedConfig && typeof storedConfig === 'object' && !Array.isArray(storedConfig)
        ? storedConfig
        : plugin.defaultConfig || {};
      const registration = plugin.register({
        registerCommand: scopedRegister,
        config: Object.freeze({ ...config }),
        permissions: Object.freeze([...plugin.permissions])
      });
      if (registration && typeof registration.then === 'function') {
        throw new Error('Plugin registration must be synchronous');
      }
      this.active.set(plugin.id, { commands: registered });
      this.failures.delete(plugin.id);
      return registered.length;
    } catch (error) {
      for (const name of registered) {
        if (this.commands[name]?.pluginId === plugin.id) delete this.commands[name];
      }
      throw error;
    }
  }

  async enable(id) {
    const plugin = this.manifests.get(id);
    if (!plugin) throw new Error('Unknown plugin');
    if (this.active.has(id)) return this.active.get(id).commands.length;
    const count = this.activate(plugin);
    const previous = this.settings[id];
    this.settings[id] = { ...(previous || {}), enabled: true };
    try {
      this.writeSettings();
    } catch (error) {
      this.deactivate(id);
      if (previous) this.settings[id] = previous;
      else delete this.settings[id];
      throw error;
    }
    return count;
  }

  async disable(id) {
    const plugin = this.manifests.get(id);
    if (!plugin) throw new Error('Unknown plugin');
    const wasActive = this.active.has(id);
    if (wasActive && typeof plugin.onDisable === 'function') await plugin.onDisable();
    const previous = this.settings[id];
    this.settings[id] = { ...(previous || {}), enabled: false };
    try {
      this.writeSettings();
    } catch (error) {
      if (previous) this.settings[id] = previous;
      else delete this.settings[id];
      throw error;
    }
    this.deactivate(id);
  }

  async configure(id, config) {
    const plugin = this.manifests.get(id);
    if (!plugin) throw new Error('Unknown plugin');
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
      throw new Error('Plugin configuration must be a JSON object');
    }
    if (JSON.stringify(config).length > 8192) {
      throw new Error('Plugin configuration is too large');
    }
    let nextConfig = config;
    if (typeof plugin.validateConfig === 'function') {
      const validated = plugin.validateConfig(config);
      if (validated === false) throw new Error('Plugin configuration is invalid');
      if (validated && typeof validated === 'object' && !Array.isArray(validated)) {
        nextConfig = validated;
      }
    }
    const previous = this.settings[id];
    const wasActive = this.active.has(id);
    if (wasActive && typeof plugin.onDisable === 'function') await plugin.onDisable();
    if (wasActive) this.deactivate(id);

    this.settings[id] = { ...(previous || {}), config: nextConfig };
    try {
      if (wasActive) this.activate(plugin);
      this.writeSettings();
    } catch (error) {
      this.deactivate(id);
      if (previous) this.settings[id] = previous;
      else delete this.settings[id];
      if (wasActive) {
        try {
          this.activate(plugin);
        } catch (rollbackError) {
          this.logger.error(`[plugins] Rollback failed for ${id} (${rollbackError.name || 'Error'}).`);
        }
      }
      throw error;
    }
  }

  deactivate(id) {
    const state = this.active.get(id);
    if (!state) return;
    for (const name of state.commands) {
      if (this.commands[name]?.pluginId === id) delete this.commands[name];
    }
    this.active.delete(id);
  }

  writeSettings() {
    fs.mkdirSync(path.dirname(this.settingsFile), { recursive: true });
    fs.writeFileSync(this.settingsFile, JSON.stringify(this.settings, null, 2), 'utf8');
  }

  list() {
    return [...this.manifests.values()].map(plugin => ({
      id: plugin.id,
      name: plugin.name,
      permissions: [...plugin.permissions],
      enabled: this.active.has(plugin.id),
      commandCount: this.active.get(plugin.id)?.commands.length || 0,
      error: this.failures.get(plugin.id) || null
    }));
  }
}

module.exports = PluginManager;
