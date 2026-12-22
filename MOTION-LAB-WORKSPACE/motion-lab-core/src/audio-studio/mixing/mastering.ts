import { exec } from '../../utilities/exec.js';
import { SAMPLE_RATE } from '../../engines/audio/synth.js';
import { measureLoudness } from '../quality-control/loudness-analysis.js';
import { db } from './wav.js';

/**
 * Plain gain to the loudness target, then an oversampled limiter for the few peaks above the
 * ceiling. loudnorm's one-size dynamic mode pumps quiet passages, so it is not used.
 * The limiter costs a little loudness: a second pass measures and corrects it.
 */
export const master = async (input: string, output: string, lufs: number, truePeak: number) => {
  let gain = lufs - (await measureLoudness(input)).lufs;
  if (!Number.isFinite(gain)) throw new Error('The mix is silent');
  for (let pass = 0; pass < 3; pass++) {
    await exec('ffmpeg', ['-y', '-v', 'error', '-i', input, '-af',
      `volume=${gain.toFixed(3)}dB,aresample=192000,alimiter=limit=${db(truePeak - 0.4).toFixed(4)}:attack=4:release=120:level=false:latency=true,aresample=${SAMPLE_RATE}`,
      '-c:a', 'pcm_s24le', output]);
    const miss = lufs - (await measureLoudness(output)).lufs;
    if (Math.abs(miss) < 0.3) break;
    gain += miss;
  }
  return { gain, ...(await measureLoudness(output)) };
};
