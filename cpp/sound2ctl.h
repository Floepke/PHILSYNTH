// Audio-to-control conversion; mirrors src/modules/sound2ctl.dsp.js.
#pragma once
#include "kernel.h"

namespace ms {

struct Sound2Ctl : Kernel {
    enum { RATE, SMOOTH, PARAMS };
    double value = 0.5, rate = 48000, smooth = 0, phase = 1;
    double target = 0.5, step = 0, left = 0;

    explicit Sound2Ctl(double sampleRate) : Kernel(sampleRate) {}

    void param(int id, double v) override {
        if (id == RATE) rate = maxd(0.001, v == v ? v : 0);
        else if (id == SMOOTH) smooth = clampd(v == v ? v : 0, 0, 100);
    }

    int process(const float* inL, const float* inR, float*, float*, int n) override {
        const double inc = rate / sr;
        int at = -1;
        for (int i = 0; i < n; i++) {
            if (phase >= 1) { phase -= floor(phase); at = i; }
            phase += inc;
        }
        if (at >= 0) {
            const double voltage = inL ? 0.5 * (double(inL[at]) + (inR ? double(inR[at]) : double(inL[at]))) : 0;
            target = (clampd(voltage, -1, 1) + 1) * 0.5;
            const double blocks = (smooth / 100) * (sr / rate) / 128;
            if (blocks > 1) { step = (target - value) / blocks; left = ceil(blocks); }
            else left = 0;
        }
        if (left > 0) value = --left == 0 ? target : value + step;
        else value = target;
        return 0;
    }
};

}  // namespace ms
