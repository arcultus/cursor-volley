export interface SoundEngine {
  ensure(): AudioContext | null;
  toggleMute(): boolean;
  isMuted(): boolean;
  hit(intensity: number, isPlayer: boolean): void;
  net(intensity: number): void;
  wall(intensity: number): void;
  floorBounce(intensity: number): void;
  point(playerScored: boolean): void;
  matchOver(playerWon: boolean): void;
  whistle(kind: "short" | "double" | "long"): void;
  /** A power dash starts: a short rising whoosh. */
  dash(isPlayer: boolean): void;
  /** A power push connects: the normal hit, plus a deep boom and crack. */
  powerHit(isPlayer: boolean): void;
  /** Serve countdown beat: a punchy "bam", a step higher each beat. */
  countBeat(n: number): void;
  /** Countdown done: the big "baaaam". */
  countGo(): void;
  /** Possession clock, last seconds (`second` is 3, 2 or 1). */
  clockTick(second: number): void;
  setMuted(muted: boolean): void;
}

function getAudioContextConstructor(): (new () => AudioContext) | null {
  const win = window as Window & {
    AudioContext?: new () => AudioContext;
    webkitAudioContext?: new () => AudioContext;
  };
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

export function createSoundEngine(
  onMuteChange?: (muted: boolean) => void,
  initiallyMuted = false,
): SoundEngine {
  let actx: AudioContext | null = null;
  let muted = initiallyMuted;
  let noiseBuffer: AudioBuffer | null = null;

  function ensure(): AudioContext | null {
    if (muted) return null;
    if (!actx) {
      const Ctor = getAudioContextConstructor();
      if (!Ctor) return null;
      actx = new Ctor();
    }
    if (actx.state === "suspended") {
      void actx.resume().catch(() => {
        // Browsers may reject resume before a user gesture.
      });
    }
    if (!noiseBuffer && actx) {
      const len = Math.floor(actx.sampleRate * 0.2);
      noiseBuffer = actx.createBuffer(1, len, actx.sampleRate);
      const data = noiseBuffer.getChannelData(0);
      for (let i = 0; i < len; i++) {
        data[i] = Math.random() * 2 - 1;
      }
    }
    return actx;
  }

  function toggleMute(): boolean {
    muted = !muted;
    onMuteChange?.(muted);
    return muted;
  }

  function hit(intensity: number, isPlayer: boolean): void {
    const c = ensure();
    if (!c) return;
    const now = c.currentTime;
    const power = Math.max(0.15, Math.min(1, intensity));

    const osc = c.createOscillator();
    const oscGain = c.createGain();
    osc.type = "triangle";
    const baseFreq = isPlayer ? 170 + power * 95 : 155 + power * 85;
    osc.frequency.setValueAtTime(baseFreq * 1.35, now);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.48, now + 0.095);

    oscGain.gain.setValueAtTime(0.001, now);
    oscGain.gain.linearRampToValueAtTime(0.16 + power * 0.2, now + 0.006);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.12 + power * 0.04);

    osc.connect(oscGain).connect(c.destination);
    osc.start(now);
    osc.stop(now + 0.18);

    if (noiseBuffer) {
      const src = c.createBufferSource();
      src.buffer = noiseBuffer;
      const filter = c.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.setValueAtTime(900 + power * 1400, now);
      filter.Q.setValueAtTime(1.1, now);

      const nGain = c.createGain();
      nGain.gain.setValueAtTime(0.06 + power * 0.16, now);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);

      src.connect(filter).connect(nGain).connect(c.destination);
      src.start(now);
      src.stop(now + 0.07);
    }
  }

  function net(intensity: number): void {
    const c = ensure();
    if (!c) return;
    const now = c.currentTime;
    const p = Math.max(0.1, Math.min(1, intensity));
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(240, now);
    osc.frequency.exponentialRampToValueAtTime(95, now + 0.09);
    gain.gain.setValueAtTime(0.06 + p * 0.07, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
    osc.connect(gain).connect(c.destination);
    osc.start(now);
    osc.stop(now + 0.11);
  }

  function wall(intensity: number): void {
    const c = ensure();
    if (!c) return;
    const now = c.currentTime;
    const p = Math.max(0.1, Math.min(1, intensity));
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(135 + p * 40, now);
    osc.frequency.exponentialRampToValueAtTime(62, now + 0.07);
    gain.gain.setValueAtTime(0.05 + p * 0.08, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.085);
    osc.connect(gain).connect(c.destination);
    osc.start(now);
    osc.stop(now + 0.09);
  }

  function floorBounce(intensity: number): void {
    const c = ensure();
    if (!c) return;
    const now = c.currentTime;
    const p = Math.max(0.12, Math.min(1, intensity));
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(115, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.12);
    gain.gain.setValueAtTime(0.1 + p * 0.18, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
    osc.connect(gain).connect(c.destination);
    osc.start(now);
    osc.stop(now + 0.15);
  }

  function point(playerScored: boolean): void {
    const c = ensure();
    if (!c) return;
    const now = c.currentTime;
    const notes = playerScored ? [523.25, 659.25] : [329.63, 261.63];
    notes.forEach((freq, i) => {
      const t = now + i * 0.085;
      const osc = c.createOscillator();
      const gain = c.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.11, t + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.34);
      osc.connect(gain).connect(c.destination);
      osc.start(t);
      osc.stop(t + 0.36);
    });
  }

  function matchOver(playerWon: boolean): void {
    const c = ensure();
    if (!c) return;
    const now = c.currentTime;
    const notes = playerWon
      ? [523.25, 659.25, 783.99, 1046.5]
      : [392.0, 349.23, 293.66];
    notes.forEach((freq, i) => {
      const t = now + i * 0.095;
      const osc = c.createOscillator();
      const gain = c.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.12, t + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.45);
      osc.connect(gain).connect(c.destination);
      osc.start(t);
      osc.stop(t + 0.48);
    });
  }

  /**
   * Referee's pea whistle: a ~2.8 kHz tone with the fast warble the pea
   * makes (frequency and amplitude trill), plus a little breath noise.
   */
  function blast(c: AudioContext, start: number, length: number): void {
    const osc = c.createOscillator();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(2750, start);

    const trill = c.createOscillator();
    trill.frequency.setValueAtTime(34, start);
    const trillDepth = c.createGain();
    trillDepth.gain.setValueAtTime(120, start);
    trill.connect(trillDepth).connect(osc.frequency);

    const amp = c.createGain();
    amp.gain.setValueAtTime(0.0001, start);
    amp.gain.exponentialRampToValueAtTime(0.085, start + 0.015);
    amp.gain.setValueAtTime(0.085, start + length - 0.04);
    amp.gain.exponentialRampToValueAtTime(0.0001, start + length);

    const flutter = c.createGain();
    flutter.gain.setValueAtTime(0.75, start);
    const flutterLfo = c.createOscillator();
    flutterLfo.frequency.setValueAtTime(34, start);
    const flutterDepth = c.createGain();
    flutterDepth.gain.setValueAtTime(0.25, start);
    flutterLfo.connect(flutterDepth).connect(flutter.gain);

    const tone = c.createBiquadFilter();
    tone.type = "bandpass";
    tone.frequency.setValueAtTime(2800, start);
    tone.Q.setValueAtTime(2.5, start);

    osc.connect(tone).connect(flutter).connect(amp).connect(c.destination);
    for (const node of [osc, trill, flutterLfo]) {
      node.start(start);
      node.stop(start + length + 0.02);
    }

    if (noiseBuffer) {
      const breath = c.createBufferSource();
      breath.buffer = noiseBuffer;
      breath.loop = true;
      const band = c.createBiquadFilter();
      band.type = "bandpass";
      band.frequency.setValueAtTime(3200, start);
      band.Q.setValueAtTime(1.4, start);
      const g = c.createGain();
      g.gain.setValueAtTime(0.0001, start);
      g.gain.exponentialRampToValueAtTime(0.02, start + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, start + length);
      breath.connect(band).connect(g).connect(c.destination);
      breath.start(start);
      breath.stop(start + length + 0.02);
    }
  }

  function whistle(kind: "short" | "double" | "long"): void {
    const c = ensure();
    if (!c) return;
    const now = c.currentTime + 0.005;
    if (kind === "short") blast(c, now, 0.2);
    else if (kind === "long") blast(c, now, 0.75);
    else {
      blast(c, now, 0.12);
      blast(c, now + 0.17, 0.16);
    }
  }

  function dash(isPlayer: boolean): void {
    const c = ensure();
    if (!c || !noiseBuffer) return;
    const now = c.currentTime;
    const src = c.createBufferSource();
    src.buffer = noiseBuffer;
    const filter = c.createBiquadFilter();
    filter.type = "bandpass";
    filter.Q.setValueAtTime(2.2, now);
    filter.frequency.setValueAtTime(500, now);
    filter.frequency.exponentialRampToValueAtTime(2600, now + 0.16);
    const gain = c.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(isPlayer ? 0.2 : 0.13, now + 0.05);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.19);
    src.connect(filter).connect(gain).connect(c.destination);
    src.start(now);
    src.stop(now + 0.2);
  }

  function powerHit(isPlayer: boolean): void {
    hit(1, isPlayer);
    const c = ensure();
    if (!c) return;
    const now = c.currentTime;
    // Sub boom.
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(150, now);
    osc.frequency.exponentialRampToValueAtTime(38, now + 0.32);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.42, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.36);
    osc.connect(gain).connect(c.destination);
    osc.start(now);
    osc.stop(now + 0.38);
    // Bright crack.
    if (noiseBuffer) {
      const src = c.createBufferSource();
      src.buffer = noiseBuffer;
      const filter = c.createBiquadFilter();
      filter.type = "highpass";
      filter.frequency.setValueAtTime(2400, now);
      const nGain = c.createGain();
      nGain.gain.setValueAtTime(0.3, now);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
      src.connect(filter).connect(nGain).connect(c.destination);
      src.start(now);
      src.stop(now + 0.1);
    }
  }

  /** A short sub-bass drop, the body under every countdown hit. */
  function thump(
    c: AudioContext,
    at: number,
    from: number,
    gain: number,
  ): void {
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(from, at);
    osc.frequency.exponentialRampToValueAtTime(40, at + 0.22);
    g.gain.setValueAtTime(0.001, at);
    g.gain.linearRampToValueAtTime(gain, at + 0.006);
    g.gain.exponentialRampToValueAtTime(0.001, at + 0.28);
    osc.connect(g).connect(c.destination);
    osc.start(at);
    osc.stop(at + 0.3);
  }

  function countBeat(n: number): void {
    const c = ensure();
    if (!c) return;
    const now = c.currentTime;
    // 3 → 2 → 1 climbs a fourth each time: tension before the release.
    const step = Math.max(0, 3 - n);
    const freq = 196 * Math.pow(4 / 3, step);
    thump(c, now, 140, 0.38);
    for (const detune of [-7, 7]) {
      const osc = c.createOscillator();
      const g = c.createGain();
      const filter = c.createBiquadFilter();
      osc.type = "square";
      osc.frequency.setValueAtTime(freq, now);
      osc.detune.setValueAtTime(detune, now);
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(2600, now);
      filter.frequency.exponentialRampToValueAtTime(500, now + 0.2);
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.07, now + 0.005);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
      osc.connect(filter).connect(g).connect(c.destination);
      osc.start(now);
      osc.stop(now + 0.26);
    }
    if (noiseBuffer) {
      const src = c.createBufferSource();
      src.buffer = noiseBuffer;
      const hp = c.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.setValueAtTime(3000, now);
      const g = c.createGain();
      g.gain.setValueAtTime(0.14, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
      src.connect(hp).connect(g).connect(c.destination);
      src.start(now);
      src.stop(now + 0.06);
    }
  }

  function countGo(): void {
    const c = ensure();
    if (!c) return;
    const now = c.currentTime;
    thump(c, now, 180, 0.5);
    // A bright major chord that blooms open and rings out.
    const root = 196 * Math.pow(4 / 3, 3) * 0.5;
    for (const ratio of [1, 1.25, 1.5, 2]) {
      for (const detune of [-9, 9]) {
        const osc = c.createOscillator();
        const g = c.createGain();
        const filter = c.createBiquadFilter();
        osc.type = "sawtooth";
        osc.frequency.setValueAtTime(root * ratio, now);
        osc.detune.setValueAtTime(detune, now);
        filter.type = "lowpass";
        filter.Q.setValueAtTime(4, now);
        filter.frequency.setValueAtTime(400, now);
        filter.frequency.exponentialRampToValueAtTime(4200, now + 0.12);
        filter.frequency.exponentialRampToValueAtTime(900, now + 0.9);
        g.gain.setValueAtTime(0.001, now);
        g.gain.linearRampToValueAtTime(0.045, now + 0.01);
        g.gain.setValueAtTime(0.045, now + 0.18);
        g.gain.exponentialRampToValueAtTime(0.001, now + 1.0);
        osc.connect(filter).connect(g).connect(c.destination);
        osc.start(now);
        osc.stop(now + 1.05);
      }
    }
    if (noiseBuffer) {
      // Crash: a long bright noise wash.
      const src = c.createBufferSource();
      src.buffer = noiseBuffer;
      src.loop = true;
      const hp = c.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.setValueAtTime(5000, now);
      const g = c.createGain();
      g.gain.setValueAtTime(0.16, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.7);
      src.connect(hp).connect(g).connect(c.destination);
      src.start(now);
      src.stop(now + 0.72);
    }
  }

  function clockTick(second: number): void {
    const c = ensure();
    if (!c) return;
    const now = c.currentTime;
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = "square";
    osc.frequency.setValueAtTime(second === 1 ? 1320 : 990, now);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.045, now + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
    osc.connect(gain).connect(c.destination);
    osc.start(now);
    osc.stop(now + 0.07);
  }

  function setMuted(next: boolean): void {
    if (muted === next) return;
    muted = next;
    onMuteChange?.(muted);
  }

  return {
    ensure,
    whistle,
    setMuted,
    toggleMute,
    isMuted: () => muted,
    hit,
    net,
    wall,
    floorBounce,
    point,
    matchOver,
    dash,
    powerHit,
    clockTick,
    countBeat,
    countGo,
  };
}
