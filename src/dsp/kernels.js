// Kernel registry: kind name (DspHost.create(kind)) -> kernel class. Everything imported here
// is loaded into the AudioWorkletGlobalScope, so it must not touch the DOM or main-thread APIs.
import { BusKernel, NoneKernel } from './kernel.js';
import OscKernel from '../modules/osc.dsp.js';
import OperatorKernel from '../modules/operator.dsp.js';
import FilterKernel from '../modules/filter.dsp.js';
import FormantKernel from '../modules/formant.dsp.js';
import ReverbKernel from '../modules/reverb.dsp.js';
import AmpKernel from '../modules/amp.dsp.js';
import FeedbackKernel from '../modules/feedback.dsp.js';
import DcBlockKernel from '../modules/dcblock.dsp.js';
import EqKernel from '../modules/eq.dsp.js';
import WaveshaperKernel from '../modules/waveshaper.dsp.js';
import DistortionKernel from '../modules/distortion.dsp.js';
import VibratoKernel from '../modules/vibrato.dsp.js';
import OutKernel from '../modules/out.dsp.js';
import LfoKernel from '../modules/lfo.dsp.js';
import AdsrKernel from '../modules/adsr.dsp.js';
import EnvelopeKernel from '../modules/envelope.dsp.js';
import Velocity2CtlKernel from '../modules/velocity2ctl.dsp.js';
import Phase2CtlKernel from '../modules/phase2ctl.dsp.js';
import Pitch2CtlKernel from '../modules/pitch2ctl.dsp.js';
import Sound2CtlKernel from '../modules/sound2ctl.dsp.js';
import MultiCtlKernel from '../modules/multictl.dsp.js';
import DelayKernel from '../modules/delay.dsp.js';
import EchoKernel from '../modules/echo.dsp.js';
import ModulatorKernel from '../modules/modulator.dsp.js';
import SamplerKernel from '../modules/sampler.dsp.js';
import SpectraKernel from '../modules/spectra.dsp.js';
import WavetableKernel from '../modules/wavetable.dsp.js';
import ImageSamplerKernel from '../modules/imagesampler.dsp.js';
import InputKernel from '../modules/input.dsp.js';
import CompressorKernel from '../modules/compressor.dsp.js';
import { AudioClipKernel } from '../audioeditor/playbackkernel.js';

export const KERNELS = {
    bus: BusKernel,
    none: NoneKernel,
    osc: OscKernel,
    operator: OperatorKernel,
    filter: FilterKernel,
    formant: FormantKernel,
    reverb: ReverbKernel,
    amp: AmpKernel,
    feedback: FeedbackKernel,
    dcblock: DcBlockKernel,
    eq: EqKernel,
    waveshaper: WaveshaperKernel,
    distortion: DistortionKernel,
    vibrato: VibratoKernel,
    out: OutKernel,
    lfo: LfoKernel,
    adsr: AdsrKernel,
    envelope: EnvelopeKernel,
    velocity2ctl: Velocity2CtlKernel,
    phase2ctl: Phase2CtlKernel,
    pitch2ctl: Pitch2CtlKernel,
    sound2ctl: Sound2CtlKernel,
    multictl: MultiCtlKernel,
    delay: DelayKernel,
    echo: EchoKernel,
    modulator: ModulatorKernel,
    sampler: SamplerKernel,
    spectra: SpectraKernel,
    wavetable: WavetableKernel,
    imagesampler: ImageSamplerKernel,
    input: InputKernel,
    compressor: CompressorKernel,
    audioClip: AudioClipKernel,
};
