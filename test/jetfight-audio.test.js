const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

class FakeAudioParam {
  constructor() {
    this.value = 0;
    this.targets = [];
  }

  setValueAtTime(value) {
    this.value = value;
  }

  exponentialRampToValueAtTime(value) {
    this.value = value;
  }

  setTargetAtTime(value) {
    this.value = value;
    this.targets.push(value);
  }
}

class FakeAudioNode {
  constructor() {
    this.gain = new FakeAudioParam();
    this.frequency = new FakeAudioParam();
    this.connections = [];
    this.starts = 0;
    this.stops = 0;
  }

  connect(node) {
    this.connections.push(node);
  }

  start() {
    this.starts += 1;
  }

  stop() {
    this.stops += 1;
  }
}

const contexts = [];
class FakeAudioContext {
  constructor() {
    this.currentTime = 1;
    this.state = 'running';
    this.destination = new FakeAudioNode();
    this.nodes = [];
    contexts.push(this);
  }

  createGain() {
    return this.createNode();
  }

  createOscillator() {
    return this.createNode();
  }

  createBiquadFilter() {
    return this.createNode();
  }

  createNode() {
    const node = new FakeAudioNode();
    this.nodes.push(node);
    return node;
  }

  resume() {
    this.state = 'running';
    return Promise.resolve();
  }
}

function createAudio() {
  contexts.length = 0;
  const window = { AudioContext: FakeAudioContext };
  const source = fs.readFileSync(path.join(__dirname, '../public/jetfight-audio.js'), 'utf8');
  vm.runInNewContext(source, { window, console });
  return { audio: window.JetfightAudio, window };
}

test('Jetfight action and match sounds schedule original tones', () => {
  const { audio } = createAudio();
  assert.equal(audio.isAvailable(), true);

  for (const effect of [
    'ui', 'jump', 'boost', 'tag-send', 'tag-hit', 'tagged', 'tag-miss',
    'landing', 'respawn', 'countdown', 'launch', 'victory', 'defeat'
  ]) {
    audio.play(effect);
  }

  const context = contexts[0];
  const oscillators = context.nodes.filter(node => node.starts);
  assert.ok(oscillators.length >= 15);
  assert.ok(oscillators.every(node => node.stops === 1));
});

test('Jetfight sound volume, mute and jetpack hum can be controlled', () => {
  const { audio } = createAudio();
  audio.setVolume(0.7);
  audio.setThruster(true);
  audio.setThruster(false);

  const context = contexts[0];
  const master = context.nodes[0];
  const engineEnvelope = context.nodes.find(node => node.gain.targets.length === 2);
  assert.equal(master.gain.value, 0.7);
  assert.deepEqual(engineEnvelope.gain.targets, [0.13, 0.0001]);
  assert.equal(audio.toggleMuted(), true);
  assert.equal(master.gain.value, 0);
  assert.equal(audio.isMuted(), true);
});

test('Jetfight sound controls report unsupported Web Audio without throwing', () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/jetfight-audio.js'), 'utf8');
  const window = {};
  vm.runInNewContext(source, { window, console });
  assert.equal(window.JetfightAudio.isAvailable(), false);
  assert.doesNotThrow(() => {
    window.JetfightAudio.play('jump');
    window.JetfightAudio.setThruster(true);
  });
});
