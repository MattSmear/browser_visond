# browser_visond

Spikes, breathing and sniffs from one recording, drawn as a raster and played as music in the
browser: every spike plays one note, and every inhalation plays one drum note. It is the
ViSoND midimatrix (https://github.com/Smear-Lab/ViSoND) played note for note by a SoundFont player.

**Open it:** https://mattsmear.github.io/browser_visond/ in Chrome (the only browser tried), and press **Play**. The first Play
downloads the instrument file (148 MB), then plays.

## What is on the page

From the top: the sniff signal (arbitrary units); the sniffs per second (one mark per
inhalation, at its time, in the row of its sniff rate, fastest on top); and the units (one row
per unit, with a colored strip for its track, track 1 at the bottom). Each unit's colors run
from its own 5th percentile firing rate (lightest) to its 95th (darkest).

- Zoom time with the mouse wheel; pan by dragging; click a spot to read it. **Help** lists the rest.
- **Speed** sets how fast the picture scrolls and the notes play, compared with real time.
- **Sound settings** changes volume, scale, key, how many notes the units share, the lowest
  note, an instrument for each track and for the sniffs, and how long the notes ring.
- The sniffs open on the 808 `808_Classic_C2` from the lowest note C0 (**Sound settings**, Sniffs, Instrument: the Fischer TR-808 samples, the General MIDI instruments, then the 94 808s of the Free 808 Producer Kit; a sniff plays one of the samples at its note's
  pitch, to its end). A MIDI file leaves the sniffs' sample instruments out; a Fischer sample that stands for a General MIDI
  drum note is that note in it.

## The recording

Session 4131/3. 66 units kept by ViSoND's Kilosort builder at its notebook defaults (rate
at least 0.1 spikes/s; refractory-period filter), 1,484,699 spikes, in 3 tracks of
31, 20, 15 units (similar units share a track); 66 minutes; 19,655 inhalation
notes. The raw breathing signal is drawn and makes no sound.

## What is here

- `index.html` and the `.js` files: the viewer from SteinmetzLab/rasterViewer
  (https://github.com/SteinmetzLab/rasterViewer, forked at https://github.com/MattSmear/rasterViewer
  with its author's blessing), changed to draw and play ViSoND data (`visond_mode.js`, `visond_player.js`, `visond_clip.js`,
  `save_files.js`, `roll_dots.js`, `spiral_sound.js`, `video_panel.js`, edits to `viewer.js` and `traces.js`). That repository has no license file.
- `data/`: the session, in the viewer's file format (spike times, one row per unit, the breathing signal).
- `data/drum_samples.sf2`: the 116 samples of a real Roland TR-808 by Michael Fischer (Technopolis, 1994; https://github.com/tidalcycles/sounds-tr808-fischer; CC0 1.0),
  the sounds the Drums menus offer first, and in the Sniffs' Instrument menu; after them the 94 one-shot 808s of the Free 808 Producer Kit by TizWildin Entertainment (https://github.com/GareBear99/Free-808-Producer-Kit), which its README says are free to use in commercial and non-commercial productions, no credit required, and not to be redistributed as a sample pack.
- `video/`: the video of the recording, one view, shown above the lanes; its time is the recording's time.
- `soundfont/`: **FluidR3_GM** by Frank Wen, MIT license (`soundfont/FluidR3_GM-copyright.txt`).
  The file is stored in 4 parts because GitHub refuses files over 100 MB. The page joins
  them and checks the length and the SHA-256 (`74594e8f4250680adf590507a306655a299935343583256f3b722c48a1bc1cb0`) before using it.
- `vendor/`: the player, copied unchanged from npm: spessasynth_lib and spessasynth_core
  (Apache-2.0), stb-vorbis (Apache-2.0), fflate (MIT). The Save menu writes video with mediabunny (MPL-2.0), unchanged too.
  Versions and checksums: `vendor/SOURCES.txt`.

No license has been chosen yet for the changes made in this repository.
