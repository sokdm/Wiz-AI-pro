(() => {
  const AudioContext = window.AudioContext || window.webkitAudioContext;
  let context = null;
  let output = null;
  let volume = 0.48;
  let muted = false;
  let engineGain = null;
  let engineActive = false;

  function getContext() {
    if (!AudioContext) return null;
    if (!context) {
      context = new AudioContext();
      output = context.createGain();
      output.gain.value = volume;
      output.connect(context.destination);
    }
    return context;
  }

  function unlock() {
    const audio = getContext();
    if (audio?.state === 'suspended') {
      audio.resume().catch(error => console.warn('Jetfight audio could not start:', error));
    }
  }

  function tone(startFrequency, endFrequency, duration, waveform, level, delay = 0) {
    const audio = getContext();
    if (!audio) return;
    const startAt = audio.currentTime + delay;
    const oscillator = audio.createOscillator();
    const envelope = audio.createGain();
    oscillator.type = waveform;
    oscillator.frequency.setValueAtTime(startFrequency, startAt);
    oscillator.frequency.exponentialRampToValueAtTime(Math.max(1, endFrequency), startAt + duration);
    envelope.gain.setValueAtTime(0.0001, startAt);
    envelope.gain.exponentialRampToValueAtTime(Math.max(0.0002, level), startAt + 0.012);
    envelope.gain.exponentialRampToValueAtTime(0.0001, startAt + duration);
    oscillator.connect(envelope);
    envelope.connect(output);
    oscillator.start(startAt);
    oscillator.stop(startAt + duration + 0.025);
  }

  function play(effect, option) {
    switch (effect) {
      case 'ui':
        tone(620, 880, 0.075, 'sine', 0.045);
        break;
      case 'jump':
        tone(190, 520, 0.14, 'triangle', 0.12);
        break;
      case 'boost':
        tone(115, 760, 0.36, 'sawtooth', 0.14);
        tone(250, 1050, 0.22, 'triangle', 0.065, 0.025);
        break;
      case 'tag-send':
        tone(880, 260, 0.16, 'square', 0.07);
        tone(1320, 740, 0.12, 'sine', 0.04, 0.025);
        break;
      case 'tag-hit':
        tone(230, 105, 0.24, 'sawtooth', 0.13);
        tone(510, 1040, 0.16, 'triangle', 0.1, 0.045);
        break;
      case 'tagged':
        tone(190, 72, 0.28, 'sawtooth', 0.14);
        tone(420, 160, 0.2, 'triangle', 0.085, 0.035);
        break;
      case 'tag-miss':
        tone(430, 250, 0.15, 'sine', 0.055);
        break;
      case 'landing':
        tone(110, 58, 0.13, 'triangle', 0.12);
        tone(320, 130, 0.09, 'sine', 0.04);
        break;
      case 'respawn':
        tone(180, 740, 0.36, 'sine', 0.09);
        tone(360, 980, 0.28, 'triangle', 0.075, 0.07);
        break;
      case 'countdown':
        tone(option ? 880 : 660, option ? 880 : 660, 0.12, 'sine', option ? 0.095 : 0.065);
        break;
      case 'launch':
        tone(392, 587, 0.2, 'triangle', 0.09);
        tone(587, 784, 0.24, 'triangle', 0.1, 0.12);
        break;
      case 'victory':
        tone(523, 523, 0.2, 'sine', 0.09);
        tone(659, 659, 0.2, 'sine', 0.09, 0.13);
        tone(784, 1047, 0.42, 'triangle', 0.12, 0.26);
        break;
      case 'defeat':
        tone(330, 220, 0.22, 'triangle', 0.075);
        tone(220, 147, 0.34, 'sine', 0.08, 0.16);
        break;
      default:
        break;
    }
  }

  function setThruster(active) {
    const audio = getContext();
    if (!audio || engineActive === active) return;
    engineActive = active;
    if (!engineGain) {
      const filter = audio.createBiquadFilter();
      const lowOscillator = audio.createOscillator();
      const highOscillator = audio.createOscillator();
      const lowGain = audio.createGain();
      const highGain = audio.createGain();
      engineGain = audio.createGain();
      filter.type = 'lowpass';
      filter.frequency.value = 340;
      lowOscillator.type = 'sawtooth';
      lowOscillator.frequency.value = 57;
      highOscillator.type = 'triangle';
      highOscillator.frequency.value = 91;
      lowGain.gain.value = 0.72;
      highGain.gain.value = 0.28;
      engineGain.gain.value = 0.0001;
      lowOscillator.connect(lowGain);
      highOscillator.connect(highGain);
      lowGain.connect(filter);
      highGain.connect(filter);
      filter.connect(engineGain);
      engineGain.connect(output);
      lowOscillator.start();
      highOscillator.start();
    }
    engineGain.gain.setTargetAtTime(active ? 0.13 : 0.0001, audio.currentTime, active ? 0.045 : 0.09);
  }

  function applyVolume() {
    if (output && context) {
      output.gain.setTargetAtTime(muted ? 0 : volume, context.currentTime, 0.025);
    }
  }

  function setVolume(value) {
    volume = Math.max(0, Math.min(1, Number(value) || 0));
    applyVolume();
    return volume;
  }

  function toggleMuted() {
    muted = !muted;
    applyVolume();
    return muted;
  }

  function isMuted() {
    return muted;
  }

  function isAvailable() {
    return Boolean(AudioContext);
  }

  window.JetfightAudio = { unlock, play, setThruster, setVolume, toggleMuted, isMuted, isAvailable };
})();
