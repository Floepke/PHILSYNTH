// Module reference shown in the controller panel below the controllers / editors (see main.js
// select()): per module type a short summary, one description per controller (what it does to
// the module's output) and usage notes. Static HTML only (no user text).
// test/moduledocs.test.mjs checks that every controller of every stock module is described.
import { controllerNumber } from './params.js';

// ---- shared texts ----
const OUT_CONTROLLER = 'Picks the controller (by number) of the modules this module is cabled to that it drives. The value shows the number and the controller name of the connected module(s).';
const OUT_MIN = 'Lowest value the controlled controller reaches, in % of that controller\'s range.';
const OUT_MAX = 'Highest value the controlled controller reaches, in % of that controller\'s range. Out Max below Out Min inverts the modulation.';
const MOD_PARAMS = {
    outController: OUT_CONTROLLER, outMin: OUT_MIN, outMax: OUT_MAX,
    outSmooth: 'Smooths the output after Out Min/Out Max and amplitude mapping (0–5000 ms). 0 is off. A step moves about 63% toward its target in this time, softening MIDI retriggers and trim changes. Each control cable starts from its target controller\'s current value. In LFO audio modes it smooths gain or pan, starting from the first audio value.',
};
const MOD_CABLE = '<kbd>Shift</kbd> + drag from this module to the module to control (control cables are dashed). One modulator can drive several modules; each gets the same controller number.';
const NOTES_IN = 'Notes trigger it: select it and play the MIDI keyboard, send a clip to it, or <kbd>Shift</kbd> + drag a MULTIMIDI into it.';

const POLYPHONY = 'Number of voices (notes that can sound at once). A new note beyond this steals the oldest voice.';
const ENV_CURVES = {
    atkCurve: 'Shape of the attack. 0 = Linear (a straight rise); +100 % = the analog RC charge curve (fast start that slows into the peak, as charging toward 1.5); negative values give the inverse, a slow start that shoots up at the end. The attack time stays exact.',
    decCurve: 'Shape of the decay toward Sustain. 0 = Linear; +100 % = analog exponential (falls fast, then eases into the sustain level, -60 dB of the distance at the end of the Decay time); negative = the inverse (holds, then drops). With Sustain at 0 it moves together with Release Curve.',
    relCurve: 'Shape of the release, like Decay Curve: 0 = Linear, +100 % = analog exponential fade (-60 dB at the end of the Release time), negative = holds and then drops off.',
};
const ADSR_EDITOR = 'drag the peak (Attack time), the corner (Decay time and Sustain level), the end (Release time) or the round dot in the middle of a stage (up/down sets its Curve). It moves the real controllers, so the graph and the sliders always agree; double-click a handle to reset it. The time axis is logarithmic per stage (1 ms up to the controller\'s maximum), the sustain plateau has a fixed width. Right-click the graph for <b>Copy ADSR</b> / <b>Paste ADSR</b>: copies Attack, Decay, Sustain, Release and the three Curves to another module\'s ADSR editor (OSC, OPERATOR, ADSR, SAMPLER, WAVETABLE, SPECTRA, IMAGE SAMPLER; Sustain is converted between 0–1 and %, values beyond the target\'s range are clamped). Paste is one undo step.';
const VOICE_ENV = {
    attack: 'Time for each note to rise from silence to full level.',
    decay: 'Time to fall from full level to the Sustain level.',
    sustain: 'Level held while the key is down, relative to the peak. At 0 the envelope is a pure decay and Decay / Release move together.',
    release: 'Time to fade out after the key is released.',
    gain: 'Output level of the module.',
};
const INTERPOLATION = 'How sample values between table points are read: Off = nearest sample (gritty, lo-fi), Linear, Spline = smooth cubic (cleanest).';
const SYNC_UNIT = 'Time base of the delay: ms gives 0–10,000 milliseconds; 1/4, 1/8 or 1/16 turns the delay slider into musical lengths (1/4 up to 64 of that note value, dotted and triplet lengths included), synced to the BPM of this patch level\'s Output.';

export const DOCS = {
    OUT: {
        summary: 'The Output of the patch level: every audio cable into it is summed and played (at the top level) or sent out of the Patch module (inside a Patch). It also holds the tempo and the global tuning of this level. It cannot be deleted.',
        params: {
            volume: 'Master volume: scales the summed audio before it leaves this level.',
            bpm: 'Tempo in beats per minute, where one beat = 1/4 (a quarter note). Drag with 0.01 BPM precision; scrolling adds or subtracts 1 BPM and keeps the fraction. The sequencer plays at this tempo when this patch level is played, and synced LFOs, DELAY and ECHO times on this level follow it. Older projects retain whole-BPM rounding for tempo automation and modulation.',
            transpose: 'Shifts every note entering this patch level by whole semitones (−48…+48).',
            cents: 'Fine-tunes every note entering this patch level by up to ±100 cents.',
        },
        notes: [
            'Below the controllers: <b>Song/Patch Name</b>, <b>Creator</b> (the name of whoever made it) and a <b>Comments</b> box for notes about the song or patch; all are saved with the project.',
            '<b>Creation Timestamp</b> and <b>Modified Timestamp</b> in Song facts show the project\'s creation and last manual file-save times in local time. New projects keep their creation timestamp; Save and Save As update the modified timestamp only when successful. Autosave and undo/redo leave it unchanged. A missing timestamp (including creation dates in older projects) is shown as —.',
            '<b>Song facts</b> below Comments shows the main song\'s length (HH:MM:SS at its current Output tempo), project note and measure counts, average note frequency and the five most used pitches. Counts cover all project TimeLines; each linked-clip occurrence and stored idea note counts, but generated notes and hidden Patch instances do not. Measures follow each TimeLine\'s time signatures. Pitch statistics use stored note pitches (A4 = 440 Hz), equally weighted per note.',
            'Inside a Patch, MIDI cables (MULTIMIDI, STRUM, TRILL) and modulator cables (LFO, ADSR, ENVELOPE, VELOCITY2CTL, PITCH2CTL, SOUND2CTL) into the Output pass out over the Patch module\'s cables. At the top level a modulator cabled into the Output drives the Output\'s own controllers.',
        ],
    },

    OSC: {
        summary: 'Polyphonic oscillator synthesizer: every incoming note plays its own voice with the chosen waveform, shaped by a per-voice ADSR envelope and the note velocity.',
        params: {
            polyphony: POLYPHONY,
            wave: 'Waveform of every voice: Sine, Tri/Saw (a triangle that morphs into a saw with Deform Waveform), Saw, Square, Half sine, five unpitched noise colours (White, Pink, Brown, Blue, Violet: dark to bright), Noise (sampler), Sine (split inwards/outwards), or Sine (Tilt Deform). Noise (sampler) plays generated white noise like a sampled recording: C4 is normal speed, each octave down halves playback speed and each octave up doubles it. Lower keys sound stretched and darker; pitch bends change the playback speed. Each voice has its own noise stream, with no repeating loop.',
            ...VOICE_ENV,
            duty: 'Deform Waveform reshapes each cycle (50 % = the classic shape): the pulse width of Square, the rise/fall balance of Tri/Saw, the bow length of Half sine (100 % fills the period, 0 % is silent). Sine (Tilt Deform) is a pure sine at 50 %; toward 0 % and 100 % it smoothly leans in opposite directions, adding harmonics and becoming sharply pointed at the endpoints. These harmonics fade out near Nyquist to prevent aliasing. Sine (split inwards/outwards) is a pure sine at 50 %: below that, silence cuts outward from the centre; above, silence cuts inward from both edges. The remaining sine stays at its original scale and position, without compression or stretching. Both 0 % and 100 % are silent for split sine. Cuts can introduce sharp edges and extra harmonics. Hidden for noise.',
            modulation: 'Phase modulation from the audio input: at 100 %, input amplitude 1 shifts each voice by one full cycle. 0 % (default) disables phase modulation.',
            frequencyModulation: 'Linear frequency modulation from the same audio input, in Hz per unit of input amplitude: at 100 Hz, input 1 adds 100 Hz and input −1 subtracts 100 Hz. Frequency can pass through zero and reverse. 0 Hz (default) disables frequency modulation.',
            ...ENV_CURVES,
        },
        notes: [
            NOTES_IN,
            'The waveform preview below the controllers shows the current shape (two cycles).',
            `<b>ADSR editor</b> (below the waveform): ${ADSR_EDITOR}`,
            'The Attack/Decay/Release Curves start at +100 % (analog RC shapes); set them to 0 for straight linear stages.',
            'The same audio input modulates every voice; stereo is averaged and inputs are summed. Phase and frequency modulation work together on pitched waveforms, not noise or Noise (sampler). Strong or audio-rate modulation can alias.',
        ],
    },

    OPERATOR: {
        summary: 'Monophonic sine operator for custom FM instruments. MIDI triggers its ADSR; audio input can modulate its waveform phase and frequency. Chain operators as modulators and carriers, or send several carriers to the Output.',
        params: {
            modulation: 'Scales phase modulation from the incoming audio, not the output volume. At 100 %, input amplitude 1 shifts the sine phase by one full cycle (2 pi radians); at 0 phase modulation is disabled. Range 0–1000 %. Stereo is averaged and multiple audio inputs are summed. Quieter source audio gives less modulation.',
            frequencyModulation: 'Linear frequency modulation from the same audio input, in Hz per unit of input amplitude: at 100 Hz, input 1 adds 100 Hz and input −1 subtracts 100 Hz. Stereo is averaged. Frequency can pass through zero and reverse; phase and frequency modulation can be used together. 0 Hz (default) disables frequency modulation.',
            feedback: 'Internal self-modulation: feeds the previous oversampled sine value back into its phase, before the envelope and output level. At 100 % the phase depth is one cycle. Higher values produce bright or noisy timbres. This is a one-internal-sample delay, not a block-delayed cable.',
            ...VOICE_ENV,
            ...ENV_CURVES,
            velocity: 'How much MIDI velocity changes output level (and hence downstream modulation strength): 0 % ignores velocity; 100 % follows it fully.',
        },
        notes: [
            NOTES_IN,
            'Follows fractional MIDI pitch and live changes from TUNING and MULTIMIDI, including cent offsets and OVERTONE ratios. No separate tuning or ratio controls.',
            'Example: MULTIMIDI sends notes to A and B; audio A → B → Output. A shapes B\'s timbre. Send A through its own MULTIMIDI for a different OVERTONE ratio. MIDI cables do not automatically follow audio cables.',
            'One voice per OPERATOR (a new note replaces the previous one). For polyphonic FM, put the entire network in a Patch and raise Instances. Pick an OPERATOR or a MIDI-only module such as MULTIMIDI as the Input Module; notes play separate copies of the whole network.',
            'Each operator uses 4× oversampling, interpolated input and a low-pass downsampling filter to reduce aliasing; it does not eliminate all aliasing. The filter delays audio by about eight samples per operator. Audio feedback cable loops are not supported; use Feedback for self-modulation.',
            'Input audio alone makes no sound and is never mixed directly into the output. Level and ADSR shape both audible loudness and the modulation sent to another operator.',
            `<b>ADSR editor</b>: ${ADSR_EDITOR}`,
        ],
    },

    SAMPLER: {
        summary: 'Polyphonic sample player: one loaded audio sample is spread over the keyboard. C4 (MIDI 60) plays it at its own pitch; every semitone up plays it faster and higher. Each note is shaped by an ADSR envelope.',
        params: {
            polyphony: POLYPHONY,
            ...VOICE_ENV,
            ...ENV_CURVES,
            transpose: 'Shifts the sample\'s pitch in semitones; use it (with Finetune) to put the sample\'s own pitch on C4.',
            finetune: 'Fine pitch correction of the sample, ±100 cents.',
            interpolation: INTERPOLATION,
            selStart: 'Start of the playback region, in % of the sample. Modulate it to move the window through the sample.',
            selLength: 'Length of the playback region, in % of the sample.',
            playMode: 'How each note plays the region: Forward (once), Reverse (once backwards), Ping Pong (back and forth, starting at the region start), Ping Pong (start reversed) (back and forth, starting at the region end), Forward Loop / Reverse Loop (repeat while the note sounds).',
        },
        notes: [
            NOTES_IN,
            '<b>Start phase:</b> incoming note Phase offsets the starting position within Selection Start / Selection Length. 0 % keeps the normal start; 25 % starts a quarter of the way along the initial playback direction; 50 % starts in the middle. Forward modes measure from the region start; reversed modes measure from its end. Ping Pong keeps its initial direction and bounces normally. Phase wraps every 100 % and is applied on each note trigger.',
            '<b>Load Sample</b> (or drop an audio file on the picture): WAV, AIFF, FLAC, MP3, OGG… up to 60 s, mono or stereo. The audio is saved inside the project and .phmod files.',
            '<b>Sample editor:</b> drag to select the region, drag its edges to trim; double-click (or <kbd>Ctrl/Cmd</kbd> + <kbd>A</kbd>) selects everything. <kbd>Backspace</kbd> / <kbd>Delete</kbd> or a short right-click inside the region cuts it out (undo with <kbd>Ctrl/Cmd</kbd> + <kbd>Z</kbd>). Hold the right button for 250 ms for <b>Normalize</b> (peak to full scale) and <b>Center</b> (removes DC offset) on the selected region.',
            `<b>ADSR editor</b> (below the sample): ${ADSR_EDITOR}`,
            'The Attack/Decay/Release Curves default to 0 (linear).',
        ],
    },

    SPECTRA: {
        summary: 'Additive synth with 128 sine partials and editable amplitudes and pitches. Automatically generates samples with random overtone phases and crossfades between them.',
        params: {
            polyphony: POLYPHONY,
            ...VOICE_ENV,
            ...ENV_CURVES,
            sampleLength: 'Rendered sample duration at C4: 1–16 seconds, in 0.1-second steps (default 15). Changing it rebuilds the shared sample, then crossfades without restarting held notes. Higher notes play shorter cycles; lower notes play longer ones. This is a render setting, not an instantaneous time-stretch control.',
            gain: 'Output gain after the per-note curved ADSR envelope.',
        },
        notes: [
            NOTES_IN,
            'Amp and Pitch tabs: x is overtone 1–128. Drag to set only the overtone where the drag starts; right-drag resets that overtone to zero. Shift+drag previews a straight dashed line; on release, the overtones whose centers it covers snap onto it. Select an overtone and type a value for precise editing. Reset tab restores only the current graph. Graphs are saved with the module, not exposed as controllers.',
            'Waveform tab: draw one cycle to set the 128 Amp values, right-drag to flatten a region, or choose Clear waveform to silence all overtones. The converter keeps harmonic amplitudes, not phase or DC, and does not change Pitch. Only the resulting Amp values are saved; the reference waveform rebuilt from Amp edits or a reopened editor uses undetuned harmonics with fixed phase, not the random phases used in playback.',
            'Amp is 0–100%. Pitch is −100…+100% of one harmonic spacing: a partial can reach its previous or next harmonic. Overtone 1 is the C4 fundamental. Phase is automatic, not an editable graph.',
            'Every new sample uses independent random phases for all 128 overtones. The next sample is prepared ahead of time and starts fading in when the oldest sounding note wraps. All voices share this refreshed sample; SAMPLE LENGTH sets its C4 cycle (default 15 seconds), halved one octave above and doubled one octave below.',
            'Copies of the same SPECTRA inside a multiple-instance PATCH share samples. A loop boundary in any copy refreshes the sample; other copies crossfade to it without restarting their notes. Voices, ADSR and pitch drift remain independent. Separate SPECTRA modules generate their own samples.',
            'Cycle transitions are linear fades of up to 4 seconds, shortened to a quarter of the leader note\'s loop on high notes. Sample edits wait for an existing fade to finish before starting a 20 ms replacement fade, so transitions are not interrupted. If rendering is too slow for short cycles, the current loop continues until a new sample is ready.',
            'Detuned partials can beat or fade through cancellation; longer loops do not eliminate this effect. Upper partials can alias at high pitches.',
            'Graph and length edits generate a replacement sample; playback keeps the current sample until it is ready. Shorter samples use less memory and build faster but refresh more often; fast continuous length modulation can delay replacement until it settles. Automatic phase refresh does not change Amp/Pitch settings.',
            `<b>ADSR editor</b>: ${ADSR_EDITOR}`,
        ],
    },

    WAVETABLE: {
        summary: 'Polyphonic wavetable synthesizer: a wavetable is a row of single-cycle waveforms (frames). Every note plays the table at its pitch, crossfading between neighbouring frames, and is shaped by an ADSR envelope.',
        params: {
            polyphony: POLYPHONY,
            ...VOICE_ENV,
            ...ENV_CURVES,
            position: 'Position in the table (0–100 %). Moves smoothly through the frames; route an LFO or ADSR to it for the typical wavetable movement.',
            block: 'Samples per frame. Auto reads it from the file (Serum / Vital WAV: 2048, Surge .wt / WaveEdit: 256) or guesses it; set it by hand for raw WAV tables.',
            interpolation: INTERPOLATION,
        },
        notes: [
            NOTES_IN,
            '<b>Load Wavetable</b> (or drop a .wav / .wt on the picture) replaces the built-in table (sine → triangle → saw → square). High notes play band-limited copies of each frame, so they do not alias.',
            `<b>ADSR editor</b> (below the wavetable): ${ADSR_EDITOR}`,
            'The Attack/Decay/Release Curves default to 0 (linear).',
        ],
    },

    IMAGESAMPLER: {
        summary: 'Polyphonic synthesizer that plays a picture: a scanner lies on the image and every note reads the colours along it once per cycle at its pitch, so the colours are the waveform. Red, green and blue are read separately; each speaker plays its own + or − amount of every colour. Each note is shaped by an ADSR envelope with stage curves.',
        params: {
            polyphony: POLYPHONY,
            ...VOICE_ENV,
            ...ENV_CURVES,
            redLeft: 'How much red the left speaker plays, −100…+100 %: positive plays the colour as it is, negative inverted (bright pulls the wave down instead of up), 0 = no red on the left. Default: +100 %.',
            greenLeft: 'How much green the left speaker plays, −100…+100 % (negative = inverted, 0 = off). Default: +50 %.',
            blueLeft: 'How much blue the left speaker plays, −100…+100 % (negative = inverted, 0 = off). Default: off.',
            redRight: 'How much red the right speaker plays, −100…+100 % (negative = inverted, 0 = off). Default: off.',
            greenRight: 'How much green the right speaker plays, −100…+100 % (negative = inverted, 0 = off). Default: +50 %.',
            blueRight: 'How much blue the right speaker plays, −100…+100 % (negative = inverted, 0 = off). Default: +100 %.',
            scanType: 'Shape of the scanner: <b>Line</b> = a straight line at Rotation; <b>Propellor</b> = a line that spins around its centre at Propellor Speed, so the waveform keeps changing; <b>Oval</b> = an ellipse (Width / Height / Rotation) scanned once around per cycle, counterclockwise from the end of its width axis: a closed path, so the waveform has no jump and sounds softer; <b>Triangle</b> = the triangle through its three corners (X1 / Y1, X2 / Y2, X3 / Y3), scanned from corner 1 to 2 to 3 and back; <b>Rectangle</b> = a rectangle (Width / Height / Rotation as the Oval) scanned once around, counterclockwise from the middle of its width side. Triangle and Rectangle are closed paths too, run at an even speed along their edges; their corners give the wave sharper bends than the Oval. The controllers of the chosen type appear below the shared ones.',
            x: 'Horizontal position of the scanner\'s centre on the image (0 % = left edge, 100 % = right edge). Shared by every scanner type except the Triangle, which has its own corners.',
            y: 'Vertical position of the scanner\'s centre on the image (0 % = top edge, 100 % = bottom edge). Shared by every scanner type except the Triangle, which has its own corners.',
            length: 'Length of the scanner. Line: in % of the image measured edge to edge in the Line\'s direction, so a centred Line at 100 % (the default) reaches exactly both edges: the full width when horizontal, the full height when vertical, corner to corner on the diagonal. Propellor: in % of the image diagonal, tip to tip (so it keeps its length while it spins). Longer scanners cross more of the picture: more detail and more harmonics in the waveform. Line and Propellor only.',
            rotation: 'Line scanner: its angle in degrees (0° = horizontal, scanning left to right; positive turns it counterclockwise).',
            ovalWidth: 'Oval and Rectangle scanner: the length of its width axis (the one at Rotation, where every cycle starts), in % of the image width.',
            ovalHeight: 'Oval and Rectangle scanner: the length of its height axis (square to the width axis), in % of the image height. Width or Height 0 flattens the shape into a line that is scanned there and back.',
            ovalRotation: 'Oval and Rectangle scanner: its angle in degrees (0° = the width axis horizontal, positive turns it counterclockwise).',
            triX1: 'Triangle scanner: horizontal position of corner 1, where every cycle starts and ends (0 % = left edge, 100 % = right edge).',
            triY1: 'Triangle scanner: vertical position of corner 1 (0 % = top edge, 100 % = bottom edge).',
            triX2: 'Triangle scanner: horizontal position of corner 2, the second corner the scan passes.',
            triY2: 'Triangle scanner: vertical position of corner 2.',
            triX3: 'Triangle scanner: horizontal position of corner 3, the last corner before the scan returns to corner 1.',
            triY3: 'Triangle scanner: vertical position of corner 3. All three corners on one line flatten the triangle into a line that is scanned there and back.',
            speed: 'Propellor scanner: turns per second (negative = clockwise). Slow speeds sweep the timbre; tens of turns per second give a buzzing, audio-rate movement. All voices spin at the same speed; a note\'s start phase (from a MULTIMIDI\'s Phase / Random Phase, 0–100 % = 0–360°) turns its own propellor ahead by that angle, so with Random Phase every voice of a chord plays its own spinning propellor (a wide, chorus-like sound). Notes at phase 0 share one propellor.',
            resolution: 'How many points along the scanner make the waveform, 2…1024 (default 64; the slider is logarithmic). Modulation and automation round to whole points, just like manual edits. Older projects above 1024 are capped at 1024. The colours are read at those points, evenly spaced; each point takes the average colour of its stretch of the scanner. Few points give a coarse, simple wave that jumps between shapes as the scanner moves (2 points with Linear = a triangle); many points give all the detail of the picture, sharper and more intense. The dots on the scanner show the points (up to 128). The points are read once and shared by all voices, and only again when the scanner moves, so fewer points also cost less CPU while a Propellor spins.',
            waveInterpolation: 'How the waveform is read between scanner points: Linear (default) joins points with straight lines; Spline uses a smooth periodic cubic curve, especially useful at low Resolution. Spline can overshoot the sampled points. Changes crossfade while notes are playing.',
        },
        notes: [
            NOTES_IN,
            '<b>Stock wavetable</b>: without a picture of its own the module plays the built-in stock picture (it is not saved in files). Every row is one full wave cycle from the left to the right edge, and from top to bottom the rows morph through sine, triangle, organ (harmonics), formant (vocal), square, saw, hard sync, narrow pulse, stepped (bitcrushed) and two noisy waves. The default Line (Y 50 %) plays the saw in the middle (with green\'s octave saw mixed in by the default colour amounts); moving Y (by hand, LFO or automation) sweeps from soft to bright to gritty. Green holds the same waves an octave up and blue a step further in the morph and a quarter cycle later, so the colour amounts mix octave, timbre and stereo; Oval, Triangle, Rectangle and a turned Line cross several rows and play mixtures.',
            '<b>Load Image</b> (or drop a picture on the photo): PNG, JPEG, WebP… Original dimensions and RGB pixels are kept (up to 8192 px per side) and saved inside the project and .phmod files. Larger pictures are rejected, not resized. Transparency is mixed onto black. Large pictures use more memory and increase project size. <b>Stock Image</b> (next to it while an own picture is loaded) goes back to the stock wavetable.',
            'Scanner/table generation and voice playback run in C++/Wasm when available, with a JavaScript fallback. Identical images share one prepared image pyramid across Patch instances; each instance keeps its own scanner, waveform tables and notes.',
            '<b>Scanner editor</b> (on the photo): drag the centre dot or click anywhere to move the scanner (X / Y); drag an end to set Length (and Rotation for the Line). Double-click the centre to reset X / Y, an end to reset Length / Rotation. The arrow shows the scan direction: every cycle runs from the round start to the arrow. <b>Oval</b> and <b>Rectangle</b>: drag the square handles to set Width and Height, and the ring on the stalk beyond the Width handle around the centre to set Rotation (double-click a handle to reset it); the arrow shows the way round. <b>Triangle</b>: drag a numbered corner to place it, the centre dot (or click anywhere) to move the whole triangle; double-click a corner to reset it, the centre to reset all three.',
            '<b>Colour mix:</b> each speaker has its own + / − amount of red, green and blue and plays their sum, scaled down when the amounts add up to more than 100 % (all three at +100 % play their average). A negative amount inverts that colour, so e.g. red +100 % and blue −100 % on one side play the colour <i>difference</i>, which cancels the brightness both share; the same colour at + on the left and − on the right gives a wide stereo image. In natural photos red, green and blue mostly follow the brightness, so flipping signs is a quick way to search for very different sounds. The amounts glide, so an LFO on them is click-free.',
            'The average colour along the scanner is removed (no DC offset), and high notes play a smoothed copy of the waveform, so they do not alias harshly. When the scanner or Resolution changes while notes sound, the old and new waveform crossfade, so moving it is click-free.',
            `<b>ADSR editor</b> (below the photo): ${ADSR_EDITOR}`,
            '<b>Waveform</b> (above the photo): two side-by-side cycles of the current scanner, left speaker on the left (L) and right speaker on the right (R), both in the module colour. Follows scanner movement, Resolution, Waveform Interpolation and colour amounts; the Propellor follows the angle shown on the photo. This is the source wave before the envelope, Gain and each note\'s pitch-dependent smoothing or phase offset.',
        ],
    },

    RECORDER: {
        summary: 'Records its incoming sound into the TimeLine while passing it through for monitoring.',
        params: {
            armed: 'Enable this recorder for the TimeLine record button.',
            lane: 'TimeLine lane to record into, numbered from 1. Scroll to move one lane at a time.',
            channels: 'Record the left input as mono, or record both channels as stereo.',
        },
        notes: [
            'Connect an INPUT or another audio module. Arm one or more RECORDER modules on different lanes, then arm and start TimeLine recording. Recording stops at an existing clip on its lane.',
        ],
    },

    INPUT: {
        summary: 'Audio input of the computer (microphone, line in, audio interface) as a sound source in the patch.',
        params: {
            mic: 'Input device. The list appears once microphone access is granted; <i>System default</i> follows the system setting.',
            gain: 'Input level trim, −24…+24 dB. Watch the meter: 0 dB is full scale.',
            channel: 'Which input channels play: Stereo, Left or Right only (on both sides), or Mono (L + R summed).',
        },
        notes: [
            'Echo cancellation, noise suppression and auto gain are off. Use headphones: a microphone near the speakers feeds back.',
            'Inputs are silent in WAV exports.',
        ],
    },

    MULTIMIDI: {
        summary: 'MIDI note processor: transposes, detunes, drifts, scales and distributes incoming notes, and sends them through its MIDI cables to sound modules (OSC, SAMPLER, Patch, …) or other MIDI modules. It makes no sound itself.',
        params: {
            transpose: 'Shifts every outgoing note by whole semitones (−48…+48).',
            finetune: 'Detunes every outgoing note by up to ±100 cents, shown with two decimals in 0.01-cent steps; each mouse-wheel notch changes it by 0.01 cent. Existing saved tuning values keep the same pitch.',
            drift: 'Depth of a slow random pitch wander per note, up to ±1200 cents (±12 semitones), shown with two decimals in 0.01-cent steps; each mouse-wheel notch changes it by 0.01 cent. Every note starts at its own random offset and keeps moving through the synth’s ADSR release until all receiving voices finish, so chords drift apart like analog voices. Existing saved drift values keep the same depth.',
            driftFreq: 'Speed of the pitch drift: how often (per second) it heads for a new random value. 0 holds each note\'s initial offset.',
            velDrift: 'Depth of a random velocity (loudness) wander per note: reduces the velocity by up to this percentage.',
            velDriftFreq: 'Speed of the velocity drift. 0 holds each note\'s initial offset.',
            randomPhase: 'Adds a random offset to every note\'s start point in the waveform cycle, on top of <b>Phase</b>: 0 % = no random offset, 100 % = anywhere in the cycle.',
            randomDelay: 'Delays every note by a random time between 0 and this value (0–5000 ms). The note\'s velocity changes and note-off get the same delay, so its length is kept.',
            velocity: 'Overall level: scales velocity after the response curve and per-key trim (100 % = unchanged, 0 % = silent).',
            overtone: 'Plays the n-th overtone of the harmonic series instead of the note: (n + 1) × its frequency. 0 = the fundamental, 1 = octave, 2 = octave + fifth, 3 = two octaves … up to 128.',
            velSense: '<i>On</i> (default): the played velocity follows the response curve, per-key trim and <b>Velocity</b>. <i>Off (fixed)</i>: incoming velocity and the response curve are ignored; per-key trim, <b>Velocity</b> and Velocity Drift still apply.',
            routeMode: 'Which MIDI cables each note goes out of: <i>Sent to All</i> (every cable), <i>Round Robin</i> (the next cable in turn, in the order they were made), <i>Random</i> (one random cable), <i>Random (no repeat)</i> (random, never the same cable twice in a row).',
            phase: 'The point of the waveform cycle every note starts at (0–100 % = 0–360°), sent with the note to OSCs and LFOs; a SAMPLER starts that far through its selected region in its initial playback direction, an ENVELOPE starts its curve at that position, and an IMAGE SAMPLER\'s Propellor scanner is turned by that angle for the note. <b>Random Phase</b> adds a random offset on top.',
        },
        notes: [
            'Notes arrive when it is selected and the MIDI keyboard is played, from a clip sent to it, or from another MULTIMIDI cabled into it. <kbd>Shift</kbd> + drag from it to an OSC, SAMPLER, Patch, ADSR or another MIDI module to send them on.',
            'Several MULTIMIDIs can feed one synth in parallel (each plays its own copy of the note); chained MULTIMIDIs add up their transposition, delays and phases.',
            '<b>Velocity per key</b> below the controllers starts unfolded; click its heading to fold or expand it. It reuses the PITCH2CTL key-map editor: drag individual key levels, Shift+drag a straight line, zoom with Ctrl/Cmd+wheel or the −/+ buttons, and scroll with Shift+wheel or by dragging the key strip. Every key defaults to 100 %; Reset restores all keys. The incoming pitch selects the trim before this module\'s transpose, overtone or drift; fractional pitches interpolate neighbouring keys.',
            '<b>Velocity response</b> also starts unfolded; click its heading to fold or expand it independently. It reuses the point-based curve editor: input velocity horizontally, output vertically (0–100 %). Double-click to add a point, drag to move it, scroll on a point to round it and right-click to delete it. Reset response restores the identity diagonal. The response is applied first, then per-key trim, Velocity and Velocity Drift. Both graphs are saved with the module and edits also affect held notes.',
        ],
    },

    STRUM: {
        summary: 'Chord strummer: notes that start at the same time (a chord) are spread out in time like a strummed guitar, then sent through its MIDI cables. Notes with different start times pass unchanged.',
        params: {
            strumType: 'Order of the strum: upwards (lowest note first), downwards (highest first) or random order.',
            duration: 'Time from the first to the last note of the chord (0–5000 ms). A single note is not delayed.',
            humanize: 'Random variation of the timing of the notes in between (0 % = evenly spaced); the first and last note and the order are kept.',
        },
        notes: [
            'Send chord notes from a sequencer clip to STRUM, then <kbd>Shift</kbd> + drag it to an OSC, Patch or another MIDI module.',
            'Note-off and velocity changes follow each note\'s delay, so note lengths are kept. Panic cancels pending strums.',
        ],
    },

    TRILL: {
        summary: 'Human-like trill: while keys are held it plays them one after another, again and again, and sends the notes through its MIDI cables. Two keys alternate like a classic trill; with more keys the notes follow the chosen order (random by default). It makes no sound itself.',
        params: {
            order: 'Order of the held notes: random (never the same note twice in a row), up (low to high, then wraps), down (high to low) or up-down (back and forth). With two keys every order alternates.',
            separation: 'Time from one note start to the next, as a division of a whole note at the BPM of this patch level\'s Output: 16 = 1/16 note, 8 = 1/8; 3, 6, 12, 24 are triplets. Higher = faster trill (at 120 BPM, 32 = 62.5 ms).',
            length: 'Length of every played note, also a whole-note division (higher = shorter). Longer than the separation makes the notes overlap; a note that comes back cuts its previous copy.',
            humanize: 'Random human variation. 0 % plays exactly on the separation grid with exact lengths and the key velocities; 100 % moves every note up to ±40 % of the separation earlier or later and varies its length by ±30 % and velocity by ±20 %. The variation never builds up into drift.',
        },
        notes: [
            'The trill starts at once on the first key you press and stops when all keys are released; the last notes ring for their Note Length. Keys pressed or released during the trill join or leave it.',
            'Play it live or send held notes / chords from a clip, then <kbd>Shift</kbd> + drag it to an OSC, SAMPLER, Patch or another MIDI module. Pitch bends of a held key follow on its trill notes.',
            'Timing runs on the audio clock with about 5 ms resolution. Panic stops the trill.',
        ],
    },

    TUNING: {
        summary: 'Microtonal tuning: retunes the notes passing through it and sends them on through its MIDI cables. Every MIDI key has its own output pitch, edited in the graph in its panel; a <a href="https://www.huygens-fokker.org/scala/" target="_blank" rel="noopener">Scala</a> scale (.scl) fills the graph. It has no controllers.',
        params: {},
        notes: [
            'Click the piano-key strip below the graph to select a key without changing its tuning: the <b>Pitch</b> and <b>Cents</b> fields immediately show its stored values. Dragging the strip still scrolls the zoomed keyboard.',
            '<b>Pitch editor</b>: one column per MIDI key (C-1 … G9) shows the pitch that key plays, in MIDI semitones (60 = C4; the dashed line is equal temperament). Click a key to select it and type its exact <b>Pitch</b> (e.g. <code>61.0391</code>) or its <b>Cents</b> away from its equal-tempered pitch below the graph; values keep Scala\'s precision. Drag to draw over the keys, <kbd>Shift</kbd> + drag for a straight line. <b>Cents</b> shows every key\'s cents away from equal temperament instead, so small deviations are easy to see and draw. Zoom with <kbd>Ctrl/Cmd</kbd> + wheel or − / +; the pitch range follows the keys shown. <b>Reset</b> returns to 12-tone equal temperament. The line above the graph names the scale last applied, with “(edited)” after manual changes. Every edit can be undone.',
            '<b>Load Tuning from PHILSYNTH Library</b> picks a built-in scale and applies it to the editor at once: equal temperaments (5 … 53 notes), Bohlen–Pierce and Wendy Carlos (non-octave), Werckmeister, Kirnberger, Vallotti, Young and Bach/Lehman well temperaments, meantone (1/3 … 1/6 comma) and Pythagorean, and just scales (5-limit, harmonic series, Partch 43, 22 shruti). <b>Load Tuning</b> opens a .scl file and applies it the same way.',
            'Paste or type a Scala file into the text box: the line below it names the scale or shows where the text has an error. Typing never changes the editor, so manual edits are safe; click <b>Apply to editor</b> to tune every key to the scale in the box (undo brings the edits back). The text box, the edited pitches and the scale name are saved with the project.',
            'Scala format: lines starting with <code>!</code> are comments; the first other line is a description, the next the number of notes, then one pitch per line: a value with a period is in cents (<code>701.955</code>), otherwise a ratio (<code>3/2</code>) or a whole number. The 1/1 is implied; the last pitch is the period where the scale repeats (usually <code>2/1</code>, the octave).',
            'A .scl file holds only intervals, no frequency. Applied, C4 (key 60) stays at its normal pitch (261.63 Hz with A4 = 440 Hz) and is degree 0 of the scale, so in a historical temperament on C the A is slightly off 440 Hz (type a new pitch for any key to change that). Keyboard mapping: C4 (key 60) plays degree 0, each key up or down is the next scale degree, so a scale with more or fewer than 12 notes spreads over more or fewer keys per period.',
            'Fractional pitches, including pianoroll micropitch and bends, interpolate between the mapped pitches of neighbouring keys. A quarter of a key spans a quarter of that tuned interval, which is not necessarily 25 cents. Fractional pitches arriving from other MIDI modules are mapped the same way.',
            'Notes arrive when it is selected and the MIDI keyboard is played, from a clip sent to it, or from another MIDI module cabled into it; the newest note is marked in the editor. <kbd>Shift</kbd> + drag from it to an OSC, SAMPLER, Patch or another MIDI module to play the tuned notes. Sounding notes glide to the new pitch as you edit.',
        ],
    },

    FILTER: {
        summary: 'Multi-mode filter that shapes the frequency content of the audio: state-variable filters (12–48 dB/oct), EQ bell and shelves, a Moog-style ladder, comb filters and a vowel formant filter, with a built-in LFO on the cutoff.',
        params: {
            type: 'Filter type: Low-pass, High-pass, Band-pass, Notch, Peak, All-pass, Bell (EQ), Low shelf, High shelf, Ladder LP 24 dB, Comb + / Comb − (resonant tones at the cutoff frequency and its harmonics), Formant (vowel sounds).',
            slope: 'Steepness of the filter, 12–48 dB per octave. Only for Low-pass … All-pass.',
            cutoff: 'Corner (or centre) frequency, 20 Hz–20 kHz. Hidden for Formant.',
            vowel: 'Vowel of the Formant filter, sweeping A → E → I → O → U. Only for Formant.',
            resonance: 'Emphasis at the cutoff frequency (Q): high values ring or whistle. For the comb filters it sets the feedback, i.e. how long the comb tones ring.',
            gain: 'Boost or cut of the Bell and shelf types, ±24 dB. Only for the EQ types.',
            drive: 'Soft saturation of the input before the filter: warms and thickens the sound (0 = clean).',
            lfoShape: 'Waveform of the built-in cutoff LFO: Sine, Triangle, Saw1 (rising), Square, Sample & hold, Random or Saw2 (falling).',
            lfoRate: 'Speed of the built-in LFO, 0.02–20 Hz.',
            lfoDepth: 'How far the LFO moves the cutoff, in octaves (0 = LFO off).',
            mix: 'Balance between the unfiltered (dry) and the filtered (wet) signal.',
            level: 'Output level after the filter (0–2×).',
        },
        notes: [
            'The frequency-response graph below the controllers uses a logarithmic frequency axis, with labels from 32 Hz to 16 kHz and a −60 to +24 dB range. It follows the selected type, slope, cutoff, resonance, EQ gain, vowel and output level. It always shows the fully wet response, regardless of the dry/wet mix.',
            'This is a static small-signal response, not a live spectrum analyzer. Drive shows its small-signal gain; saturation and the built-in LFO movement are not simulated.',
        ],
    },

    FORMANT: {
        summary: 'Five-formant vowel effect. A circular XY map morphs one set of mouth resonances between five freely positioned vowels, with independent frequency, bandwidth and strength for each formant.',
        params: {
            x: 'Horizontal position of the white playback cursor, -100 to +100 %. X/Y pairs outside the circle are projected radially onto its border; the sliders keep their independent values.',
            y: 'Vertical position of the white playback cursor, -100 to +100 %, positive upwards. Can be automated or driven independently of X.',
            focus: 'How locally each vowel influences the cursor. Low values blend broadly; high values isolate nearby vowels. Coincident vowels always receive equal weights.',
            character: 'Morphs the vowel recipes from a bass profile at 0 % to a soprano profile at 100 %, changing frequencies, bandwidths and relative levels. Not a pitch shift. Starting recipes: Csound Appendix D.',
            shift: 'Moves all formant frequencies and their bandwidths by up to one octave either way without transposing the incoming notes.',
            bandwidth: 'Multiplies each formant bandwidth. Below 1 gives narrow, ringing peaks; above 1 gives broader, softer vowels. Peak gain is normalized rather than increased with resonance.',
            drive: 'Adds soft saturation before the resonators to supply extra harmonics, 0 to 24 dB. 0 dB is clean. Drive can introduce aliasing.',
            glide: 'Time constant for smoothing the filter parameters, 0 to 1000 ms. 0 still applies 4 ms of anti-click smoothing; about 63 % of a parameter transition is reached in one time constant.',
            mix: 'Balance between the original input and the five-formant filtered signal.',
            level: 'Output gain after dry/wet mixing, -24 to +12 dB. The wet path has fixed makeup gain; no automatic loudness matching or output limiter is applied.',
        },
        notes: [
            '<b>Try it:</b> OSC (Saw) &rarr; FORMANT &rarr; OUT. Remove any direct OSC &rarr; OUT cable so it does not dilute the vowel effect. Start with low notes and moderate output volume; a sine or a dull source has too few harmonics for strong vowels.',
            '<b>Vowel circle:</b> A/E/I/O/U start equally spaced on the border. Play XY moves the white cursor. Edit vowels lets you drag markers anywhere inside the circle; select a letter button first to separate overlapping markers, or drag empty space to place the selected vowel. Reset vowels restores only the markers. Marker positions are saved with the project and edits support undo.',
            'Overlapping markers blend equally, including exactly at their shared position. Frequencies and bandwidths morph logarithmically, levels in decibels: this is one intermediate vowel, not a crossfade between two complete filter banks. Influence is softened slightly near markers to avoid discontinuities.',
            'The letter buttons show target blend weights and the readout shows target formant frequencies before sample-rate limiting, not a measured spectrum. Character and pronunciation are approximate; this is a vowel effect, not a speech synthesizer.',
        ],
    },

    EQ: {
        summary: '16-band equalizer: a smooth 30 Hz low shelf, 14 bell bands from 32 Hz to 12.5 kHz, and a smooth 16 kHz high shelf.',
        params: Object.fromEntries([
            ...['30 Hz', '32 Hz', '50 Hz', '80 Hz', '125 Hz', '200 Hz', '315 Hz', '500 Hz', '800 Hz', '1.25 kHz', '2 kHz', '3.15 kHz', '5 kHz', '8 kHz', '12.5 kHz', '16 kHz']
                .map((f, i) => [`b${i}`, i === 0 ? `Low shelf: boosts or cuts the bass below a ${f} transition, ±12 dB, with a smooth fixed slope.` : i === 15 ? `High shelf: boosts or cuts the treble above a ${f} transition, ±12 dB, with a smooth fixed slope.` : `Boost or cut around ${f}, ±12 dB.`]),
            ['q', 'Bandwidth of the 14 bell bands: low Q = wide, gentle bands; high Q = narrow, precise bands. The shelves keep smooth fixed slopes without resonant overshoot.'],
            ['level', 'Output level after the equalizer, −24…+12 dB.'],
        ]),
        notes: ['The graph above the controllers shows the frequency response with evenly spaced gain handles: drag a band up or down (or sweep across several), double-click a band to reset it to 0 dB. Shelf transition frequencies are at half the selected gain in dB; the full boost or cut is reached towards the low or high end.', 'Older patches with non-zero end-band gains may sound different because the end bands use shelves.'],
    },

    WAVESHAPER: {
        summary: 'Waveshaping distortion: every incoming sample is remapped along a curve you draw. The diagonal changes nothing; bends add harmonics, from soft saturation to hard clipping and wave folding.',
        params: {
            drive: 'Input gain before the curve (−12…+36 dB): pushes more of the wave into the outer part of the curve, for more distortion.',
            range: 'Symmetric: both axes cover 0…1; negative input is shaped by magnitude, then the output sign is reversed (e.g. +0.5 → +0.8 means −0.5 → −0.8). This odd-symmetric mapping adds odd harmonics to a sine. Full −/+: both axes span −1…+1, with zero at the center; the two halves can be shaped independently, allowing even harmonics and DC. Switching modes reinterprets the same points; it does not convert the curve.',
            oversample: 'Processes at 2× or 4× the sample rate to reduce aliasing (harsh, inharmonic tones) at the cost of CPU.',
            mix: 'Balance between the clean (dry) and the shaped (wet) signal.',
            level: 'Output level after shaping (0–2×).',
        },
        notes: [
            '<b>Curve editor</b> (below the controllers): the shared WAVESHAPER / ENVELOPE editor uses a responsive 16:9 widescreen layout. Horizontal = input voltage after Drive; vertical = shaped output. These are normalized audio values (1 = max, not physical volts). Hover inside the graph to trace input → curve → output with dashed guides and a numeric readout. Rounded control points may lie away from the actual curve; the hover marker follows the rounded curve.',
            'The dashed diagonal is the identity mapping at the curve stage. Input beyond ±1 is clamped to the endpoints. The wet signal then passes through an 8 Hz DC-removal filter, is mixed with the dry input, and multiplied by Output level, so the graph is not the final output voltage. The curve is saved with the project.',
        ],
    },

    DISTORTION: {
        summary: 'Distortion with twelve transfer types, input gain, bit crushing and sample-rate reduction. Both stereo channels are shaped independently, with a shared sample-and-hold clock.',
        params: {
            type: 'Original passes the amplified signal unchanged. Clipping limits it to ±1. Foldback repeatedly reflects at ±1; Foldback2 folds twice as fast beyond ±1; Foldback3 folds magnitude between 0 and 1 without reversing polarity. Overflow wraps magnitude to 0 beyond 1; Overflow2 wraps between −1 and +1. Saturation + foldback uses 1.5x − 0.5x³ (limited to ±1); the sin variant uses sin(x). Saturation3 uses sign(x) × (1 − (1 − min(|x|, 1))²); Saturation4 uses x / sqrt(1 + x²); Saturation5 uses x / (1 + |x|).',
            power: 'Input gain before shaping, 0–100×: 1× leaves the level unchanged, higher values push the signal further into distortion, 0× mutes it. Changes are smoothed over about 10 ms.',
            bits: 'Signed PCM bit crushing after shaping, 1–16 bits. 16 bypasses quantization and keeps the engine’s floating-point precision. Lower settings quantize and clip to the signed PCM range; 1 bit has levels −1 and 0 and can introduce DC.',
            frequency: 'Sample-and-hold updates per second, 1–48000 Hz. Lower values hold each processed sample longer for a lo-fi effect. 0 (Off) disables sample-rate reduction. Values at or above the actual audio engine sample rate process every sample; this does not change the engine sample rate.',
        },
        notes: [
            'Cable an audio source → <b>DISTORTION</b> → Output. Defaults: Clipping, Power 1×, Bit Depth 16, Frequency 48000 Hz.',
            '<b>Type chart</b> (below the controllers): every row is one Type, fed by a sine that grows from 0.25× to 4× from left to right (one cycle per band). The selected Type is highlighted, the dashed line marks the current Power (clamped to the chart range) and the current Bit Depth is applied. Click a row to select that Type.',
            'The types follow the supplied distortion chart; the fold and wrap variants are defined above, not a claim of bit-identical emulation of another synthesizer.',
            'Shaping, bit crushing and sample-rate reduction deliberately allow aliasing. Use a FILTER afterwards to tame harshness and a DC BLOCKER if the output has DC offset. Original can exceed ±1 when amplified.',
        ],
    },

    AMP: {
        summary: 'Amplifier: optionally rectifies incoming audio, then sets its level, stereo position and polarity. Mono input is spread to both channels.',
        params: {
            amp: 'Gain, 0–4× (1× = unchanged).',
            pan: 'Stereo balance: centre leaves both channels untouched; panning left fades the right channel out (and vice versa) without boosting the other side.',
            inverse: 'Flips the polarity of the signal (multiplies it by −1). Useful to cancel or combine signals.',
            fine: 'Extra volume factor, 0–100 % in 2 × 16384 steps (multiplied with Amplification). Automate or modulate it for smooth fades: near silence its steps stay inaudible where Amplification\'s 0.01 steps are heard.',
            multiply: 'Extra gain factor, 1–128× (default 1×), multiplied with Amplification and Fine Volume. With Amplification at 4× the combined gain can reach 512×.',
            dcOffset: 'Adds a constant −1 to +1 to each output channel after gain and panning, even without input. Default 0. Large offsets and gains can clip or damage speakers: raise levels carefully.',
            absoluteVoltage: 'On converts each incoming sample to its absolute value: negative voltages become positive (full-wave rectification). Applied independently to both channels before gain, Inverse, panning and DC Offset. Off (default) preserves the incoming waveform. Rectification changes the tone and introduces a DC component; use a DC BLOCKER afterwards if unwanted.',
        },
        notes: [],
    },

    FEEDBACK: {
        summary: 'Feedback loop gain: makes sound loops possible. A cable may close a loop of sound cables only when the loop passes through at least two FEEDBACK modules; the loop then feeds its output back into itself, multiplied by every FEEDBACK of the loop.',
        params: {
            feedback: 'Gain of the signal going round, 0–1×. Starts at 0 (no feedback): raise it slowly, a loop can quickly get loud. The loop gain is the product of all FEEDBACK modules (and the other modules) in it.',
        },
        notes: [
            'A loop is rendered sample by sample, so it adds only one sample of delay: short loops (combs, strings) are possible.',
            'For safety the output is limited to ±2 (and a broken value to 0); MIDI loops stay impossible.',
            'Plucked string (Karplus-Strong): MULTIMIDI → OSC (noise, very short envelope) and → DELAY (unit Note); OSC → DELAY → FILTER (low-pass) → FEEDBACK → FEEDBACK → back into DELAY, and DELAY → OUT. Raise both Feedback controllers towards 1: the higher the loop gain and the cutoff, the longer and brighter the string rings. The filter delays the loop too, which would make the string flat as the cutoff goes down; DELAY Loop Tuning (on by default) takes that delay off, so the string stays in tune at any cutoff.',
        ],
    },

    COMPRESSOR: {
        summary: 'Stereo-linked dynamics compressor with side chain: reduces the level of loud passages so the sound is more even and punchy, optionally keyed by another input (ducking).',
        params: {
            threshold: 'Level above which compression starts, −60…0 dB.',
            slope: 'Amount of reduction above the threshold, as 1 − 1/ratio: 0.5 = 2:1, 0.75 = 4:1, 1 = limiter.',
            attack: 'How fast the gain reduction reacts once the level exceeds the threshold (0.05–200 ms).',
            release: 'How fast the gain recovers when the level drops (5–3000 ms).',
            mode: 'Level detection: Peak follows the peaks with a 5 ms look-ahead (the audio is delayed 5 ms so transients are caught), RMS follows the loudness (10 ms average), Peak Zero Latency follows the peaks without delay.',
            sidechain: 'Off compresses the audio by its own level. Pick an input to use it as the key (e.g. a kick drum ducking a bass): it is only listened to, not played. Inputs are numbered in cable connection order.',
            knee: 'Softens the bend around the threshold over this many dB, for a gentler onset.',
            makeup: 'Gain after compression, to restore the level (−12…+36 dB).',
            mix: 'Blend of the dry signal with the compressed one (parallel compression): 100 % = fully compressed.',
            scHpf: 'High-pass filter on the key signal, so bass does not pump the compressor (20–1000 Hz).',
        },
        notes: ['The graph below shows the static curve (input level → output level) and a live gain-reduction meter.'],
    },

    'DC BLOCKER': {
        summary: 'Removes DC offset and sub-audio drift (below about 20 Hz) from the signal, recentring the waveform on zero: a constant offset glides back to zero in about 40 ms, without a click. Use it after asymmetric distortion or modulation (e.g. a half sine). It has no controllers.',
        params: {},
        notes: [],
    },

    DELAY: {
        summary: 'Pure delay for audio and MIDI: delays the left and right audio channels and every passing note, with no dry signal and no feedback of its own. Use it to shift timing, for Haas stereo widening, to delay notes into other modules, or as the tuned delay of a FEEDBACK loop (a plucked string).',
        params: {
            left: 'Delay of the left audio channel and of every MIDI message (0–10,000 ms, or a note length).',
            right: 'Delay of the right audio channel (0–10,000 ms, or a note length). Not used for MIDI.',
            unit: `${SYNC_UNIT} Note follows the pitch of the incoming MIDI notes instead: the audio delay is one period of the newest note minus what the rest of its FEEDBACK loop delays the tone (one sample per loop pass, plus the FILTERs in the loop with Loop Tuning on), so a loop through it rings at the note's pitch; notes pass undelayed and Left/Right are hidden. The part of a sample is read with an all-pass, which leaves the tone untouched on every note: the damping of a string comes only from the loop's own modules (put a low-pass FILTER in it).`,
            tune: 'Note unit only. On: inside a sound loop the delay also takes off the delay of every FILTER on the loop at the note\'s pitch (worked out from its type, slope, cutoff, resonance, gain, vowel and mix, kept up to date as they change or are modulated), reducing detuning when the cutoff is lowered. Only the fundamental is corrected; Drive, ladder saturation and the filter LFO are left out, other modules\' delays are not counted, and with parallel paths the shortest loop counts. High notes with a low cutoff can need less than no delay: those stay flat. Off: only the loop\'s own sample is taken off.',
        },
        notes: [
            'Its cables carry audio, MIDI, or both, depending on the destination. Notes keep their pitch, velocity and start phase.',
            'Changing the delay affects new messages, not those already queued; audio delay changes glide to avoid clicks (in Note mode a new note jumps to its period, pitch bends glide).',
        ],
    },

    ECHO: {
        summary: 'Feedback echo: repeats the audio at a set delay, each repeat quieter, in stereo or ping-pong, with an optional filter in the feedback path.',
        params: {
            dry: 'Level of the original signal.',
            wet: 'Level of the echoes.',
            feedback: 'Amount of each echo fed back for the next repeat: more feedback = more, longer-lasting repeats (max 99 %).',
            delay: 'Time between repeats (0–10,000 ms, or a note length).',
            unit: SYNC_UNIT,
            mode: 'STEREO repeats left and right together, keeping their separation. PINGPONG sums the input and bounces the repeats left, right, left …',
            filter: 'Low-pass or high-pass filter (12–48 dB/oct) on the first echo and every repeat, so repeats get darker (LP) or thinner (HP). The dry signal is not filtered.',
            cutoff: 'Cutoff frequency of the echo filter, 20 Hz–20 kHz.',
        },
        notes: [],
    },

    VIBRATO: {
        summary: 'Audio pitch vibrato: a short, constantly changing delay makes the pitch of any audio go up and down. Audio in, audio out; no MIDI.',
        params: {
            wave: 'Shape the pitch follows. <i>Sine</i> sweeps smoothly and slows down at the top and bottom. <i>Triangle</i> moves the pitch at a constant speed and turns sharply at the top and bottom.',
            unit: '<i>Hz</i>: Frequency is in cycles per second. <i>1/4, 1/8, 1/16</i>: Frequency picks a length in note values, synced to the BPM of this patch\'s Output, like the LFO.',
            freq: 'Vibrato rate, 0.01–48000 Hz (or a synced note length with Frequency Unit; the slider then snaps to the note lengths).',
            phase: 'Where in its cycle the vibrato starts (0–100 % = 0–360°; 0 % = centre pitch, rising; 25 % = top). Applied when the project loads, on play from beginning and after a panic (<kbd>\'</kbd> twice: stop, then panic). Play from beginning also clears the previous delay history for repeatable playback; ordinary stop/resume keeps the phase. Turning it while running does not jump.',
            amp: 'Pitch depth, 0–1200 cents up (100 cents = one semitone; 1200 = one octave). The downward swing is larger in cents and reaches zero playback speed at the maximum depth. Very slow rates limit the depth to fit the delay line.',
            tilt: 'Sine only: −100 to +100 % smoothly leans the pitch waveform in opposite directions without changing its peak depth. 0 % is the original sine. Live changes glide over about 50 ms; play from beginning starts at the saved Tilt. Strong tilt at high frequencies can still alias.',
        },
        notes: [
            'A vibrato delays the sound slightly: on average half of its delay swing. At the default 5 Hz and ±25 cents that is about 0.5 ms; ±100 cents at 1 Hz is about 10 ms. Very slow, deep settings would need a swing over 2 s; there the depth is limited.',
            'Changes of Amp, Frequency, BPM and Waveform glide over about 50 ms, so they do not click.',
        ],
    },

    MODULATOR: {
        summary: 'Combines audio signals: one input is the carrier, all other inputs together are the modulator. Ring / amplitude modulation, phase modulation, arithmetic and bitwise combinations.',
        params: {
            type: 'How carrier and modulator are combined: Amp modulation (multiply; no modulator = silence), Phase modulation (modulator −1…+1 delays the carrier 0…40 ms), Phase modulation absolute (uses the modulator\'s magnitude, 0…40 ms), Add, Subtract, Min, Max, Bitwise AND / XOR (on 16-bit samples), Min abs / Max abs (chosen by magnitude, keeping the sign).',
            carrier: 'Which audio input is the carrier. Inputs are numbered in cable connection order; changing cables can renumber them.',
            interpolation: 'Read quality of the phase-modulation delay: Off = nearest sample, Linear, Spline = smooth cubic.',
            oversample: 'Processes at 2x or 4x the sample rate and filters back down, so frequencies above the Nyquist limit (half the sample rate) are removed instead of folding back as inharmonic tones that wobble against the pitch on high notes. 2x removes this completely for Amp modulation; Phase modulation and Min / Max / Bitwise produce higher overtones and benefit from 4x. Costs 2-4x CPU and delays the output by a few samples.',
        },
        notes: ['Left and right are processed separately.', 'Oversampling cannot remove aliasing that is already in the inputs (for example an LFO used as an audio signal).'],
    },

    REVERB: {
        summary: 'Algorithmic stereo reverb: simulates a room or hall with pre-delay, early reflections, diffusion and a 16-line feedback delay network.',
        params: {
            mix: 'Balance between the dry signal and the reverb.',
            size: 'Room size: scales all reflection and delay lengths, from a small room to a large hall.',
            decay: 'Reverb time (RT60): how long the tail takes to fade by 60 dB, 0.1–30 s.',
            damp: 'How much faster the high frequencies die away than the lows: higher = darker, softer room.',
            seed: 'Picks the room\'s delay lengths, reflection pattern and modulation: every seed is a different room.',
            predelay: 'Gap between the dry sound and the start of the reverb (0–500 ms).',
            early: 'Level of the early reflections (the first echoes off the walls).',
            diffusion: 'How quickly the reflections smear into a dense tail: low = grainy echoes, high = smooth wash.',
            mod: 'Slow movement of the delay lines, which avoids metallic ringing and adds a chorus-like shimmer.',
            lowCut: 'Removes lows below this frequency from the reverb input (20–1000 Hz), so the tail does not get muddy.',
            highCut: 'Removes highs above this frequency from the reverb input (1–20 kHz).',
            width: 'Stereo width of the reverb: 0 % = mono, 100 % = full stereo.',
            freeze: 'On: the current tail sustains forever and new input is ignored, for pads and drones.',
            level: 'Output level (0–2×).',
        },
        notes: ['With Patch Instances, every instance gets its own room for the same Seed.'],
    },

    LFO: {
        summary: 'Low-frequency oscillator: MODE selects a repeating controller wave, audio amplitude modulation, or stereo panning.',
        params: {
            mode: 'Controller 10. Controller Modulation (default) drives Out Controller of connected modules and ignores incoming audio. Amp (audio modulation) multiplies incoming sound by the wave. Panning (audio modulation) balances incoming stereo sound: Out Min / Out Max set the pan range (0 % left, 50 % center, 100 % right). The center preserves both channels; toward either side the opposite channel is reduced linearly.',
            enabled: 'On (default) runs the LFO. Off pauses it at its current phase and stops changing controllers: you can choose Out Controller or adjust its range without altering connected controllers. In both audio modes, Off passes the original input sound through unchanged, ignoring amplitude and pan settings. On resumes from the remembered phase. Incoming MIDI notes still set Phase plus the note phase while paused; changing the Phase controller alone does not reset an already-running LFO.',
            freq: 'Speed of the wave: 0.001–48000 Hz, or (with a synced Frequency Unit) a cycle length in note values, which the slider snaps to. Ignored with Frequency Unit MIDI Pitch.',
            unit: 'Hz runs freely; 1/4, 1/8 or 1/16 syncs the cycle to note lengths at the BPM of this patch level\'s Output. <i>MIDI Pitch</i> runs the wave at the frequency of the incoming note (A4 = 440 Hz), following pitch bends; Frequency is ignored. Notes come from a clip sent to the LFO or a MULTIMIDI (or other MIDI module) cabled into it. With no note held it keeps the last pitch; before the first note it stands still.',
            wave: 'Shape of the wave: Sine, Triangle, Saw1 (rising), Saw2 (falling), Square, Random (smooth step) (smoothstep ramps between random values), Random (steps) (holds a random value, choosing a new one each Frequency cycle), or Random (linear) (straight ramps between random values).',
            duty: 'Controller 11, shown only for the Square waveform: the part of each cycle the square stays high (0–100 %). 50 % (default) is the classic square; lower values give short high pulses, higher values long ones. 0 % stays low and 100 % stays high. Other waveforms ignore it.',
            ...MOD_PARAMS,
            amp: 'Depth of the wave around its centre: 100 % = full swing between Out Min and Out Max, 0 % = steady in the middle.',
            phase: 'Where in its cycle the wave starts (0–100 % = 0–360°). The LFO jumps there when the project loads, after a panic (<kbd>\'</kbd> twice: stop, then panic), on play from start (<kbd>,</kbd>; not for the Random waveforms, also inside Patches) and on every incoming note; a note\'s own phase (from a MULTIMIDI\'s Phase / Random Phase) is added to it. Turning it while running does not make the wave jump.',
        },
        notes: [
            MOD_CABLE,
            'For tremolo, select <b>Amp (audio modulation)</b> in MODE, then cable sound into the LFO and its output to an effect or the Output. Amplitude sets the depth, Out Min / Out Max the volume range (0–100 %). For autopan select <b>Panning (audio modulation)</b>; Amplitude sets the depth around the center of the chosen pan range. Out Smooth smooths gain or pan in audio modes; Out Controller applies only in Controller Modulation mode.',
            'Audio modes send audio even when no source is connected yet (silence until sound arrives), never controller modulation. Switching MODE keeps existing cables; destinations without an audio input and cables that would close an audio loop become inactive. A saved LFO without MODE defaults to Controller Modulation.',
            'Audio modulation is computed for every sample, so with Frequency Unit <i>MIDI Pitch</i> and notes cabled in, the sound pulses at the note frequency. Square and Saw edges take about 1 ms, so slow ones do not click.',
            'Control cables: modulation is applied once per 128-sample block (~375 times a second), so with MIDI Pitch only low notes (below about 90 Hz, F♯2) give a clean wave; higher notes alias into a slower, stepped movement.',
        ],
    },

    ADSR: {
        summary: 'Envelope generator triggered by notes: Attack, Decay, Sustain and Release shape a control curve that modulates one controller of every module it is cabled to (e.g. a filter sweep per note). It makes no sound.',
        params: {
            attack: 'Time to rise from Out Min to the peak after a note starts.',
            decay: 'Time to fall from the peak to the Sustain level.',
            sustain: 'Level held while notes are down, in % of the peak. At 0 Decay and Release move together.',
            release: 'Time to fall back to Out Min after the last note ends.',
            ...MOD_PARAMS,
            trigger: 'Every note: each new note restarts the attack (from the current level, without jumps). Legato: only a note played when no other note is held restarts it.',
            velocity: 'How much the note velocity scales the peak: 0 % = always full, 100 % = fully velocity dependent.',
            ...ENV_CURVES,
        },
        notes: [
            MOD_CABLE,
            NOTES_IN,
            'Example: MULTIMIDI → OSC and MULTIMIDI → ADSR → OSC, so every note also sweeps a controller of the synth.',
            `<b>ADSR editor</b> (below the controllers): ${ADSR_EDITOR} A retriggered attack continues from the current level along the Attack Curve.`,
        ],
    },

    ENVELOPE: {
        summary: 'Drawn envelope triggered by notes: plays a freely drawn curve over a set time and uses it to modulate one controller of every module it is cabled to. It makes no sound.',
        params: {
            length: 'Duration of the whole curve, 0–10,000 ms (0 jumps straight to the end).',
            ...MOD_PARAMS,
            mode: '<i>Note ON Trigger</i>: every note plays the curve once from the start, applies its end value, then stops modulation; note-off is ignored so a triggered curve always finishes. <i>Notes ON/OFF Loop</i>: the first note starts it, it repeats while any note is held, and releasing the last note stops modulation; the next note starts over. <i>Notes ON/OFF Loop Forward/Backwards</i>: the same, but the curve plays forwards and backwards in turn (ping-pong).',
        },
        notes: [
            '<b>Curve editor</b> (below the controllers): the shared ENVELOPE / WAVESHAPER editor uses a responsive 16:9 widescreen layout. Left to right is time over Envelope Length, bottom = Out Min, top = Out Max. While the envelope plays, a white dot follows the curve.',
            '<b>Start phase</b>: a note starts the curve at its phase (from a MULTIMIDI\'s Phase / Random Phase): 0 % = the start of the curve, 50 % = halfway. Notes without a phase start at the beginning. In the loop modes only the note that starts the loop sets it.',
            '<b>While idle</b> (before the first note, after playback finishes or stops, and after a panic): connected controllers are left untouched. Choosing Out Controller, editing the curve or adjusting the output range does not apply modulation until the next trigger. Controllers keep their last applied values and can be edited freely.',
            MOD_CABLE, NOTES_IN,
        ],
    },

    CTL2NOTE: {
        summary: 'Generates one MIDI note from controllers, without incoming notes. Use a control cable or automation to switch its Note State and set the pitch and velocity; MIDI cables carry the generated note to synths or MIDI processors.',
        params: {
            pitch: 'Base MIDI pitch, 0-127, in steps of 0.01 semitone (1 cent). Finetune is added separately. Changes bend the existing note live without retriggering it.',
            noteState: 'Off releases the generated note; switching to On starts one note with the current pitch, finetune, velocity and phase. Repeated On values do not retrigger. The default is Off.',
            finetune: 'Fine pitch offset from -100 to +100 cents, added to MIDI Pitch. Changes update the sounding note live.',
            velocity: 'Outgoing velocity, 0-100%. Changes update the sounding note live; zero is silent but does not release the note.',
            phase: 'Waveform start phase, 0-100%. Captured only when Note State switches to On; changes while On affect the next note, not the current one.',
        },
        notes: [
            'Use <kbd>Shift</kbd> + drag from CTL2NOTE to OSC, SAMPLER, a MIDI processor or a Patch. It generates notes; it does not accept notes or audio.',
            'Controller modulation received together is applied at the audio clock, so a new note uses the latest pitch, velocity and phase from that report.',
            'Saved On notes start after their MIDI cables are restored. Removing a cable releases only this module\'s note on that target. Panic releases the note and requires a fresh Off-to-On transition.',
        ],
    },

    PHASE2CTL: {
        summary: 'Turns the start phase of the newest incoming note into a controller value. It makes no sound.',
        params: {
            ...MOD_PARAMS,
            noteOffAction: 'When the newest note ends: Do Nothing holds its phase value, Control Down moves to Out Min, Control Up moves to Out Max. Older notes do not take over.',
        },
        notes: [
            MOD_CABLE,
            'Phase 0 maps to Out Min, phase 0.5 halfway between Out Min and Out Max. Phase wraps every full turn (1 is equivalent to 0); a missing phase is 0. MULTIMIDI Phase / Random Phase supplies the incoming phase.',
            'The newest note wins. Pitch and velocity curves do not change its captured start phase. Selecting this module does not take the live MIDI keyboard away from the current synth.',
        ],
    },

    VELOCITY2CTL: {
        summary: 'Turns the velocity of incoming notes into a controller value: the harder a note is played, the further it moves the controlled controller. It makes no sound.',
        params: {
            ...MOD_PARAMS,
            outController: OUT_CONTROLLER,
            outMin: `${OUT_MIN} Velocity 0 gives this value.`,
            outMax: `${OUT_MAX} Velocity 127 gives this value.`,
            noteOffAction: 'What happens when the newest note ends: Do Nothing holds the value until the next note, Control Down moves it to Out Min, Control Up to Out Max.',
        },
        notes: [
            MOD_CABLE,
            'The newest note wins, including its velocity curve while it sounds. Notes come from clips sent to it or a MULTIMIDI cabled into it; the MIDI keyboard keeps playing the current synth.',
        ],
    },

    PITCH2CTL: {
        summary: 'Turns the pitch of incoming notes into a controller value through a key map you draw: every MIDI key gets its own value, so a filter can open up the keyboard, or an instrument can get a custom value per key (key tracking for any controller). It makes no sound.',
        params: {
            ...MOD_PARAMS,
            outController: OUT_CONTROLLER,
            outMin: `${OUT_MIN} The bottom of the key map.`,
            outMax: `${OUT_MAX} The top of the key map.`,
            noteOffAction: 'What happens when the newest note ends: Do Nothing holds the value until the next note, Control Down moves it to Out Min, Control Up to Out Max.',
        },
        notes: [
            '<b>Key map</b> (below the controllers): one column per MIDI key, all 128 (C-1 … G9; middle C = C4 = 60), above a key strip. The height of a column is that key\'s value: bottom Out Min, top Out Max. Default: a straight line over the 88-key piano, A0 (21) = Out Min … C8 (108) = Out Max, flat outside it.',
            '<b>Drag</b> to draw the keys freehand (a fast stroke fills every key it passes). <b>Shift+drag</b> draws a straight dashed line; on release the keys under it snap onto it. <b>Reset</b> brings back the default line, <b>Invert</b> flips the map upside down. Every stroke is one undoable edit; the map is saved with the project.',
            '<b>Zoom</b> to set single keys precisely: <b>−</b> / <b>+</b> or <kbd>Ctrl</kbd>/<kbd>⌘</kbd> + wheel over the map (down to one octave across). Scroll with <kbd>Shift</kbd> + wheel (or a sideways wheel) or by dragging the key strip; the bar under the octave names shows which part of the keys you see. Widening the controller panel gives every key more room too.',
            'Between two keys (micro-pitch, pitch glides) the value moves in a straight line from one key\'s value to the next, along the line drawn through the columns. The newest sounding note is marked at its exact pitch; the line below the map names the hovered key and its value.',
            MOD_CABLE,
            'The newest note wins, including its pitch curve while it sounds. Notes come from clips sent to it or a MULTIMIDI cabled into it; the MIDI keyboard keeps playing the current synth. Editing the map moves a held value along.',
        ],
    },

    SOUND2CTL: {
        summary: 'Turns an audio signal into a controller value: the voltage of the incoming audio drives a controller, either at audio speed (e.g. an oscillator modulating a filter) or sampled slowly and optionally smoothed (e.g. a random or stepped modulation taken from a sound). It makes no sound.',
        params: {
            ...MOD_PARAMS,
            outController: OUT_CONTROLLER,
            outMin: `${OUT_MIN} Audio voltage −1 gives this value.`,
            outMax: `${OUT_MAX} Audio voltage +1 gives this value; silence (0) is halfway.`,
            rate: 'How many times a second a new value is taken from the audio (0.01 Hz … audio rate). At the maximum (default) it follows the audio as fast as controllers can change: once per 128-sample block, about 375 times a second at 48 kHz, so any rate above that behaves the same. Lower rates sample and hold: at 1 Hz the controller gets a new value once a second.',
        },
        notes: [
            'Cable an audio source into it, then <kbd>Shift</kbd> + drag it to the module to control.',
            'A control cable from another modulator changes a SOUND2CTL controller (for example Audio Rate); it does not supply audio. Control cables may form modulation cycles.',
            'Stereo is averaged and clamped to −1…+1. It is a direct voltage conversion, not an envelope follower: each value is the audio sample at that moment, not its loudness. The value controls the next 128-sample block.',
        ],
    },

    MULTICTL: {
        summary: 'One knob for many controllers: a single Value drives any number of controllers on the modules it is cabled to, e.g. the Decay of three OSCs at once. Automate or modulate it to move them all together.',
        params: {
            value: 'The shared value, 0–100 %, mapped onto Out Min…Out Max of every routed controller.',
            outMin: 'Value of every routed controller when Value is 0 %, in % of its range.',
            outMax: 'Value of every routed controller when Value is 100 %, in % of its range.',
        },
        notes: [
            '<kbd>Shift</kbd> + drag over the modules to control, then pick their controllers under <b>Routes</b> (below the controllers).',
            'A controller picked on one module is also routed on connected modules of the same type that have no route yet, and newly connected modules of that type copy it.',
            'Each route has its own tiny <b>Min</b> / <b>Max</b> controllers next to its controller: Out Min…Out Max is mapped once more onto that part of the routed controller\'s range (Min above Max turns it around). They are numbered after Out Max, in route order, so automation clips and LFOs can drive them too.',
        ],
    },

    PATCH: {
        summary: 'A folder holding a complete sub-patch with its own Output: it groups modules into one reusable module. Audio and notes go in, its inner Output comes out. It can also run several copies (Instances) and pass notes and modulation out, to act as a custom MIDI or modulation module. Double-click to enter; the path appears on the bottom divider. Click on the <b>Main</b> button in the bottom divider on the left side to return to the main project.',
        params: {
            inputModule: 'The number of the module inside that receives the audio/midi/modulation cabled into the Patch. Defaults to 1, so the first module you insert inside gets the input right away; 0 passes the input straight to the inner Output.',
            instances: 'Number of copies of the contents (1–16). With more than one, and an OPERATOR or MIDI-only Input Module (OSC, MULTIMIDI), incoming notes go round-robin over the copies, free copies first. Live notes (MIDI keyboard, computer keys) join the same round robin, also when you play a module inside the Patch, so clip notes only take the copy of a held key when every copy holds one. Every copy has its own random generators. Only one Patch along each nesting path may use multiple instances. Single-instance Patch modules can nest freely; Instances is locked at 1 when a parent or a nested Patch already uses multiple instances. Separate sibling Patches may each use multiple instances. In the desktop app, multiple instances can spread processing across CPU cores.',
        },
        mapped: 'Mapped controller: sets this controller inside the Patch (every instance follows). It can be modulated and automated from outside like any other controller.',
        notes: [
            'Click <b>Edit Patch...</b> beside <b>Controllers…</b> to open the Patch (or <kbd>Double-click</kbd> the Patch module in the patcher view, or select it and press <kbd>Enter</kbd>); the mouse <b>back</b> button, <kbd>Escape</kbd> or clicking the main button in the bottom divider returns to the main project.',
            'While inside an uncabled Patch, its Output is heard directly through the main Output. Once the Patch is cabled, it follows its normal connections.',
            '<b>Controllers…</b> maps controllers of modules inside to extra controllers numbered from 11. Lower numbers are reserved for native Patch controllers.',
            'Inside, cable a MULTIMIDI, STRUM or TRILL into the Output to send notes out, or an LFO, ADSR, ENVELOPE, VELOCITY2CTL, PITCH2CTL or SOUND2CTL to send modulation out; the inner modulator\'s Out Controller then picks a controller of the modules this Patch is cabled to.',
        ],
    },
};

export const docsFor = (type) => DOCS[type] ?? null;

// Description of controller `p` of a module of type `type` (null if none).
export function paramDoc(type, p) {
    const d = DOCS[type];
    if (!d) return null;
    return d.params[p.id] ?? (d.mapped && p.id.startsWith('map') ? d.mapped : null);
}

const el = (tag, cls, html) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html != null) e.innerHTML = html; // static strings only
    return e;
};

// The panel sections are independently collapsible: About, Controllers, and Usage.
export function moduleDocs(def, params) {
    const d = DOCS[def.type];
    if (!d) return null;
    const root = el('section', 'module-docs');
    const about = el('details', 'md-about');
    about.append(el('summary', null, 'About'), el('p', 'md-summary', d.summary));
    root.append(about);
    if (params.length) {
        const controllers = el('details', 'md-controllers');
        const list = el('dl', 'md-params');
        params.forEach((p, i) => {
            if (p.panel === false) return; // documented with its module's notes (MULTICTL route ranges)
            const dt = el('dt');
            const num = el('span', 'ctl-num');
            num.textContent = controllerNumber(p, i);
            const name = el('span', 'md-name');
            name.textContent = p.label;
            dt.append(num, name);
            list.append(dt, el('dd', null, paramDoc(def.type, p) ?? ''));
        });
        controllers.append(el('summary', null, 'Controllers'), list);
        root.append(controllers);
    }
    if (d.notes.length) {
        const usage = el('details', 'md-usage');
        const ul = el('ul', 'md-notes');
        for (const n of d.notes) ul.append(el('li', null, n));
        usage.append(el('summary', null, 'Usage'), ul);
        root.append(usage);
    }
    return root;
}
