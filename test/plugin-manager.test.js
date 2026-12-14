const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const PluginManager = require('../services/plugin-manager');

function makeTempDirectory() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'wiz-plugin-test-'));
}

function makeManager(directory, commands = {}) {
  const settingsFile = path.join(directory, 'data', 'plugins.json');
  const registerCommand = (name, handler, options) => {
    commands[name] = { handler, ...options };
  };
  const logger = { error() {} };
  return {
    commands,
    manager: new PluginManager({
      commands,
      registerCommand,
      directory: path.join(directory, 'plugins'),
      settingsFile,
      logger
    })
  };
}

test('plugin failures roll back partial registrations and do not stop other plugins', () => {
  const directory = makeTempDirectory();
  try {
    const plugins = path.join(directory, 'plugins');
    fs.mkdirSync(plugins);
    fs.writeFileSync(path.join(plugins, 'broken.js'), `module.exports = {
      id: 'broken-plugin', name: 'Broken', permissions: [], enabledByDefault: true,
      register({ registerCommand }) {
        registerCommand('temporary', () => 'temporary');
        registerCommand('already-used', () => 'collision');
      }
    };`);
    fs.writeFileSync(path.join(plugins, 'healthy.js'), `module.exports = {
      id: 'healthy-plugin', name: 'Healthy', permissions: [], enabledByDefault: true,
      register({ registerCommand }) { registerCommand('healthy', () => 'ok'); }
    };`);
    const { commands, manager } = makeManager(directory, {
      'already-used': { handler: () => 'existing' }
    });

    manager.loadAll();

    assert.equal(commands.temporary, undefined);
    assert.equal(commands['already-used'].handler(), 'existing');
    assert.equal(commands.healthy.handler(), 'ok');
    assert.equal(manager.list().find(plugin => plugin.id === 'healthy-plugin').enabled, true);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('plugin enable and disable persist state and remove its commands', async () => {
  const directory = makeTempDirectory();
  try {
    const plugins = path.join(directory, 'plugins');
    fs.mkdirSync(plugins);
    fs.writeFileSync(path.join(plugins, 'sample.js'), `module.exports = {
      id: 'sample-plugin', name: 'Sample', permissions: [],
      register({ registerCommand }) { registerCommand('sample', () => 'ok'); }
    };`);
    const { commands, manager } = makeManager(directory);

    manager.loadAll();
    assert.equal(commands.sample, undefined);
    await manager.enable('sample-plugin');
    assert.equal(commands.sample.pluginId, 'sample-plugin');
    await manager.disable('sample-plugin');
    assert.equal(commands.sample, undefined);

    const restarted = makeManager(directory);
    restarted.manager.loadAll();
    assert.equal(restarted.commands.sample, undefined);
    assert.equal(restarted.manager.list()[0].enabled, false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('plugin configuration is validated and applied when reloaded', async () => {
  const directory = makeTempDirectory();
  try {
    const plugins = path.join(directory, 'plugins');
    fs.mkdirSync(plugins);
    fs.writeFileSync(path.join(plugins, 'configured.js'), `module.exports = {
      id: 'configured-plugin', name: 'Configured', permissions: [], enabledByDefault: true,
      defaultConfig: { response: 'default' },
      validateConfig(config) { return typeof config.response === 'string' ? config : false; },
      register({ registerCommand, config }) {
        registerCommand('configured', () => config.response);
      }
    };`);
    const { commands, manager } = makeManager(directory);

    manager.loadAll();
    assert.equal(commands.configured.handler(), 'default');
    await manager.configure('configured-plugin', { response: 'custom' });
    assert.equal(commands.configured.handler(), 'custom');
    await assert.rejects(manager.configure('configured-plugin', { response: 1 }));
    assert.equal(commands.configured.handler(), 'custom');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
