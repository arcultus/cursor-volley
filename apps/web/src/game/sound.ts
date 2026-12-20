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
): SoundEngine {
  let actx: AudioContext | null = null;
  let muted = false;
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

  return {
    ensure,
    toggleMute,
    isMuted: () => muted,
    hit,
    net,
    wall,
    floorBounce,
    point,
    matchOver,
  };
}
