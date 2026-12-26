/**
 * 包内程序化 Web Audio 音效。
 */
(function (root) {
  'use strict';

  let ctx = null;
  let muted = false;
  let volume = 0.78;

  function ensureCtx() {
    const AudioContext = root.AudioContext || root.webkitAudioContext;
    if (!ctx && AudioContext) ctx = new AudioContext();
    return ctx;
  }

  let impBuffer = null;
  let radioBuffer = null;

  function getImpBuffer(ac) {
    if (impBuffer && impBuffer.sampleRate === ac.sampleRate) return impBuffer;
    const len = Math.max(1, Math.floor(ac.sampleRate * 0.045));
    const buf = ac.createBuffer(1, len, ac.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      // Fast metallic mechanical transient with damped micro-rattle
      const env = Math.exp(-i / (ac.sampleRate * 0.0032));
      data[i] = (Math.random() * 2 - 1) * env;
    }
    impBuffer = buf;
    return buf;
  }

  function getRadioBuffer(ac) {
    if (radioBuffer && radioBuffer.sampleRate === ac.sampleRate) return radioBuffer;
    const len = Math.max(1, Math.floor(ac.sampleRate * 0.55));
    const buf = ac.createBuffer(1, len, ac.sampleRate);
    const data = buf.getChannelData(0);
    // Pink-sloped radio static with subtle 60Hz/180Hz carrier grain
    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.997 * b0 + w * 0.029;
      b1 = 0.985 * b1 + w * 0.032;
      b2 = 0.950 * b2 + w * 0.048;
      const pink = (b0 + b1 + b2 + w * 0.14) * 0.48;
      const hum = Math.sin((2 * Math.PI * 120 * i) / ac.sampleRate) * 0.06;
      data[i] = Math.max(-1, Math.min(1, pink + hum));
    }
    radioBuffer = buf;
    return buf;
  }

  function playNoiseBurst(ac, t, { buffer = 'imp', filterType = 'bandpass', freq = 2400, f2 = null, q = 2.0, dur = 0.018, gain = 0.12, attack = 0.001 } = {}) {
    const src = ac.createBufferSource();
    src.buffer = buffer === 'radio' ? getRadioBuffer(ac) : getImpBuffer(ac);
    const flt = ac.createBiquadFilter();
    flt.type = filterType;
    flt.frequency.setValueAtTime(freq, t);
    if (f2 && f2 !== freq) flt.frequency.exponentialRampToValueAtTime(Math.max(40, f2), t + dur);
    flt.Q.setValueAtTime(q, t);
    const g = ac.createGain();
    const peak = Math.max(0.0001, gain * volume);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(flt);
    flt.connect(g);
    g.connect(ac.destination);
    src.start(t);
    src.stop(t + dur + 0.015);
  }

  function playBodyThump(ac, t, { f1 = 150, f2 = 48, dur = 0.06, gain = 0.11, type = 'sine', cutoff = 320 } = {}) {
    const osc = ac.createOscillator();
    const lp = ac.createBiquadFilter();
    const g = ac.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(f1, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(24, f2), t + dur);
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(cutoff, t);
    const peak = Math.max(0.0002, gain * volume);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(lp);
    lp.connect(g);
    g.connect(ac.destination);
    osc.start(t);
    osc.stop(t + dur + 0.015);
  }

  function playTone(ac, t, { type = 'sine', f1 = 440, f2 = null, dur = 0.08, gain = 0.05, cutoff = 2200, attack = 0.004 } = {}) {
    const osc = ac.createOscillator();
    const lp = ac.createBiquadFilter();
    const g = ac.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(f1, t);
    if (f2 && f2 !== f1) osc.frequency.exponentialRampToValueAtTime(Math.max(20, f2), t + dur);
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(cutoff, t);
    const peak = Math.max(0.0002, gain * volume);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(lp);
    lp.connect(g);
    g.connect(ac.destination);
    osc.start(t);
    osc.stop(t + dur + 0.015);
  }


  function playSfx(name) {
    if (muted || volume <= 0.01) return;
    const ac = ensureCtx();
    if (!ac) return;
    if (ac.state === 'suspended') ac.resume().catch(() => {});
    const t = ac.currentTime;

    if (name === 'select') {
      // Tactile damped console selector detent + crisp low housing resonance
      playNoiseBurst(ac, t, { buffer: 'imp', freq: 2900, q: 2.8, dur: 0.011, gain: 0.11 });
      playBodyThump(ac, t + 0.001, { f1: 210, f2: 88, dur: 0.026, gain: 0.065, cutoff: 480 });
    } else if (name === 'confirm') {
      // Heavy mechanical toggle latch + subtle cold-war confirmation harmonic
      playNoiseBurst(ac, t, { buffer: 'imp', freq: 2400, q: 2.2, dur: 0.013, gain: 0.14 });
      playBodyThump(ac, t, { f1: 165, f2: 52, dur: 0.055, gain: 0.115, type: 'triangle', cutoff: 420 });
      playNoiseBurst(ac, t + 0.018, { buffer: 'imp', freq: 4100, q: 3.2, dur: 0.009, gain: 0.07 });
      playTone(ac, t + 0.020, { type: 'triangle', f1: 392, dur: 0.052, gain: 0.028, cutoff: 1400, attack: 0.003 });
      playTone(ac, t + 0.064, { type: 'sine', f1: 587.33, dur: 0.105, gain: 0.032, cutoff: 1650, attack: 0.004 });
    } else if (name === 'deploy') {
      // Military radio PTT squelch burst + encrypted ack chirp (field team / lab / containment deployment)
      playNoiseBurst(ac, t, { buffer: 'radio', freq: 1850, f2: 1200, q: 1.4, dur: 0.075, gain: 0.075, attack: 0.004 });
      playBodyThump(ac, t + 0.004, { f1: 135, f2: 56, dur: 0.048, gain: 0.09, cutoff: 340 });
      playTone(ac, t + 0.052, { type: 'sine', f1: 1046.5, dur: 0.036, gain: 0.024, cutoff: 1900, attack: 0.002 });
      playTone(ac, t + 0.094, { type: 'sine', f1: 1318.5, dur: 0.050, gain: 0.026, cutoff: 2100, attack: 0.002 });
      playNoiseBurst(ac, t + 0.142, { buffer: 'imp', freq: 3100, q: 2.6, dur: 0.012, gain: 0.07 });
    } else if (name === 'dispatch') {
      // Classified teletype / dossier folder drop + muted radio carrier for briefing/news pause modals
      playBodyThump(ac, t, { f1: 112, f2: 44, dur: 0.095, gain: 0.125, cutoff: 260 });
      playNoiseBurst(ac, t + 0.004, { buffer: 'radio', filterType: 'bandpass', freq: 1350, f2: 920, q: 1.6, dur: 0.135, gain: 0.065, attack: 0.008 });
      playNoiseBurst(ac, t + 0.052, { buffer: 'imp', freq: 3600, q: 3.0, dur: 0.010, gain: 0.08 });
      playNoiseBurst(ac, t + 0.086, { buffer: 'imp', freq: 3400, q: 3.0, dur: 0.010, gain: 0.075 });
      playTone(ac, t + 0.018, { type: 'triangle', f1: 293.66, dur: 0.16, gain: 0.026, cutoff: 880, attack: 0.008 });
    } else if (name === 'warn') {
      // Muted metallic double-thud rejection (low, restrained, never shrill)
      playBodyThump(ac, t, { f1: 142, f2: 72, dur: 0.075, gain: 0.10, type: 'triangle', cutoff: 340 });
      playNoiseBurst(ac, t, { buffer: 'imp', freq: 980, q: 1.6, dur: 0.016, gain: 0.07 });
      playBodyThump(ac, t + 0.082, { f1: 126, f2: 62, dur: 0.085, gain: 0.095, type: 'triangle', cutoff: 300 });
    } else if (name === 'alert' || name === 'breach') {
      // Command bunker sub-bass impact + radio squelch + restrained dual-pulse tactical alarm
      const heavy = name === 'breach';
      playBodyThump(ac, t, { f1: heavy ? 86 : 108, f2: 36, dur: heavy ? 0.24 : 0.15, gain: heavy ? 0.165 : 0.12, type: 'triangle', cutoff: 220 });
      playNoiseBurst(ac, t, { buffer: 'radio', freq: 1600, f2: 950, q: 1.4, dur: heavy ? 0.18 : 0.11, gain: 0.075, attack: 0.005 });
      playTone(ac, t + 0.020, { type: 'sawtooth', f1: heavy ? 466.16 : 587.33, dur: 0.085, gain: 0.032, cutoff: 1150, attack: 0.004 });
      playTone(ac, t + 0.135, { type: 'sawtooth', f1: heavy ? 440.0 : 587.33, dur: 0.115, gain: 0.034, cutoff: 1100, attack: 0.004 });
    } else if (name === 'win') {
      // Heavy mechanical archive lock + warm low-passed fifth chord swell
      playBodyThump(ac, t, { f1: 130, f2: 55, dur: 0.11, gain: 0.11, cutoff: 320 });
      playTone(ac, t + 0.02, { type: 'triangle', f1: 196.0, dur: 0.72, gain: 0.044, cutoff: 1050, attack: 0.025 });
      playTone(ac, t + 0.06, { type: 'sine', f1: 293.66, dur: 0.72, gain: 0.040, cutoff: 1350, attack: 0.030 });
      playTone(ac, t + 0.11, { type: 'sine', f1: 392.0, dur: 0.76, gain: 0.036, cutoff: 1550, attack: 0.035 });
      playTone(ac, t + 0.18, { type: 'sine', f1: 493.88, dur: 0.80, gain: 0.030, cutoff: 1700, attack: 0.045 });
    } else if (name === 'lose') {
      // Sub-bass power-down drop + fading radio static disconnect
      playBodyThump(ac, t, { f1: 92, f2: 34, dur: 0.92, gain: 0.15, type: 'triangle', cutoff: 240 });
      playNoiseBurst(ac, t + 0.01, { buffer: 'radio', filterType: 'lowpass', freq: 1400, f2: 260, q: 1.0, dur: 0.48, gain: 0.075, attack: 0.012 });
      playTone(ac, t + 0.04, { type: 'triangle', f1: 146.83, f2: 123.47, dur: 0.85, gain: 0.038, cutoff: 380, attack: 0.020 });
      playTone(ac, t + 0.08, { type: 'sine', f1: 73.42, f2: 55.0, dur: 0.95, gain: 0.052, cutoff: 240, attack: 0.025 });
    } else {
      // Crisp micro-switch mechanical click (two-part switch press + micro housing body)
      playNoiseBurst(ac, t, { buffer: 'imp', freq: 3400, q: 2.8, dur: 0.010, gain: 0.13 });
      playBodyThump(ac, t, { f1: 175, f2: 72, dur: 0.024, gain: 0.075, cutoff: 440 });
    }
  }

  function unlock() {
    const ac = ensureCtx();
    if (ac && ac.state === 'suspended') ac.resume().catch(() => {});
  }

  const api = {
    unlock,
    play: playSfx,
    isMuted: () => muted,
    getVolume: () => volume,
    setMuted(value) { muted = Boolean(value); },
    setVolume(value) { volume = Math.max(0, Math.min(1, Number(value) || 0)); },
  };

  root.HeijinAudio = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
