(() => {
  // ---------- Vibração Tátil no Celular ----------
  function haptic(pattern) {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try { navigator.vibrate(pattern); } catch {}
    }
  }

  // ---------- Áudio 8-Bit Web Audio API Realista de Ringue + Sarama ----------
  const Sound8Bit = {
    ctx: null,
    muted: false,
    _noiseBuf: null,
    _distCurve: null,
    _saramaTimer: null,
    _saramaStep: 0,
    _rockTimer: null,
    _rockStep: 0,
    _rockActive: false,
    init() {
      if (this.muted) return;
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (AudioCtx) this.ctx = new AudioCtx();
      }
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      if (this.ctx && !this._noiseBuf) {
        const len = Math.floor(this.ctx.sampleRate * 0.6);
        const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
        const data = buf.getChannelData(0);
        for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
        this._noiseBuf = buf;
      }
      if (this.ctx && !this._distCurve) {
        const samples = 256;
        const curve = new Float32Array(samples);
        const k = 28;
        for (let i = 0; i < samples; i++) {
          const x = (i * 2) / samples - 1;
          curve[i] = ((3 + k) * x * 20 * (Math.PI / 180)) / (Math.PI + k * Math.abs(x));
        }
        this._distCurve = curve;
      }
    },
    powerChord(rootFreq, dur = 0.16, vol = 0.055) {
      if (this.muted) return;
      this.init();
      if (!this.ctx) return;
      const now = this.ctx.currentTime;
      const shaper = this.ctx.createWaveShaper();
      if (this._distCurve) shaper.curve = this._distCurve;
      shaper.oversample = '2x';
      const cab = this.ctx.createBiquadFilter();
      cab.type = 'lowpass';
      cab.frequency.setValueAtTime(1450, now);
      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(vol, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + dur);

      [1, 1.498, 2].forEach((mult, idx) => {
        const osc = this.ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(rootFreq * mult, now);
        if (idx === 1) osc.detune.setValueAtTime(6, now);
        osc.connect(shaper);
        osc.start(now);
        osc.stop(now + dur);
      });
      shaper.connect(cab);
      cab.connect(gain);
      gain.connect(this.ctx.destination);
    },
    rockDrum(kind) {
      if (this.muted) return;
      if (kind === 'kick') {
        this.tone(142, 0.095, 'sine', 0.15, 38);
      } else if (kind === 'snare') {
        this.noise(0.085, 1800, 0.075, 'bandpass', 1.1);
        this.tone(185, 0.06, 'triangle', 0.06, 95);
      } else if (kind === 'hat') {
        this.noise(0.028, 6500, 0.022, 'highpass', 1.2);
      } else if (kind === 'crash') {
        this.noise(0.28, 4200, 0.048, 'highpass', 0.8);
      }
    },
    isRockPlaying() {
      return Boolean(this._rockActive && this._rockTimer && !this.muted);
    },
    startRockTheme() {
      this.stopRockTheme();
      this.stopSarama();
      if (this.muted) return;
      this.init();
      // Riff Hard Rock / Rock'n'Roll 8-Bit em Mi Menor (32 steps a ~154 BPM)
      const chordSeq = [
        82.41, 0, 82.41, 98.00, 110.00, 0, 82.41, 0,
        82.41, 0, 98.00, 0, 123.47, 110.00, 98.00, 82.41,
        130.81, 0, 130.81, 146.83, 164.81, 0, 146.83, 0,
        123.47, 0, 146.83, 0, 164.81, 0, 146.83, 123.47
      ];
      const leadSeq = [
        329.63, 0, 392.00, 440.00, 493.88, 0, 587.33, 659.25,
        0, 587.33, 493.88, 440.00, 392.00, 440.00, 392.00, 329.63,
        523.25, 0, 587.33, 659.25, 783.99, 0, 659.25, 587.33,
        493.88, 0, 587.33, 659.25, 659.25, 587.33, 493.88, 440.00
      ];
      const bassSeq = [
        82.41, 82.41, 82.41, 98.00, 110.00, 110.00, 82.41, 82.41,
        82.41, 82.41, 98.00, 98.00, 123.47, 110.00, 98.00, 82.41,
        130.81, 130.81, 130.81, 146.83, 164.81, 164.81, 146.83, 146.83,
        123.47, 123.47, 146.83, 146.83, 164.81, 164.81, 146.83, 123.47
      ];

      this._rockStep = 0;
      this._rockActive = true;
      const playStep = () => {
        if (this.muted || !this._rockActive) return;
        const step = this._rockStep % 32;
        this._rockStep++;

        if (step === 0 || step === 16) this.rockDrum('crash');
        if (step % 4 === 0 || step === 10 || step === 26) this.rockDrum('kick');
        if (step % 4 === 2 || step === 30 || step === 31) this.rockDrum('snare');
        this.rockDrum('hat');

        const bass = bassSeq[step];
        if (bass > 0) this.tone(bass, 0.14, 'triangle', 0.068, null);

        const chord = chordSeq[step];
        if (chord > 0) this.powerChord(chord, 0.17, 0.048);

        const lead = leadSeq[step];
        if (lead > 0) this.tone(lead, 0.14, 'square', 0.032, null);
      };

      if (this.ctx && this.ctx.state === 'running') playStep();
      this._rockTimer = setInterval(playStep, 195);
    },
    stopRockTheme() {
      this._rockActive = false;
      if (this._rockTimer) {
        clearInterval(this._rockTimer);
        this._rockTimer = null;
      }
    },
    stopAllMusic() {
      this.stopRockTheme();
      this.stopSarama();
    },
    startSarama() {
      this.stopRockTheme();
      this.stopSarama();
      if (this.muted) return;
      const notes = [293.66, 0, 329.63, 392.00, 440.00, 392.00, 329.63, 293.66];
      this._saramaStep = 0;
      this._saramaTimer = setInterval(() => {
        if (this.muted) return;
        const step = this._saramaStep % 8;
        this._saramaStep++;
        if (step % 2 === 0) {
          this.noise(0.035, 3400, 0.018, 'highpass', 1.8); // ching tailandês
        }
        if (step === 0 || step === 4 || step === 6) {
          this.tone(step === 0 ? 96 : 112, 0.06, 'triangle', 0.032, 60); // tambor
        }
        const f = notes[step];
        if (f > 0) {
          this.tone(f, 0.09, 'triangle', 0.018, null); // melodia Sarama leve
        }
      }, 210);
    },
    stopSarama() {
      if (this._saramaTimer) {
        clearInterval(this._saramaTimer);
        this._saramaTimer = null;
      }
    },
    tone(freq, dur = 0.08, type = 'square', vol = 0.08, slideTo = null) {
      if (this.muted) return;
      this.init();
      if (!this.ctx) return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(40, slideTo), now + dur);
      gain.gain.setValueAtTime(vol, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + dur);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + dur);
    },
    noise(dur = 0.10, freq = 900, vol = 0.08, filterType = 'bandpass', q = 1.2) {
      if (this.muted) return;
      this.init();
      if (!this.ctx || !this._noiseBuf) return;
      const now = this.ctx.currentTime;
      const src = this.ctx.createBufferSource();
      src.buffer = this._noiseBuf;
      const filter = this.ctx.createBiquadFilter();
      filter.type = filterType;
      filter.frequency.setValueAtTime(freq, now);
      filter.Q.setValueAtTime(q, now);
      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(vol, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + dur);
      src.connect(filter);
      filter.connect(gain);
      gain.connect(this.ctx.destination);
      src.start(now);
      src.stop(now + dur);
    },
    sfx(kind) {
      if (kind === 'swing') {
        this.noise(0.06, 1500, 0.04, 'bandpass', 1.5);
        this.tone(360, 0.055, 'triangle', 0.05, 160);
      } else if (kind === 'jab' || kind === 'cross' || kind === 'elbow') {
        this.noise(0.065, 1250, 0.085, 'bandpass', 1.1);
        this.tone(kind === 'elbow' ? 210 : 185, 0.085, 'sawtooth', 0.10, 62);
      } else if (kind === 'kick' || kind === 'knee') {
        this.noise(0.095, 420, 0.11, 'lowpass', 1.4);
        this.tone(125, 0.13, 'triangle', 0.13, 42);
      } else if (kind === 'teep') {
        this.noise(0.08, 340, 0.10, 'lowpass', 1.1);
        this.tone(135, 0.11, 'sine', 0.12, 48);
      } else if (kind === 'hit') {
        this.noise(0.08, 700, 0.09, 'lowpass', 1.0);
        this.tone(150, 0.11, 'sawtooth', 0.11, 55);
      } else if (kind === 'crit') {
        this.noise(0.11, 1400, 0.11, 'bandpass', 1.0);
        this.tone(520, 0.07, 'square', 0.10, 880);
        setTimeout(() => this.tone(135, 0.13, 'sawtooth', 0.12, 45), 38);
      } else if (kind === 'block') {
        this.noise(0.055, 520, 0.075, 'lowpass', 1.8);
        this.tone(220, 0.055, 'square', 0.06, 140);
      } else if (kind === 'check') {
        this.noise(0.07, 2200, 0.11, 'bandpass', 2.4);
        this.tone(720, 0.06, 'square', 0.09, 340);
      } else if (kind === 'parry') {
        this.tone(660, 0.07, 'square', 0.10, 1120);
        setTimeout(() => this.tone(990, 0.12, 'square', 0.09, 1320), 60);
      } else if (kind === 'counter') {
        this.noise(0.09, 1800, 0.09, 'bandpass', 1.8);
        this.tone(580, 0.08, 'square', 0.10, 960);
        setTimeout(() => this.tone(175, 0.11, 'sawtooth', 0.11, 55), 40);
      } else if (kind === 'guard_break') {
        this.noise(0.16, 950, 0.12, 'bandpass', 0.9);
        this.tone(240, 0.16, 'sawtooth', 0.12, 85);
        setTimeout(() => this.tone(160, 0.18, 'square', 0.10, 62), 65);
      } else if (kind === 'dash') {
        this.noise(0.065, 1900, 0.045, 'highpass', 1.0);
        this.tone(420, 0.045, 'triangle', 0.04, 240);
      } else if (kind === 'crowd') {
        this.noise(0.42, 920, 0.065, 'bandpass', 0.85);
      } else if (kind === 'special') {
        this.noise(0.14, 1100, 0.09, 'bandpass', 1.2);
        this.tone(300, 0.15, 'sawtooth', 0.11, 760);
      } else if (kind === 'bell') {
        this.tone(880, 0.28, 'triangle', 0.12, 660);
        setTimeout(() => this.tone(1320, 0.22, 'sine', 0.07, 980), 40);
      } else if (kind === 'ko') {
        this.noise(0.24, 320, 0.14, 'lowpass', 1.2);
        this.tone(260, 0.36, 'sawtooth', 0.13, 45);
      } else if (kind === 'press_start') {
        this.powerChord(164.81, 0.20, 0.06);
        setTimeout(() => this.powerChord(220.00, 0.24, 0.065), 110);
        setTimeout(() => this.tone(659.25, 0.22, 'square', 0.07, 880), 190);
      }
    }
  };

  window.ArenaSound = { haptic, Sound8Bit };
})();
