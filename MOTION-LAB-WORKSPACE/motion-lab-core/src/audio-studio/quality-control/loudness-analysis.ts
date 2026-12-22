import { exec } from '../../utilities/exec.js';

/** Integrated loudness, range and true peak (EBU R128). */
export const measureLoudness = async (file: string) => {
  const { stderr } = await exec('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-map', '0:a:0', '-af', 'ebur128=peak=true:framelog=quiet', '-f', 'null', '-']);
  const s = stderr.slice(stderr.lastIndexOf('Summary:'));
  const n = (re: RegExp) => Number(s.match(re)?.[1] ?? NaN);
  return { lufs: n(/I:\s+(-?[\d.]+|-inf) LUFS/), range: n(/LRA:\s+([\d.]+) LU/), truePeak: n(/Peak:\s+(-?[\d.]+) dBFS/) };
};
