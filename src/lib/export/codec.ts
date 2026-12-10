/**
 * H.264 codec-string selection for WebCodecs.
 * The `avc1.PPCCLL` string encodes profile, constraint flags and level; Chromium rejects (or the encoder
 * fails on) a level too small for the frame size / rate, so we pick the smallest level that fits.
 */

/** Force even dimensions (4:2:0 chroma needs them), minimum 2×2. Rounds down. */
export function evenSize(width: number, height: number): { width: number; height: number } {
  const ev = (n: number) => Math.max(2, Math.floor((Number.isFinite(n) ? n : 2) / 2) * 2);
  return { width: ev(width), height: ev(height) };
}

interface Level {
  /** level_idc, e.g. 31 for 3.1 */
  idc: number;
  /** Max frame size in macroblocks. */
  maxFs: number;
  /** Max macroblocks per second. */
  maxMbps: number;
  /** Max bitrate (Baseline/Main), kbit/s. High allows ×1.25. */
  maxBrKbps: number;
}

// ITU-T H.264 Table A-1.
const LEVELS: Level[] = [
  { idc: 30, maxFs: 1620, maxMbps: 40500, maxBrKbps: 10000 },
  { idc: 31, maxFs: 3600, maxMbps: 108000, maxBrKbps: 14000 },
  { idc: 32, maxFs: 5120, maxMbps: 216000, maxBrKbps: 20000 },
  { idc: 40, maxFs: 8192, maxMbps: 245760, maxBrKbps: 20000 },
  { idc: 41, maxFs: 8192, maxMbps: 245760, maxBrKbps: 50000 },
  { idc: 42, maxFs: 8704, maxMbps: 522240, maxBrKbps: 50000 },
  { idc: 50, maxFs: 22080, maxMbps: 589824, maxBrKbps: 135000 },
  { idc: 51, maxFs: 36864, maxMbps: 983040, maxBrKbps: 240000 },
  { idc: 52, maxFs: 36864, maxMbps: 2073600, maxBrKbps: 240000 },
  { idc: 60, maxFs: 139264, maxMbps: 4177920, maxBrKbps: 240000 },
  { idc: 61, maxFs: 139264, maxMbps: 8355840, maxBrKbps: 480000 },
  { idc: 62, maxFs: 139264, maxMbps: 16711680, maxBrKbps: 800000 },
];

/** Profile prefixes, tried in order of quality. 42E0 = Constrained Baseline. */
export const AVC_PROFILES = [
  { name: 'High', prefix: '6400', brFactor: 1.25 },
  { name: 'Main', prefix: '4D40', brFactor: 1 },
  { name: 'Constrained Baseline', prefix: '42E0', brFactor: 1 },
  { name: 'Baseline', prefix: '4200', brFactor: 1 },
] as const;

/** Smallest H.264 level_idc that fits the size, rate and bitrate (null if beyond level 6.2). */
export function avcLevelFor(width: number, height: number, fps: number, bitrate: number, brFactor = 1): number | null {
  const mbs = Math.ceil(width / 16) * Math.ceil(height / 16);
  const mbps = mbs * Math.max(1, fps);
  const kbps = bitrate / 1000;
  for (const l of LEVELS) {
    // Each dimension must also fit in sqrt(8 * MaxFS) macroblocks.
    const maxDimMb = Math.sqrt(8 * l.maxFs);
    if (mbs > l.maxFs || Math.ceil(width / 16) > maxDimMb || Math.ceil(height / 16) > maxDimMb) continue;
    if (mbps > l.maxMbps) continue;
    if (kbps > l.maxBrKbps * brFactor) continue;
    return l.idc;
  }
  return null;
}

/** Candidate codec strings (best profile first) for a given output. */
export function avcCodecCandidates(width: number, height: number, fps: number, bitrate: number): string[] {
  const out: string[] = [];
  for (const p of AVC_PROFILES) {
    const lvl = avcLevelFor(width, height, fps, bitrate, p.brFactor) ?? avcLevelFor(width, height, fps, 0, p.brFactor);
    if (lvl == null) continue;
    out.push(`avc1.${p.prefix}${lvl.toString(16).toUpperCase().padStart(2, '0')}`);
  }
  return out;
}

export function baseEncoderConfig(codec: string, width: number, height: number, fps: number, bitrate: number): VideoEncoderConfig {
  return {
    codec,
    width,
    height,
    bitrate: Math.max(100_000, Math.round(bitrate)),
    framerate: fps,
    bitrateMode: 'variable',
    latencyMode: 'quality',
    avc: { format: 'avc' },
  };
}

/**
 * First H.264 encoder config the browser accepts for this output, or null when WebCodecs H.264 encode is
 * unavailable (no VideoEncoder, insecure context, or the codec is not compiled in).
 */
export async function pickH264Config(
  width: number,
  height: number,
  fps: number,
  bitrate: number,
): Promise<VideoEncoderConfig | null> {
  if (typeof VideoEncoder === 'undefined' || typeof VideoEncoder.isConfigSupported !== 'function') return null;
  const size = evenSize(width, height);
  for (const codec of avcCodecCandidates(size.width, size.height, fps, bitrate)) {
    const config = baseEncoderConfig(codec, size.width, size.height, fps, bitrate);
    try {
      const res = await VideoEncoder.isConfigSupported(config);
      if (res.supported) return res.config ?? config;
    } catch {
      // TypeError for malformed configs in some builds; try the next profile.
    }
  }
  return null;
}
