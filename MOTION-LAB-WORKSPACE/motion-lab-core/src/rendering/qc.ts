import { exec } from '../utilities/exec.js';
import type { Finding } from '../validation/brand.js';

export interface QcExpectation { width: number; height: number; fps: number; durationInFrames: number; lufs?: number; truePeak?: number }
export interface QcReport { file: string; pass: boolean; facts: Record<string, string | number>; findings: Finding[] }

/** Inspects the delivered file itself. Decodes every frame, so a pass means that it plays from start to end. */
export const qualityControl = async (file: string, want: QcExpectation): Promise<QcReport> => {
  const findings: Finding[] = [];
  const need = (ok: boolean, check: string, message: string, level: Finding['level'] = 'error') => { if (!ok) findings.push({ level, check, message }); };
  const probe = JSON.parse((await exec('ffprobe', ['-v', 'error', '-count_frames', '-show_streams', '-show_format', '-of', 'json', file])).stdout) as { streams: Record<string, string>[]; format: Record<string, string> };
  const v = probe.streams.find((s) => s.codec_type === 'video');
  const a = probe.streams.find((s) => s.codec_type === 'audio');
  if (!v) return { file, pass: false, facts: {}, findings: [{ level: 'error', check: 'file', message: 'No video stream' }] };

  const [n, d] = v.r_frame_rate!.split('/').map(Number) as [number, number];
  need(v.codec_name === 'h264' && v.pix_fmt === 'yuv420p', 'codec', `${v.codec_name} ${v.pix_fmt}, expected h264 yuv420p`);
  need(Number(v.width) === want.width && Number(v.height) === want.height, 'resolution', `${v.width}x${v.height}, expected ${want.width}x${want.height}`);
  need(n / d === want.fps, 'frame rate', `${n / d} fps, expected ${want.fps}`);
  need(Number(v.nb_read_frames) === want.durationInFrames, 'frames', `${v.nb_read_frames} decoded frames, expected ${want.durationInFrames}`);
  need(v.color_space === 'bt709' && v.color_transfer === 'bt709' && v.color_primaries === 'bt709', 'colour', `Tagged ${v.color_space}/${v.color_transfer}/${v.color_primaries}, expected bt709`);
  need(Number(v.start_time) === 0, 'sync', `Picture starts at ${v.start_time}s`, 'warning');

  const { stderr } = await exec('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-vf', 'blackdetect=d=0.1:pix_th=0.03,freezedetect=n=-66dB:d=1.2', ...(a ? ['-af', 'ebur128=peak=true:framelog=quiet'] : []), '-f', 'null', '-']);
  for (const m of stderr.matchAll(/black_start:([\d.]+) black_end:([\d.]+)/g)) need(false, 'picture', `Black from ${m[1]}s to ${m[2]}s`, 'warning');
  for (const m of stderr.matchAll(/freeze_start: ([\d.]+)/g)) need(false, 'picture', `Image completely still from ${m[1]}s`, 'warning');
  for (const m of stderr.matchAll(/^.*(?:error while decoding|corrupt|Invalid data).*$/gim)) need(false, 'decode', m[0]);

  const facts: QcReport['facts'] = {
    duration: Number(probe.format.duration), frames: Number(v.nb_read_frames), fps: n / d, resolution: `${v.width}x${v.height}`,
    codec: `${v.codec_name} ${v.profile}`, colour: v.color_space ?? 'untagged', videoMbps: +(Number(v.bit_rate) / 1e6).toFixed(2), sizeMB: +(Number(probe.format.size) / 1e6).toFixed(2),
  };
  if (a) {
    const summary = stderr.slice(stderr.lastIndexOf('Summary:'));
    const lufs = Number(summary.match(/I:\s+(-?[\d.]+) LUFS/)?.[1]);
    const peak = Number(summary.match(/Peak:\s+(-?[\d.]+) dBFS/)?.[1]);
    const drift = Math.abs(Number(a.duration) - Number(v.duration)) * want.fps;
    Object.assign(facts, { audio: `${a.codec_name} ${a.sample_rate} Hz`, lufs, truePeak: peak, avDriftFrames: +drift.toFixed(2) });
    need(a.sample_rate === '48000', 'audio', `${a.sample_rate} Hz, expected 48000`);
    need(drift <= 1.5, 'sync', `Sound and picture lengths differ by ${drift.toFixed(1)} frames`);
    if (want.lufs !== undefined) need(Math.abs(lufs - want.lufs) <= 1, 'loudness', `${lufs} LUFS, target ${want.lufs}`, 'warning');
    // AAC may overshoot the master slightly.
    if (want.truePeak !== undefined) need(peak <= want.truePeak + 0.5, 'loudness', `True peak ${peak} dBTP, limit ${want.truePeak}`);
  } else need(false, 'audio', 'No audio stream');
  return { file, pass: !findings.some((f) => f.level === 'error'), facts, findings };
};
