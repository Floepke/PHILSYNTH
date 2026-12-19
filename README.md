# PHILSYNTH

Modular synthesizer for the browser and Electron.

Choose PHILSYNTH > Version to see the current app version.

For the saved project model, compatibility rules, and field-change checklist,
see [Project data format](PROJECT_FORMAT.md).

The frame, dividers, toolbar controls, menus, and dialogs default to dark
wood. Main menu > Preferences > Interface > App Texture selects Wood or Flat.
UI Tint provides live RGB controls for both looks;
extreme values are softened to preserve visible detail. Signal and module
colors are unchanged. OK saves these preferences locally for this browser or
app (not in the project); Cancel or Escape restores the saved settings, and
Reset to default previews the default.
Previously saved Metal or Stone selections use Flat instead.

## FORMANT prototype

Insert **Formant (vowel morph)** and connect **OSC (Saw) -> FORMANT -> OUT**.
Remove the direct OSC-to-OUT cable and start at a moderate volume. Drag the white
cursor in the circular vowel map, or drive its X/Y controllers. **Edit vowels**
rearranges A/E/I/O/U; the letter buttons select markers even when they overlap.
Markers start equally spaced on the border and can move anywhere inside.
Overlapping vowels blend equally into one intermediate vowel.

Focus controls how locally vowels influence the cursor; Character morphs bass
and soprano recipes. Formant shift, Bandwidth, Drive, Glide, Dry/Wet and Output
level shape the result. Marker positions are saved with the project. FORMANT uses
C++/Wasm DSP when available and falls back to JavaScript. The panel's usage notes
describe the controls and prototype limitations.

## GitHub Pages

The Pages workflow runs tests, then `node build-pages.mjs "$GITHUB_SHA"` to
collect the web app. HTML references a commit-versioned asset directory containing
CSS, JavaScript, AudioWorklets, Wasm, and runtime codecs, preventing cached files
from different deployments being mixed. Local browser and Electron URLs are unchanged.
If an older deployment is stuck during startup, hard-refresh the page (Ctrl+Shift+R).

## Home Screen web app

On iPhone or iPad, open the web app in Safari and choose Share > Add to Home
Screen. Launching the resulting icon opens PHILSYNTH without Safari's browser
controls. Supported third-party browsers can also offer Add to Home Screen.
This does not add offline support; the app still needs a network connection.
Touch support is a work in progress.

## Preferences

PHILSYNTH > Preferences opens the categorized preferences dialog. The listbox on
the left selects a category; OK saves all changes, while Cancel or Escape undoes
live previews. Preferences are independent of projects.
Each setting has its own labeled groupbox to clearly separate its controls.

The workspace runs from the piano roll / automation / audio editor at the top,
through the patcher and controller panel in the middle, to the TimeLine at the
bottom. The upper divider holds the patch path, transport controls, and TimeLine
playhead time in minutes and seconds, calculated from its musical position and
the current BPM; it follows
seeking and loop playback. The lower divider holds the main menu, selected-clip
and input-grid controls, and current clock time.
The upper divider resizes the editors and patcher; the lower divider resizes the
patcher and TimeLine. Double-clicking a clip maximizes its editor by moving both
dividers to the bottom. Saved layouts from the previous pane order are migrated
to preserve each pane's height and the TimeLine boundary.

Audio > Audio Latency offers Interactive (the default) and requested output
latencies of 5, 10, 20, 40, 80, or 160 ms. Save with OK and accept the prompt
to restart the Electron app or reload the browser and apply the change. The project
is autosaved first; declining leaves the setting for the next restart. Larger requests increase live keyboard/MIDI
response latency. Web Audio and the audio device may choose a different actual
latency. Electron now renders complete engine blocks on a dedicated worker,
then the AudioWorklet plays them from a shared queue without waiting for DSP.
Interactive uses 20 ms of rendering headroom; numeric options use the selected
headroom. Lower headroom can cause dropouts under load. The queue also includes a
margin for device-buffer callback bursts; the total is rounded to 128-sample
blocks. Queue delay is additional to
device latency and affects live keyboard/MIDI and microphone monitoring.
The DSP block remains 128 samples. Patch workers in buffered mode can wait for
70% of the selected headroom rather than 70% of one tiny block; those waits
sleep on atomic notifications on the render worker, never on the AudioWorklet.
Browsers retain direct AudioWorklet rendering. If buffered desktop startup fails,
the app falls back to direct rendering. `engine.buffering` in developer tools
reports queue delay and cumulative output underruns; no buffer can compensate
for sustained rendering slower than real time.

The controller-panel and velocity-strip dividers have the same fixed thickness:
half the horizontal dividers (24 CSS px versus 48 CSS px). Their size is defined
in code, not Preferences, and app scaling applies to both.
Dragging the vertical controller-panel divider changes the panel width and moves
the upper or lower horizontal divider, depending on which half is grabbed.
Dragging either horizontal divider also changes the controller-panel width.
Their four-arrow cursors indicate movement in both directions.
Interface > Global Font Scaling scales HTML and canvas text independently of
Electron zoom. The default is 1; values above 1 enlarge text and values below 1
shrink it (range 0.25–4). Changes preview immediately; OK saves and Cancel restores.
Click the controller-panel scrollbar track to jump directly to that position.
Dragging the handle and wheel scrolling still work normally.

Divider dragging updates the layout at most once per animation frame. Sequencer
canvas resizing shares the playback redraw instead of painting again inside
resize notifications. This reduces UI-thread work during playback in large projects;
view-only changes do not resend the song to the audio engine.

Interface > Launch in full screen is enabled by default. Uncheck it to launch
the Electron app as a maximized window instead. Changes apply on the next launch;
F11 still toggles full screen while running. This setting does not affect browsers.

Timeline > Show Input Grid toggles the alternating light/dark input-grid bands
without changing snapping. Timeline > Show Vertical Barlines toggles barlines
and time-signature lines in the clip lanes, but keeps ruler marks and labels.
Both default to checked and support live preview, Cancel, and saved preferences.

The desktop app stores a versioned JSON document in `preferences.json` in its
Electron user-data directory (development: `modsynth-dev`; packaged: `PHILSYNTH`).
Writes use a temporary file and atomic rename. Browsers, including GitHub Pages,
store the same JSON document under `philsynth:preferences` in localStorage.
Existing Wood Tint settings are migrated automatically without changing the tint.
Load errors are reported in the status bar, console and preferences dialog;
save errors keep the dialog open.

Register settings with `preferencesManager.register()` from
[`src/preferences.js`](src/preferences.js):

```js
preferencesManager.register({
  id: 'interface.example',
  category: 'Interface',
  label: 'Example',
  type: 'boolean',
  defaultValue: false,
  apply: (value) => { /* update the interface */ },
});
```

Supported controls are `color` (`#rrggbb`), `boolean`, `number` (with `min`, `max`
and optional `step`), and `select` (with `{ value, label }` string options).
Optional `description` and `validate(value)` provide help and extra validation.
`apply(value)` must accept both preview and restored values. The manager exposes
`get(id)`, `load()`, `save(changes)`, `preview(id, value)` and `restore()`.
Unregistered JSON values are retained for future settings.

## Playback timing

Timeline playback runs alongside the DSP graph, in Electron's buffered render
worker or the browser AudioWorklet. Its clock advances by audio samples.
Notes, note releases, automation, and timed MIDI processors (including STRUM,
TRILL, delays, and nested Patch instances) advance on the audio clock, not on
GUI timers. Divider dragging or a blocked GUI can delay the displayed playhead,
but does not hold up scheduled notes. Timing resolution is one audio block
(128 samples, about 2.7 ms at 48 kHz), for both JavaScript and C++/Wasm DSP.
Control copies reuse existing DSP nodes and sample data; unrelated module edits
preserve held playback notes. Live keyboard/MIDI input still enters through the
UI, and offline export keeps its existing virtual-clock transport.

Adding Patch instances still requires GUI-side DSP allocation. Instance-count
automation uses the instances already provisioned until the GUI creates and
binds additional ones. Project/model edits synchronize with the audio engine;
unlike divider movement, those edits can incur render-thread preparation work.

`npm test` includes headless audio-clock transport and MIDI-routing regressions.
For a real AudioWorklet test on Linux, run:

```sh
xvfb-run -a node_modules/.bin/electron test/audiotransport-ui.test.mjs --no-sandbox
```

## Patch instances on worker threads

In the desktop app, when real-time priority is available, the extra copies of a
PATCH with Instances > 1 (instances 2 to 16) render on additional worker threads.
Instance 1, the one you edit, stays on the engine's render thread so its scopes
and meters keep working. The workers render the same 128-sample block as that
thread; the full engine's output queue supplies buffering. Audio crossing between
threads goes through shared memory, and the output is sample-identical to
single-thread rendering (`node test/instancepool.test.mjs`). With 16 heavy
instances the audio thread's load drops by about half.

Wasm audio-buffer views are refreshed after render-time memory growth, before
the next processing step or worker export. This includes first-use private
IMAGE SAMPLER propellor tables, so starting new voices cannot stop playback
with a detached-buffer error.

The app picks the worker count from the CPU. Browsers report logical processors
(two per core with hyperthreading). The app keeps one core for the audio thread
and one for the interface, and uses up to 6 workers:

| Logical processors | 2 | 4 | 6 | 8 | 12 | 16+ |
|---|---|---|---|---|---|---|
| Workers | 0 | 2 | 2 | 3 | 5 | 6 |

Workers are only woken when copies need them: each takes 4 copies before the
next one starts, then new copies go to the least busy worker, and every PATCH
module shares the same workers. Each woken worker adds a hand-off per block.

The workers ask the operating system for real-time priority, like the audio
thread has (`electron/realtime.cjs`, through the FFI library koffi): on macOS
the time-constraint policy Core Audio threads use, on Windows the MMCSS task
"Pro Audio", and on Linux SCHED_FIFO (granted only with an rtprio limit, e.g.
membership of the `audio` group; otherwise a warning is logged and the workers
are disabled in automatic mode). Startup checks every worker before assigning
any DSP nodes. If any worker cannot obtain real-time priority, fails to start,
or does not respond within five seconds, the entire pool is shut down and all
instances render on the engine thread (the buffered worker on desktop, or the
AudioWorklet in direct mode). The console reports the fallback reason.
Project settings and instance counts are unchanged; engine-thread CPU load may
increase. A forced normal-priority worker is sometimes woken a few
milliseconds late, and a late worker's copies are silent for that block (a
crackle), most often while the app is in the background. Measured on an Apple
M1 (16 copies of OSC → FILTER, a note every 60 ms, 30 s): 103 late blocks at
normal priority against 3 at real-time priority, 112 against 5 with the app
in the background, at the same CPU load.

Real-time priority needs Node in the workers (`nodeIntegrationInWorker`), and
that needs the renderer to run without the Chromium sandbox. The page itself
has no Node access (`nodeIntegration: false`, `contextIsolation`), the window
never navigates away from the app, and a Content-Security-Policy
(`electron/csp.mjs`) only runs the app's own scripts and workers (no remote,
inline or blob code apart from index.html's own script, allowed by its hash).
The build scripts bundle koffi with the target's native binary
(`build-koffi.mjs`) and unpack `*.node` files from the asar archive.

Browsers can't give workers real-time priority, so in a browser everything
renders on the audio thread by default.

To compare worker scheduling on a particular project on Linux, run:

```sh
xvfb-run -a node_modules/.bin/electron test/bench-project-ui.mjs HornSound.phproject
```

The opt-in benchmark plays the supplied project using the real Electron
AudioWorklet with 0, 1, 2, then 0 workers again. It does not change the project,
preferences, or production worklet. Each run warms up for three seconds and
measures 15 seconds; `BENCH_SECONDS=30` increases the measurement interval.
`latePercent` counts audio blocks where at least one worker missed its deadline
or was still behind; those workers contribute silence. `averageLoad` is elapsed
DSP/playback time divided by the audio duration, including worker waits.
Timing uses the worklet's millisecond clock, so `overruns` and `maxMs` are coarse
diagnostics, not measurements of audible device underruns. `maxMs` includes
warmup. The benchmark excludes the main app's drawing workload; confirm changes
by listening in the full app too. It requires Electron's normal audio libraries
and a working audio device/server.

Diagnostic environment variables can isolate worker behavior:
`BENCH_WORKERS=auto,0,2` compares automatic selection, no workers, and two forced
workers; `BENCH_EXPECT_WORKERS=0` asserts that each run uses zero workers,
`BENCH_SKIP_REALTIME=1` skips koffi and the real-time priority request,
`BENCH_NODE_WORKERS=0` disables Node integration in workers, and
`BENCH_LATENCY_MS=160` requests 160 ms output latency. Results include actual
`baseLatency`, the requested hint, and per-worker rendering and wake timing.
Wake timing uses a millisecond clock; rendering timing uses `performance.now()`.
Worker maxima include warmup; averages cover the measurement interval. This
instrumentation is only injected by the benchmark server, not into the app.

`BENCH_BUFFERED=1` selects the buffered desktop path (the benchmark defaults to
direct mode for comparisons). `BENCH_STALL_MS=10` injects a single 10 ms pause
into the buffered render worker after 3,000 blocks, and
`BENCH_EXPECT_UNDERRUNS=0` asserts zero output-queue underruns during measurement.
Buffered results also check that the AudioWorklet emits non-silent samples.
Queue unit regressions run through `npm run test:renderqueue` and `npm test`.

Measured on 8 cores / 16 threads (OSC 4 voices → FILTER → AMP → REVERB per
copy, % of the audio block on the audio thread):

| Copies | No workers | 4 workers | 6 workers | 8+ workers |
|---|---|---|---|---|
| 15 | 29 % | 15 % | 15 % | 13 %, more late blocks |
| 30 | 47 %, overruns | 26 % | 22 % | 18–20 %, more late blocks |
| 45 | 66 %, overruns | 34 % | 30 % | 22–27 %, more late blocks |

`?workers=N` in the URL, or `localStorage['modsynth.workers'] = 'N'`, overrides
the worker count (0 turns the workers off, at most 6); in a browser this is the
only way to turn them on, at normal priority. Explicit nonzero overrides bypass
the real-time-priority requirement for benchmarking and can still crackle.
To restore automatic selection, remove the `workers` URL parameter and run
`localStorage.removeItem('modsynth.workers')` in developer tools, then reload.
Workers need `SharedArrayBuffer`,
so the page must be cross-origin isolated. `server.mjs` (also used by the
desktop app) sends the COOP/COEP headers. Hosts that can't send headers, such as
GitHub Pages, get them from the service worker `coi-sw.js`: when workers are
asked for, the page registers it and reloads once, after which every page load
comes through it. A browser without service workers (or private windows that
block them) renders everything on the audio thread.

Modulators (LFO, ADSR, …) and INPUT modules of a copy stay on the audio thread;
their controller changes reach the workers as messages. A worker that misses
its deadline leaves its copies silent for that block. A FEEDBACK sound loop
running between the audio thread and a worker is not supported.

It verifies actual note onset and release during a 200 ms GUI-thread stall in a
32,001-note project, using both DSP backends.

## Module CPU benchmarks

FILTER caches resonance/Q and EQ-gain powers independently of cutoff, in both
DSP backends. Cutoff LFOs still update every sample, but no longer repeat these
calculations while resonance and gain are settled. Smoothing and filter maths
are unchanged; there is no reduced-rate coefficient interpolation.

OPERATOR retains its 4x oversampling and 65-tap anti-aliasing FIR. Both playback
backends traverse the FIR history in two contiguous spans, avoiding per-tap
modulo operations while preserving coefficients and summation order.
VIBRATO skips delay interpolation during silent input once all retained audio
is beyond the current smoothed delay's reach. Buffer clearing, phase and depth
smoothing continue; increasing the delay can still recover older buffered audio.
This avoids unnecessary two-second tail processing without cutting audible tails.
Audio graphs skip dormant OPERATORs only after envelope and FIR tails finish,
with no incoming audio and no controller settling left. Notes, controller
changes and incoming audio automatically resume processing. This does not
suspend PATCH clocks, free-running modulators or pending MIDI events.

Run `npm run bench:modules` for every registered module, including Output.
It compares isolated DSP kernels in JavaScript and C++/Wasm where available,
with active input, sample/image fixtures, and one/eight-voice synth workloads.
Additional cases exercise 32 voices, filter modes, distortion types,
oversampling, image-scanner resolution, sample interpolation, wavetable
crossfading and non-flat EQ bands.
MIDI processors are measured separately with eight-key chords and a 32-key
stress workload, pitch updates and audio-clock callbacks. CTL2NOTE is measured
with one generated note, repeated retriggers and pitch updates. PATCH is a container:
its separate graph comparison measures an empty folder versus a direct
OSC-to-Output connection, not the cost of arbitrary contents.

The benchmark warms up each case, alternates backend order and reports five
repeats of five simulated audio seconds (median and min/max). MIDI warmup also
fills the schedulers' six-second release-history window. Results are
milliseconds of execution per simulated audio second: **10 ms/s = 1% of one
core**, not total system CPU. DSP timings exclude graph routing, control-target
updates, UI, IPC, loading and initialisation. Node timings are estimates, not
browser audio-thread deadline guarantees; repeat on an otherwise idle machine.
Audio and control kernels have C++/Wasm implementations with JavaScript
fallbacks. Microphone and audio-clip data, note bookkeeping and controller
routing still cross the JavaScript/Wasm boundary; MIDI processors remain
JavaScript. Worker synchronization may split a graph into multiple native
programs. A native kernel is not necessarily faster for every workload.
Avoid treating tiny timings or overlapping ranges as meaningful rankings.

Use `npm run bench:modules -- --quick` for fixture/coverage validation, not
performance conclusions. To save all measurements and machine metadata as JSON:
`npm run --silent bench:modules -- --json > module-bench.json`.
No project files are changed. The older `npm run bench` still measures selected
kernels and large end-to-end graphs.

SAMPLER and WAVETABLE have native C++/Wasm playback kernels, including every
playback/interpolation mode, pitch/velocity smoothing and the original ADSR.
Wavetable FFT mipmaps preserve the existing anti-aliasing. Equal PCM uploads and
wavetable mipmaps are shared across native instances and freed with their last
owner. Playback caches the active mipmapped frame pair for a render block when
Wave Select stays within that pair; frame selection still updates per sample
when a sweep crosses a frame boundary. Mipmap storage and FFT workspace are
allocated on upload or Block Size changes, never inside the audio-processing
loop; frame transforms are still prepared lazily on first use. The built-in
table is generated with the existing JS routine. JavaScript playback remains the
fallback when Wasm is unavailable. Rebuild the committed binary after C++ changes
with `npm run build:wasm`; `node test/wasm.test.mjs` checks native/JS audio parity.

STRUM, TUNING, MULTIMIDI and DELAY use stable deadline queues for MIDI delivery
and release-history expiry, instead of scanning all retained notes on every
message or clock tick. Equal-time events remain in arrival order, six seconds
of release history still allow tail modulation, and pending-event checks are
constant-time. STRUM/TUNING/MULTIMIDI retain each note's original delay; DELAY
still captures its current delay separately for every arriving message.
MULTIMIDI's actual release-tail pitch drift remains active. Run
`node test/midischedule.test.mjs` for ordering, lifetime and scaling regressions.
MULTIMIDI pauses each random drift generator when its amount is zero. When both
pitch and velocity drift are zero, clock ticks skip the note-update loop unless
a controller changed; incoming note updates and deadline-based release cleanup
still work. Re-enabling drift resumes its paused random trajectory.
Pitch and velocity drift use linear ramps between random destinations rather
than cosine easing, reducing interpolation work without changing their controls.
MULTIMIDI caches each note's velocity response and key trim until its input or
mapping changes, and caches the overtone offset. Hold-mode drift skips per-note
clock work unless a controller changes. Zero-delay updates bypass the scheduler
heap when no events are queued. MIDI scheduler and DELAY release-history deadlines
are extended lazily, avoiding heap churn on every drift update while retaining
the same six-second history, event ordering, and release-tail modulation.

Phase MODULATORs bypass sample processing once their carrier history is fully
overwritten by zeros, even with an active modulation input. Buffered tails remain
available across delay changes until then, and resuming audio retains the ring
position. Delay interpolation uses conditional wraparound instead of per-tap
modulo operations in both JavaScript and Wasm.

## Linux AppImage

On an x86-64 or ARM64 Linux machine with Node.js 22 or newer:

```sh
npm ci
npm run build:linux
```

The build downloads Electron and AppImage packaging tools as needed and writes
`PHILSYNTH.AppImage` in the project root for the build machine's architecture. The app
includes the committed WASM DSP engine; no C++ toolchain is needed.
Local projects, development dependencies, and tests are not bundled.
Rebuilding replaces the project-root AppImage atomically, even while the previous
version is running. Restart the app to use the new build.

The build also installs a **PHILSYNTH** launcher in your user application menu,
including its icon. Search for **PHILSYNTH** in the Linux menu to launch it—no
sudo or system-wide installation is needed. The launcher is saved as
`~/.local/share/applications/PHILSYNTH.desktop` (or
`$XDG_DATA_HOME/applications/PHILSYNTH.desktop` when set to an absolute path).
Rebuilding updates the launcher and icon. Keep the AppImage at its project-root
location; moving or deleting it breaks the menu launcher. If your desktop
environment does not show a new launcher immediately, log out and back in.

Alternatively, launch it with:

```sh
./PHILSYNTH.AppImage
```

Copy the AppImage to another Linux machine with the same architecture and make
it executable with `chmod +x PHILSYNTH.AppImage`. The desktop environment must
provide Electron's normal system libraries. If FUSE is unavailable, launch with
`./PHILSYNTH.AppImage --appimage-extract-and-run` instead.

Projects autosave under Electron's user-data directory, normally
`~/.config/PHILSYNTH/projects` (or `$XDG_CONFIG_HOME/PHILSYNTH/projects`).
The AppImage itself stays read-only. F11 toggles fullscreen, F12 opens developer
tools, and Ctrl+Q quits.
Window-manager Close, Alt+F4, and Ctrl/Cmd+Q autosave and quit without asking (if
the autosave fails, the app stays open and says so). The Exit menu item and Escape
first ask "Exit to OS?": Yes saves before quitting; No keeps the app open.
In a focused TimeLine or piano roll, Escape clears an existing selection first;
the next Escape opens the exit confirmation, without needing to move focus.
In the piano roll, Ctrl-click a note (Cmd-click on macOS) to add it to the
selection; clicking an already selected note with the same modifier removes it.
This works on the note's head or body without editing it. Shift-click also
keeps its existing selection-toggle behavior.
The overflow toolbar reaches its scroll endpoints before either edge widget's
centre, so its outer controls are fully visible when hovered.
Dropdown option popups have rounded corners in Electron and browsers supporting
customizable selects; older browsers retain their native dropdowns.
All in-app dialogs (including module insertion, confirmations, time signatures,
and Patch controller mapping), context menus, and supported dropdown popups share
the wooden house style. Native operating-system open/save dialogs are unchanged.
Dropdown choice text is vertically centered. Piano-roll grid lines use the stave
color, with doubled thickness and 12px dashes separated by 12px gaps. The first
barline uses the same thickness as ordinary barlines. Barlines leave half-semitone
clearance beyond both edges of notes crossing or touching them; musical-time
comparisons tolerate rounding errors up to 0.0000001 quarter notes.

## MIDI chord processing

MIDI note-ons light up a traveling dot on each connection they actually take.
Each dot travels from sender to receiver in 100 ms. Parallel branches animate
simultaneously, and downstream dots follow their upstream arrivals, including
through delayed MIDI processors. This is visualization only: MIDI and audio keep
their original timing. Separate notes can animate at the same time.

The piano-roll toolbar's **Grid** controls set the alternating dark/light time
guide. Enable **Free timing** to draw, move, resize, and paste notes at unsnapped
times; velocity-curve timing is free too. Pitch and velocity-value snapping are
unchanged. The guide remains visible, and a click-created note initially uses
the last drawn/resized length (or one grid step); dragging sets its free duration.
New notes also use the last starting velocity used in the velocity editor (default
80%), with a flat velocity curve. Clicking a velocity handle adopts its value;
group edits use the grabbed note's starting velocity, and straight-line edits use
the covered note start nearest the release. Cancelled gestures do not update
either memory. Moving, selecting, copying or pasting notes does not change them.
Both memories last for the piano-roll instance, carry across clip switches, and
are not saved in the project.
Explicit Quantize (Q), keyboard time nudges, timeline and automation editing
still use the grid. Free timing is saved per sequencer/Patch level with the project.

Insert **STRUM**, target it with a sequencer clip, and MIDI-cable its output to an
OSC, Patch, or another MIDI-capable module. Notes sharing a start time form a
chord; nearby but different starts stay independent.

- **Strum Type**: strum upwards (low to high), strum downwards (high to low), or
  strum random order.
- **Strum Duration**: 0–5000 ms from the first note to the last (default 100 ms).
  A single note has no strum delay.
- **Timing Humanize**: 0–100%; zero gives evenly spaced notes, higher values vary
  the interior timing while preserving order and the duration endpoints.

Insert **TUNING** for microtonal scales: paste or type a
[Scala](https://www.huygens-fokker.org/scala/) `.scl` file into its panel, or click
**Load Tuning** (a file) or **Load Tuning from PHILSYNTH Library** (built-in
equal, Bohlen–Pierce, Werckmeister / Kirnberger / Vallotti well, meantone and just
scales), then MIDI-cable it to an OSC, Patch, or another MIDI module. It
has no controllers. Key 60 (C4) plays degree 0 at its normal pitch; each key up
or down is the next scale degree, and the last pitch (usually `2/1`) is the
period. Fractional pitches, including pianoroll micropitch and bends, interpolate
in pitch between neighbouring mapped keys: a fraction of a pianoroll key is the
same fraction of the tuned interval, not necessarily the same number of cents.
A 12-tone equal temperament scale changes nothing, and sounding notes follow an
edited scale. The scale is saved with the project.

**MULTIMIDI / Velocity** scales every outgoing note velocity (0–100 %, default
100 % = unchanged), so trimming it down makes the notes it sends quieter; held
notes follow changes and it can be modulated like any other controller.

**MULTIMIDI / Overtone** (0–128, default 0 = fundamental) shifts every note to
its n-th overtone of the natural harmonic series: n + 1 times the frequency,
i.e. 12·log2(n + 1) semitones up (1 = octave, 2 = octave + fifth at +19.02 st,
3 = two octaves, …). The interval is exact, not rounded to semitones.

**MULTIMIDI / Route Mode** chooses which outgoing MIDI cables a note takes:
- **Sent to All** (default): every connected module plays its own copy.
- **Round Robin**: one cable per note, cycling through the cables in the order they
  were connected (1st note → 1st cable, 2nd → 2nd, …, then the 1st again).
- **Random**: one random cable per note.
- **Random (no repeat)**: one random cable per note, never the same one twice in a row.

A note's velocity / pitch updates and its note-off follow the cable its note-on took.

**MULTIMIDI / Random Delay** delays each note independently by a random amount
from zero to the chosen maximum (0–5000 ms, default zero). Both processors delay
note-off and velocity updates by the same per-note amount, preserving note
lengths even for very short notes. MIDI phase and onset metadata survive chaining.
Cable removal, module deletion, and Panic cancel pending notes and release only
the processor's own voices. WAV export includes delayed MIDI in its bounded tail.

## CTL2NOTE generator

The LFO offers **Random (linear)** (straight ramps between random targets) and
**Random (steps)** (sample-and-hold, a new value each Frequency cycle).
The original mode, now named **Random (smooth step)**, retains its smoothstep curves and saved index.
The live plot below its controllers shows the last five seconds of actual DSP
output after Amplitude and Out Min/Max, before each destination's Out Smooth.
It also works without a control cable connected.

The LFO's **LFO On/Off** controller defaults to On. Off pauses its cycle and
holds the output level (also for audio tremolo), while output trimming remains
live. On resumes at the remembered phase. A MIDI note received while paused
still resets the phase to Phase plus the incoming note phase. The controller
can be automated or driven by VELOCITY2CTL to start/stop a controller machine.

**CTL2NOTE** generates one MIDI note from controllers, with no incoming MIDI or
audio. Shift + drag its output to a synth, MIDI processor or Patch.

- **MIDI Pitch**: 0-127, snapped to whole MIDI pitches.
- **Note State**: Off (default) releases the note; switching to On starts it.
- **Finetune**: -100 to +100 cents, added to MIDI Pitch.
- **Velocity**: 0-100%; zero is silent but keeps the note On.
- **Phase**: 0-100%, captured only at note-on, not changed while the note sounds.

Pitch, finetune and velocity update the existing note live without retriggering.
All controllers can be automated or modulated. Values from one modulation report
are applied together at the audio clock. Saved On notes start after cables are
restored; removing a cable releases the note on that target. Panic stops the note
until Note State is switched Off then On again.

## ENVELOPE modulator

All single **Out Controller** modulators (LFO, ADSR, ENVELOPE, VELOCITY2CTL,
PHASE2CTL, PITCH2CTL and SOUND2CTL) have **Out Smooth** (0–5000 ms). It softens controller
jumps after Out Min / Out Max and amplitude mapping, including MIDI retriggers
and modulation of those trims. 0 ms is off and preserves existing patches.
The time is an exponential smoothing constant: a step moves about 63% toward
its target in that time. Try 20–50 ms for duty-cycle jumps.
Each control route smooths independently from the connected controller's current
value; logarithmic and stepped controllers retain their normal mapping/snapping.
The setting is saved with the project and can itself be modulated.
The converter modules use only **Out Smooth**; controller number 1 is reserved.
Projects using their former **Smooth** controller no longer apply that setting
or its automation. Adjust **Out Smooth** as needed; it uses a different curve,
and SOUND2CTL's former smoothing depended on Audio Rate. LFO audio modes use
Out Smooth for gain or pan.

Insert **ENVELOPE** and draw its shape in the panel's curve editor (same editing
as the WAVESHAPER curve): left to right is time, bottom to top is the output.
Notes trigger it (select it and play, send a clip to it, or Shift + drag a
MULTIMIDI into it). Shift + drag from it to a module to modulate that module.

- **Envelope Length**: 0–10000 ms, the duration of the whole curve.
- **Out Controller**: which controller of the cabled module(s) is modulated.
- **Out Min / Out Max**: trim the output range (% of that controller's range).
  Before the first trigger and after a hard reset, the envelope holds its curve's
  starting level (Out Min for the default curve). Trimming, including modulation
  of Out Min / Out Max, updates connected controllers even while idle.
- **Mode**:
  - *Note ON Trigger* (default): each note restarts the curve, which plays once
    and then holds its last value; note-off is ignored.
  - *Notes ON/OFF Loop*: the first note starts the curve and it repeats while any
    note is held. Releasing the last note stops it where it is (the value holds);
    the next note starts over from the beginning.
  - *Notes ON/OFF Loop Forward/Backwards*: like the loop, but the playhead runs
    forward and then back (ping-pong).

## Custom MIDI and modulation modules (Patch)

Mapped PATCH controllers start at controller **11**, leaving room below for native
PATCH controllers. Input Module and Instances keep their existing numbers.
This also applies to older projects: saved modulation and automation controller
numbers are not migrated, so projects targeting mapped controllers may sound
different until those targets are adjusted.

A Patch can pass notes and modulation out through its Output, so stock modules can be
combined into your own MIDI processor or modulator:

- **MIDI**: inside a Patch, cable a MULTIMIDI or STRUM (or a Patch that sends notes) into
  the Output. Cable the Patch module to OSC, SAMPLER, ADSR, … outside: they get the notes.
  A DELAY cabled into the Output stays an audio cable.
- **Modulation**: inside a Patch, cable an LFO, ADSR, ENVELOPE, VELOCITY2CTL, PITCH2CTL or SOUND2CTL
  into the Output. Cable the Patch module to any module outside. The inner modulator's
  **Out Controller** picks which controller of those modules it drives (its list shows their
  names); **Out Min** / **Out Max** trim the range.
- This also works through several nested Patches (Output → Patch → Output → …).
- A Patch cable carries what the inside sends out: audio to modules with an audio input,
  notes to MIDI modules, modulation to controllers. It is drawn as a control (dashed) or
  MIDI cable when the inside sends no sound.
- At the top level the Output has no outside: a modulator cabled into it modulates the
  Output's own controllers (Master volume, BPM, …), and it takes no MIDI. A MULTICTL into an
  Output always drives that Output's controllers.

Output BPM supports 0.01 BPM precision when dragging. Scrolling adds or subtracts
1 BPM while preserving the fractional part (120.25 → 121.25). Saved fixed tempos
load unchanged. New projects use hundredths for tempo automation, modulation and
MIDI tempo imports; older patch levels keep whole-BPM rounding for these driven
tempos, including after resaving, to preserve their playback timing.

## Menus and export

MIDI input selection is under **PHILSYNTH > Preferences… > MIDI > MIDI Input**.
Auto uses every input except MIDI Through ports; **Re-scan MIDI Inputs** refreshes
the device list and retries MIDI access. Changes preview immediately, OK saves
to the JSON preferences, and Cancel restores the saved device. Existing input
selections are migrated, and disconnected controllers remain listed.

All context menus use `showMenu()` in `src/seq/menu.js`. A menu item with
`children: [...]` folds inline like a file-explorer folder; leaf items use
`action()`. Existing `checked`, `disabled`, `shortcut` and separator (`'-'`)
options still work. Groups widen the menu only as needed to fit their labels,
up to the available window width; long menus expand
within the window and scroll vertically. Arrow keys navigate, Right/Left
expand/collapse, Enter/Space activate, Home/End jump, and Escape closes.

**PHILSYNTH > Export…** folds open to **Export Audio…** and **Export MIDI…**.
The audio shortcut remains Ctrl/Cmd+E. Audio export offers 24-bit stereo WAV,
maximum-bitrate MP3 (320 kbps), and Ogg Vorbis (maximum quality 10).
Choose the audio format in the desktop save dialog or the browser's native save
picker; typing `.wav`, `.mp3` or `.ogg` in the filename selects that format.
Browsers without a native save picker download WAV. Encoding runs locally in the
render worker and can be cancelled; no external encoder service is used.
Restart Electron after updating to enable the new audio save extensions.
Sampler project storage remains lossless PCM: export formats do not change
sample storage or its 60-second loading limit.

MIDI export writes a standard format-1
`.mid` file at 960 ticks per quarter from the currently shown TimeLine:

- All MIDI clips in numbered lanes are grouped by destination, not lane,
  with track names `#<module number> <module name>`. Muted lanes are included;
  ideas and automation clips are excluded. Missing/unassigned destinations
  are retained with explanatory track names.
- Notes are clipped to clip edges and time zero. Only start velocities are
  exported; velocity curves are ignored, and zero start velocity stays silent.
- Pitch bends use the playback polyline and split at each rounded-pitch
  transition. Global Output transpose/cents are applied, and notes at the same
  pitch/destination that overlap merge into a sustained note.
- A conductor track stores Output BPM, all time signatures, and the Output's
  song title, creator and comments. Synth patches, audio, grid-beat visibility
  and automation are not MIDI data. Channels avoid the percussion channel;
  more than 15 destination tracks reuse channels.
- Electron uses the in-app save dialog and atomic binary writes. Browsers use
  a native save picker when available or download the file. Restart Electron
  after updating main-process file handlers to enable `.mid` saves.

## Time-signature grid

New clips receive a random color from the color-wheel palette on creation.
Right-click a MIDI or automation clip and choose **Set Clip Color** to change
its color. With multiple clips selected, the color applies to all of them
in one undoable edit. **Use module color** clears the override. Each clip stores
`color: null` (inherit) or a `#rrggbb` color; overrides survive project saves,
clip exports, duplication, and cloning. Linked clips share their source's color:
editing any clone or the source updates the entire linked group in one undoable edit.

The piano-roll ruler supports simultaneous horizontal velocity-width resizing
and vertical time zoom (up zooms in, down zooms out). The timeline measure ruler
supports horizontal panning and the same vertical zoom gesture; a click still
positions the playhead and restart markers retain their position drag.
Ruler and timeline horizontal-scrollbar drags use pointer lock only in Electron,
so the cursor returns to its press position on release. Web versions use ordinary
cursor dragging without requesting pointer lock. If Electron refuses pointer
lock, ordinary dragging remains available with a console warning.
Escape cancels the gesture.

The automation editor has a vertical scrollbar beside the value grid, matching
the piano roll. Drag its handle to scroll, or click the track to jump directly
to that position and keep dragging. Wheel scrolling and time zoom remain available.
Measure numbers use the piano roll's style, centred in the right margin; time
signature indicators are omitted. The unmarked wood strip on the left matches
the divider width and continues through the bottom-left corner. Drag anywhere
on this strip up/down to zoom time.
Each MIDI and automation clip remembers its own editor scroll position and zoom.
These views are saved inside the clips with the project and restored when you
select a clip again, including clips inside Patch modules.

The timeline's time-signature row and measure ruler each match a normal clip
lane's height, with enlarged signature flags and measure numbers.

Drag a purple time-signature flag horizontally to move it to a whole bar of the
preceding meter. The initial signature stays at zero. Later changes realign to
the nearest whole measure, keeping their order and at least one measure between
changes; clips and notes stay in place. The grid updates live. Returning the
pointer restores the original alignment, cancellation restores all positions,
and releasing records one undo step.

Choose **Insert/Edit time-Signature Change…** from the timeline or ruler context menu
to open the time-signature dialog at the nearest bar to the right-click position.
Double-clicking the signature row still works; hold right-click on existing
signature/restart markers to open the menu without removing them.

The time-signature dialog includes a two-octave measure preview (time downward).
It uses the piano roll's black-key stave lines, including thicker three-line
groups and the dashed central pair. All beats fit a fixed editor area that
expands with the window; changing the numerator does not resize the dialog.
Click each numbered beat row to toggle its piano-roll beat/grid line. Beat 1
controls the measure barline. Each signature saves zero-based `gridBeats`, e.g.
`[0, 2, 4]` in 7/8; all seven lines are `[0, 1, 2, 3, 4, 5, 6]`.
An empty list hides all musical beat/bar lines. Clip boundaries, ruler labels,
input-grid shading, snapping, playback and timeline lines remain unchanged.
Older projects without this field enable all beats. Editing either the beats-per-bar
spinbox or the beat-note-value dropdown resets the measure to all beats enabled.

## Clip files

Clip looping chases notes already sounding at the loop start on every pass,
including notes in overlapping clips and notes beginning before a trimmed
clip's left edge. Chased notes resume at their current velocity and bent pitch
In the desktop app, when worker real-time priority is available, the extra copies of a PATCH with Instances > 1 (instance

TimeLine > right-click > Consolidate combines selected MIDI clips across lanes
and destinations. The result uses the first selected clip's name, destination
and lane, preserving note timing and trimming notes at their original clip ends.
If that lane is blocked by an unselected clip, the result moves to a free lane
below without changing its time. Mixed MIDI/automation or automation-only
selections cannot be consolidated. At least two clips are required.

In the piano-roll velocity editor, dragging a start handle sets every selected
note's start velocity to the dragged value, regardless of its start time.
Each note's curve shifts by its own start-velocity change, with points clamped
to 0–100%; point times and rounding are unchanged. Use Ctrl/Cmd + drag to draw
a time-based ramp through selected note starts and curve points instead.
With multiple notes selected, hold Shift before dragging a start handle or curve
point to offset every selected start and curve value by the same amount.
Differences, point times, and rounding are preserved; the group stops when any
value reaches 0% or 100%, preventing flattened curves. Unselected notes are untouched.
Editing a curve
point changes only points at the same timeline time in selected notes, never
start velocities or other points. Missing points are created only in selected
notes sounding at that time; differing note starts do not prevent synchronized edits.
Point velocities clamp individually at 0–100% without blocking the group. During
a drag, moving back restores their original differences; releasing commits the
visible values, so points flattened to one level move together on the next drag.
Double-clicking inside a selected note creates a point for every selected note
at the same offset from its start; offsets beyond shorter notes are clamped to
their ends. Dragging an existing point creates missing same-time points
immediately. Select a single note to edit only that note. Cancel restores the
original curves, including removing points created by a cancelled point drag.

TimeLine clips show full-height beamed eighth notes (♫) for MIDI, a wave (∿) for
automation, and ≋ for audio, before the clip name and target.
Labels are vertically centered and left-aligned, staying clear of the type icon.
When a clip starts off-screen, its label follows the viewport's left edge,
remaining clipped inside the clip. MIDI note previews use the full clip height
with a small inset from the border.

Right-click a MIDI or automation clip in the TimeLine and choose **Save Clip…** to
store the selected clips as a `.clip` file (JSON: `{ "format": "philsynth-clip", "version": 1, "clips": [...] }`).
Right-click empty TimeLine space and choose **Load Clip…** to place them there again,
also in another project. A clip plays the same module when it still exists, otherwise
the first module of the same type, otherwise the default MIDI module.

### Audio clips and recording

Right-click the TimeLine and choose **Import Audio…**. WAV and AIFF PCM files
and supported compressed audio formats, including MP3 and MP4/M4A, are converted
to 24-bit WAV; compressed codec support depends on the browser. Select an audio
clip and use **Send to** to route it to a module with an audio input. Selecting
the clip opens a vertical waveform editor; right-click it to enable sample
drawing. Its margin is adjustable in Preferences. Linked clones share their
waveform and edits. Audio clips cannot currently be exported as `.clip` files.
Each channel has a black center line and thin black side guides. Cached
waveforms stay visible while resizing the editor.
The left ruler follows the TimeLine grid, measure numbers and time signatures.
Drag it up/down to zoom around the grabbed audio position, like the piano roll.
Maximum zoom gives each sample 16 pixels of vertical space, including high-rate
audio. Individual samples appear as connected points for precise drawing.

Connect an INPUT or other source to a RECORDER (under **Other**), arm it, and choose **Record to lane**
and mono or stereo channels. Arm the TimeLine Record button and start song
playback. Multiple armed recorders need separate lanes. After the count-in,
each take stops when stopped, when it reaches another clip on its lane, or
when the tempo changes. Each take creates a new clip initially routed to Output;
select its destination afterwards. Audio recording takes precedence over MIDI
recording while any RECORDER is armed.

Audio is stored in origin-private disk-backed working storage, subject to quota
and eviction, and included once per shared asset in a saved project archive.
Save projects to preserve audio; autosaves refer to working storage and are not
self-contained. Working-storage files are not automatically garbage-collected
after clips are edited or deleted. Opening a large desktop project temporarily needs extra disk
space. Individual WAV files are limited to approximately 4 GiB. If the desktop
app's usual local port is occupied, it uses a different origin and cannot see
the usual origin's working audio until restarted with the original port free.
Browsers without file-system access cannot save projects containing audio clips.
Clip timing is musical: tempo changes and stretching change playback speed and
pitch.

The file dialogs remember the last folder per kind: opening projects, saving projects,
clips and modules (`.phmod`). The desktop app stores these folders in `dialog-dirs.json`
in its user data folder. Chromium browsers remember them per site.
In the desktop file dialog, drag a folder from the file list (or the system file
manager) into the bookmark area under the sidebar separator. Bookmarks are shared
by all file dialogs and persist across restarts; the × button removes a bookmark,
not the folder. Missing folders remain listed so they can be removed or reconnected.
Desktop open and save dialogs expand with the app window.
File renames and moves fall back to copying and removing the source when hard
links are unsupported (including filesystems returning `ENOSYS`), without
overwriting an existing destination.

On Linux the desktop app sends KDE's "folder changed" signal (`org.kde.KDirNotify.FilesAdded`
via `dbus-send`) for the start folder before each dialog opens and after each save. KDE's
dialog would otherwise show a cached listing on folders without change notifications (FUSE
mounts such as pCloud), and new files would only appear after F5.

## Development

```sh
npm start           # Electron
npm run serve       # Browser at http://localhost:8080
npm test
```

Rebuilding the WASM DSP engine uses `npm run build:wasm`.

Every module's panel ends with a reference (About, Controllers, Usage) from
`BENCH_WORKERS=auto,0,2` compares automatic selection, no workers, and two forced
`npm test` checks that every controller is documented.
macOS packaging uses `npm run build:mac` on macOS.

```sh
npm run build:mac -- --arch=x64       # Intel
npm run build:mac -- --arch=arm64     # Apple Silicon
npm run build:mac -- --arch=universal # Both architectures in one app
```

Add `--zip` to create a distribution ZIP. Builds use separate architecture
directories under `release/`. Universal builds retain both architecture-specific
Koffi binaries; Koffi selects the matching one at runtime.

## Windows executables

```sh
npm run build:win              # x64
npm run build:win -- --arch=arm64
```

This writes `release/PHILSYNTH-<version>-win-<arch>-setup.exe` (installer with
Start menu shortcut and uninstaller) and `release/PHILSYNTH-<version>-win-<arch>-portable.exe`
(runs without installing). It runs on Windows, or on Linux/macOS with Wine installed
(on headless Linux: `xvfb-run -a npm run build:win`). The executables are not
code-signed, so SmartScreen asks for confirmation on first launch (More info → Run anyway).
Projects autosave to `%APPDATA%\PHILSYNTH\projects`.

For a GitHub release, upload the two `.exe` files, `PHILSYNTH.AppImage` from
`npm run build:linux`, and the zip from `npm run build:mac:zip` (macOS only).

## GitHub Pages

`.github/workflows/pages.yml` installs runtime dependencies, tests, and publishes
`index.html`, `coi-sw.js` (the cross-origin isolation service worker, at the site
root), `style.css`, `src/`, and the local MP3/Ogg encoder dependency on every
push to `main`. Electron and packaging tools are not installed for this build.
To enable it once, open
**Settings → Pages** in the repository and choose **Source: GitHub Actions**.
The app then runs at `https://floepke.github.io/MODSYNTH/`.

Without `server.mjs` the web version autosaves to browser storage only and has no
live reload. Projects still open and save as files (Chromium browsers) or downloads.
Web MIDI works because Pages is served over HTTPS.

## PHASE2CTL

**PHASE2CTL** converts the newest note's start phase into a controller value,
with the same Noteoff Action, Out Controller, Out Min/Max and Out Smooth
controls as VELOCITY2CTL. Phase 0 maps to Out Min and 0.5 to the middle.
Phase wraps at 1; notes without phase use 0. Pitch/velocity curves do not change
the captured phase. Use MULTIMIDI Phase / Random Phase to supply it.

## Module names

Module boxes grow horizontally to fit their complete names without truncation
or a maximum width, even when a name is wider than the viewport.

## App icon

The original icon in [src/icon.svg](src/icon.svg) combines a wooden synth case,
mint waveform, patch cable, knobs, and piano keys. It is used for the browser
favicon, Electron window, and Linux/macOS application bundles.
`npm run build:icon` regenerates the runtime PNG, Linux icon sizes, and macOS
ICNS using the existing Electron dependency. Both packaging commands regenerate
icons automatically. On headless Linux, run `xvfb-run -a npm run build:linux`
(or `xvfb-run -a npm run build:icon`) to provide a display for the renderer.
