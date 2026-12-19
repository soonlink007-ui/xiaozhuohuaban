// 制作音色包, done in the browser in seconds — no model, no training,
// no long wait. The slow step in voice cloning was never the extraction:
// it is each synthesis on the cloud machine (and, the first time,
// installing the synthesis tool there). So the pack is made once, here:
// find the clearest stretch of speech in the picked sound, clean it to
// the 24kHz mono the synthesis tools want, and measure the voice
// (pitch, how much of it is speech, loudness). Zero-shot voice models
// work from a short reference clip like this one — an embedding would
// be tied to one specific model and useless to every other tool — so
// the pack seals the cleaned clip plus the measurements, and the
// original file is never needed again.

export type VoicePackFeatures = {
  pitchMedianHz: number | null; pitchLowHz: number | null; pitchHighHz: number | null;
  speechRatio: number; speechSeconds: number; rmsDb: number;
};

const PACK_SAMPLE_RATE = 24000;
const MAX_SECONDS = 30;
const MIN_SPEECH_SECONDS = 3;

function percentile(sorted: number[], q: number): number {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(q * sorted.length)))] ?? 0;
}

/** 50ms frames: which of them carry speech, judged against this
 *  recording's own noise floor and loud end, so a quiet phone recording
 *  and a loud upload are both read on their own terms. */
function speechFrames(samples: Float32Array, sampleRate: number) {
  const frame = Math.max(1, Math.round(sampleRate * 0.05));
  const rms: number[] = [];
  for (let at = 0; at < samples.length; at += frame) {
    let sum = 0;
    const end = Math.min(samples.length, at + frame);
    for (let i = at; i < end; i++) sum += (samples[i] ?? 0) ** 2;
    rms.push(Math.sqrt(sum / Math.max(1, end - at)));
  }
  const sorted = [...rms].sort((a, b) => a - b);
  const noise = percentile(sorted, 0.2);
  const loud = percentile(sorted, 0.95);
  const threshold = Math.max(noise * 2.5, loud * 0.12, 0.002);
  return { frame, rms, speech: rms.map((r) => r > threshold) };
}

/** Pitch by autocorrelation on voiced frames, decimated to 12kHz so a
 *  phone measures 30 seconds without a pause. Real measurements only:
 *  a voice it cannot read (whispering, heavy noise) gets null, never a
 *  made-up number. */
function measurePitch(samples: Float32Array, sampleRate: number): number[] {
  const step = Math.max(1, Math.round(sampleRate / 12000));
  const rate = sampleRate / step;
  const small = new Float32Array(Math.floor(samples.length / step));
  for (let i = 0; i < small.length; i++) small[i] = samples[i * step] ?? 0;
  const window = Math.round(rate * 0.04);
  const hop = Math.round(rate * 0.1);
  const minLag = Math.floor(rate / 400);
  const maxLag = Math.min(window - 1, Math.ceil(rate / 70));
  let total = 0;
  for (const v of small) total += v * v;
  const overall = Math.sqrt(total / Math.max(1, small.length));
  const pitches: number[] = [];
  for (let at = 0; at + window < small.length; at += hop) {
    let energy = 0;
    for (let i = 0; i < window; i++) energy += (small[at + i] ?? 0) ** 2;
    if (Math.sqrt(energy / window) < overall * 0.6 || energy === 0) continue;
    const corr: number[] = [];
    let best = 0;
    for (let lag = minLag; lag <= maxLag; lag++) {
      let sum = 0;
      for (let i = 0; i + lag < window; i++) sum += (small[at + i] ?? 0) * (small[at + i + lag] ?? 0);
      const value = sum / energy;
      corr.push(value);
      if (value > best) best = value;
    }
    if (best < 0.35) continue;
    // The shortest lag nearly as strong as the best, so a voice is not
    // read an octave low off its own second period.
    const at2 = corr.findIndex((c) => c >= best * 0.9);
    if (at2 < 0) continue;
    const hz = rate / (minLag + at2);
    if (hz >= 70 && hz <= 400) pitches.push(hz);
  }
  return pitches.sort((a, b) => a - b);
}

function monoWav(samples: Float32Array, sampleRate: number): Blob {
  const n = samples.length;
  const bytes = new Uint8Array(44 + n * 2);
  const v = new DataView(bytes.buffer);
  const txt = (at: number, t: string) => [...t].forEach((c, i) => bytes.set([c.charCodeAt(0)], at + i));
  txt(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); txt(8, "WAVEfmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  txt(36, "data"); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i] ?? 0)) * 32767, true);
  }
  return new Blob([bytes.buffer as ArrayBuffer], { type: "audio/wav" });
}

export type ExtractedVoice = {
  blob: Blob; duration: number; sampleRate: number; features: VoicePackFeatures;
};

/** Extract the pack from a decoded sound: the clearest speech, cleaned
 *  and measured. Throws a plain Chinese reason when there is not enough
 *  voice in it to clone from, rather than sealing silence into a pack. */
export async function extractVoicePack(buf: AudioBuffer): Promise<ExtractedVoice> {
  const mono = new Float32Array(buf.length);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const data = buf.getChannelData(c);
    for (let i = 0; i < buf.length; i++) mono[i] = (mono[i] ?? 0) + (data[i] ?? 0) / buf.numberOfChannels;
  }
  const { frame, rms, speech } = speechFrames(mono, buf.sampleRate);
  const speechSeconds = speech.filter(Boolean).length * 0.05;
  if (speechSeconds < MIN_SPEECH_SECONDS) {
    throw new Error(`这段声音里能认出的人声只有约 ${speechSeconds.toFixed(1)} 秒，太短或太安静，做不出音色包。安静的地方录几十秒本人说话（十几秒以上最好），选中它再制作。`);
  }
  // The stretch that goes in the pack: the whole sound with the silence
  // at both ends trimmed when it fits, otherwise the 30 seconds with
  // the most speech in them (loudness breaks the tie).
  let fromFrame = speech.indexOf(true);
  let toFrame = speech.lastIndexOf(true) + 1;
  const maxFrames = MAX_SECONDS / 0.05;
  if (toFrame - fromFrame > maxFrames) {
    let bestAt = fromFrame; let bestScore = -1;
    for (let at = fromFrame; at + maxFrames <= toFrame; at += 10) {
      let count = 0; let level = 0;
      for (let i = at; i < at + maxFrames; i++) {
        if (speech[i]) { count++; level += rms[i] ?? 0; }
      }
      const score = count * 1000 + level;
      if (score > bestScore) { bestScore = score; bestAt = at; }
    }
    fromFrame = bestAt; toFrame = bestAt + maxFrames;
  }
  const pad = Math.round(buf.sampleRate * 0.15);
  const from = Math.max(0, fromFrame * frame - pad);
  const to = Math.min(mono.length, toFrame * frame + pad);
  const segment = mono.slice(from, to);
  let peak = 0;
  for (const v of segment) peak = Math.max(peak, Math.abs(v));
  if (peak < 0.005) throw new Error("这段声音太安静了，做不出音色包。靠近一点、声音大一点再录一段。");

  // Clean it the way the synthesis tools want it: rumble under the voice
  // cut, level brought up to a sane peak, 24kHz mono.
  const seconds = segment.length / buf.sampleRate;
  const ctx = new OfflineAudioContext(1, Math.ceil(seconds * PACK_SAMPLE_RATE), PACK_SAMPLE_RATE);
  const source = ctx.createBuffer(1, segment.length, buf.sampleRate);
  source.copyToChannel(segment, 0);
  const node = ctx.createBufferSource(); node.buffer = source;
  const highpass = ctx.createBiquadFilter(); highpass.type = "highpass"; highpass.frequency.value = 70;
  const gain = ctx.createGain(); gain.gain.value = Math.min(4, 0.89 / peak);
  node.connect(highpass); highpass.connect(gain); gain.connect(ctx.destination);
  node.start();
  const rendered = await ctx.startRendering();
  const samples = rendered.getChannelData(0);

  const inside = speechFrames(samples, PACK_SAMPLE_RATE);
  const speechInPack = inside.speech.filter(Boolean).length;
  let sum = 0;
  for (const v of samples) sum += v * v;
  const level = Math.sqrt(sum / Math.max(1, samples.length));
  const pitches = measurePitch(samples, PACK_SAMPLE_RATE);
  const at = (q: number) => (pitches.length >= 5 ? Math.round(percentile(pitches, q)) : null);
  return {
    blob: monoWav(samples, PACK_SAMPLE_RATE),
    duration: Math.round(rendered.duration * 100) / 100,
    sampleRate: PACK_SAMPLE_RATE,
    features: {
      pitchMedianHz: at(0.5), pitchLowHz: at(0.1), pitchHighHz: at(0.9),
      speechRatio: Math.round((speechInPack / Math.max(1, inside.speech.length)) * 1000) / 1000,
      speechSeconds: Math.round(speechInPack * 0.05 * 10) / 10,
      rmsDb: Math.max(-90, Math.round(20 * Math.log10(Math.max(level, 1e-6)) * 10) / 10),
    },
  };
}
