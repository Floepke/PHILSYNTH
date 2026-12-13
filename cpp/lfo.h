// LFO control and audio modes; mirrors src/modules/lfo.dsp.js.
#pragma once
#include "kernel.h"

namespace ms {

struct Lfo : Kernel {
    enum { WAVE, UNIT, FREQ, PHASE, AMP, OUT_MIN, OUT_MAX, OUT_SMOOTH, ENABLED, MODE, DUTY, PARAMS };
    double freq = 1, bpm = 120, rate = 1, pitch = NAN, phase = 0, startPhase = 0, duty = 0.5;
    double amp = 100, outMin = 0, outMax = 100, outSmooth = 0, alpha = 1, audioValue = NAN;
    double from = 0.5, to, value = 0, meter = 0;
    int unit = 0, mode = 0, wave = 0;
    bool enabled = true, ran = false;
    Rng rng;

    Lfo(double sr, uint32_t seed) : Kernel(sr), rng(seed) { to = rng.next(); }
    double at() const {
        switch (wave) {
            case 1: return phase < 0.5 ? phase * 2 : 2 - phase * 2;
            case 2: return phase;
            case 3: return phase < duty ? 1 : 0;
            case 4: return from + (to - from) * (phase * phase * (3 - 2 * phase));
            case 5: return to;
            case 6: return from + (to - from) * phase;
            case 7: return 1 - phase;
            default: return 0.5 - 0.5 * cos(2 * PI * phase);
        }
    }
    void updateRate() {
        if (!unit) rate = freq;
        else if (unit == 4) rate = isnan(pitch) ? 0 : 440 * pow(2, (pitch - 69) / 12);
        else {
            static const double periods[] = {64,48,32,24,16,12,8,6,4,3,2,1.5,1,0.75,2.0/3,0.5,1.0/3,0.25};
            const double want = log(1 / freq);
            double best = periods[0];
            for (double p : periods) if (fabs(log(p) - want) < fabs(log(best) - want)) best = p;
            const double beats[] = {0, 1, 0.5, 0.25};
            rate = unit >= 1 && unit <= 3 ? bpm / (60 * beats[unit] * best) : NAN;
        }
    }
    void restart(double offset) {
        double p = startPhase + (isfinite(offset) ? offset : 0);
        phase = p - floor(p);
        value = enabled ? at() : NAN;
    }
    void panic() override { restart(0); }
    void tempo(double v) override { bpm = v; updateRate(); }
    void param(int id, double v) override {
        switch (id) {
            case ENABLED: enabled = v >= 0.5; value = enabled ? at() : NAN; break;
            case MODE: {
                int m = (int)clampd(jsRound(v), 0, 2);
                if (!mode && m) audioValue = NAN;
                mode = m; break;
            }
            case FREQ: freq = v; updateRate(); break;
            case UNIT: unit = toInt32(v); updateRate(); break;
            case WAVE: {
                int w = toInt32(v);
                if (w >= 4 && w <= 6 && wave != w) from = to = at();
                wave = w; break;
            }
            case AMP: amp = isnan(v) ? 0 : v; break;
            case DUTY: duty = clampd((isnan(v) ? 0 : v) / 100, 0, 1); break;
            case OUT_MIN: outMin = isnan(v) ? 0 : v; break;
            case OUT_MAX: outMax = isnan(v) ? 0 : v; break;
            case OUT_SMOOTH:
                outSmooth = maxd(0, isnan(v) ? 0 : v);
                alpha = outSmooth ? -expm1(-1000 / (sr * outSmooth)) : 1;
                break;
            case PHASE:
                startPhase = isnan(v) ? 0 : v - floor(v);
                if (!ran) restart(0);
                break;
        }
    }
    double smoothAt(double w) const {
        if (w > 0 && wave == 3) {
            if (duty <= 0 || duty >= 1) return duty >= 1 ? 1 : 0;
            double d = phase < duty ? mind(phase, duty - phase) : -mind(phase - duty, 1 - phase);
            return clampd(0.5 + d / w, 0, 1);
        }
        if (w > 0 && (wave == 2 || wave == 7)) {
            double u = phase < 0.5 ? phase : phase - 1;
            if (fabs(u) < w / 2) {
                double v = 1 - w / 2 + ((u + w / 2) / w) * (w - 1);
                return wave == 7 ? 1 - v : v;
            }
        }
        return at();
    }
    void advance(int n) {
        if (!enabled) return;
        phase += rate * n / sr;
        if (phase >= 1) { from = to; to = rng.next(); }
        phase -= floor(phase);
    }
    int process(const float* inL, const float* inR, float* outL, float* outR, int n) override {
        ran = true;
        double v = at();
        value = enabled ? v : NAN;
        meter = outMin + (outMax - outMin) * (0.5 + (v - 0.5) * (amp / 100));
        if (!mode || !inL) {
            if (mode && enabled) audioValue = NAN;
            advance(n);
            return 0;
        }
        if (!inR) inR = inL;
        if (!enabled) {
            memcpy(outL, inL, n * sizeof(float));
            if (outR != outL) memcpy(outR, inR, n * sizeof(float));
            return 1;
        }
        double depth = amp / 100;
        double span = ((outMax - outMin) / 100) * depth;
        double lo = outMin / 100 + ((outMax - outMin) / 100) * 0.5 * (1 - depth);
        double w = mind(wave == 3 ? 0.25 : 0.5, 0.001 * rate);
        double current = audioValue;
        for (int i = 0; i < n; i++) {
            double target = lo + span * smoothAt(w);
            current = isnan(current) || alpha == 1 ? target : current + (target - current) * alpha;
            if (mode == 2) {
                double pan = clampd(current, 0, 1);
                outL[i] = (float)(inL[i] * mind(1, 2 * (1 - pan)));
                outR[i] = (float)(inR[i] * mind(1, 2 * pan));
            } else {
                outL[i] = (float)(inL[i] * current);
                outR[i] = (float)(inR[i] * current);
            }
            advance(1);
        }
        audioValue = current;
        return 1;
    }
};

}  // namespace ms
