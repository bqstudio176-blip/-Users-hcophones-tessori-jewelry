# Audio studio

Voice comes first: it sets the length of every scene, the moment of every key image and the place of every effect.

## Order of work

1. Decide: `narration: { required, reason }` in `project.json`. A film may be silent, but only on purpose.
2. Write the lines: `scenes[].voiceOver = { text, direction, lead, tail }`. `lead` and `tail` are frames of picture around the speech.
3. `motion-lab narrate <project> --seeds 1,2,3`: records whole-script takes, listens to each with a recogniser that
   does not know the script, keeps the best one, and writes measured scene lengths and word times to `project.json`.
   It stops if what was said is not what was written.
4. Anchor to words: cues with `"word": "light", "frame": -4`, `wordTime(scene, 'light')` in React, `ctx.word("light")` in Blender.
   A repeated word is `"light#2"`. Blender shots that name `scenes` take their length from them.
5. `motion-lab music <project>`: writes the score to the measured timeline from `audio.music.brief`.
6. `motion-lab audio <project>`: mixes. `master` does it too, then checks picture and sound in the delivered file.

Changing the script, the profile or the timeline makes the recording or the score stale. Quality control reports it.

## Providers (`motion-lab providers`)

| Id | Gives | Needs |
|---|---|---|
| `elevenlabs` | voice, music, effects, alignment | `ELEVENLABS_API_KEY`, `npm install @elevenlabs/elevenlabs-js@2.85.0`, host `api.elevenlabs.io` |
| `local` | voice, alignment | `shared-tools/setup/setup-speech.sh`. Open models, no account, CPU is enough |
| `composer` | music | Nothing |
| `designer` | effects | Nothing |
| `mock` | test tones | Tests only. Quality control rejects them |

A provider that is not ready is an error. Nothing is ever substituted. Add one by implementing `AudioProvider`.
The ElevenLabs adapter is tested against a local server with the official SDK. Real generation needs a key.
Its commercial terms depend on the plan, so its assets stay "unverified" until a person confirms them.

A person's recording: `narrate <project> --from voice.wav --speaker "Name" --authorization "how it was given"`.
One file, lines in order. It is aligned, cut and mixed like any other take.

## Brand voice: `BRAND/audio-profile.json`

One per brand. `status: "proposed"` may be used for reviews and stays an open decision. Only the client makes it
`approved`, with `approvedBy`. `clonedFrom` requires the person's authorisation.

## Files

`PROJECTS/<id>/audio/`: `assets.json` (every take, its hash and its licence), `narration/`, `music/`, `sound-effects/`,
`mixing/` (stems, `final-audio.wav`, settings), `reports/audio-quality-report.md`. Takes are never overwritten.

## Mix

Voice: high-pass, noise reduction, equaliser, 2.8:1 compression, −18 LUFS working level. Music: opened at 2.2 kHz,
ducked 9 dB with 120 ms of anticipation, then placed at the brand's measured distance under the voice. Effects: near 1 : 1.
Master: gain to the brand's loudness and an oversampled limiter.

Quality control listens to the finished file: intelligibility, word timing, offset, loudness, clipping, silence,
music balance, masked effects, stale recordings and licences.
