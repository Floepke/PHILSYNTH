// Audio-to-control conversion; mirrors src/modules/sound2ctl.dsp.js.
#pragma once
#include "kernel.h"

namespace ms {

struct Sound2Ctl : Kernel {
    enum { RATE, PARAMS };
    double value = 0.5, rate = 48000, phase = 1;

    explicit Sound2Ctl(double sampleRate) : Kernel(sampleRate) {}

    void param(int id, double v) override {
        if (id == RATE) rate = maxd(0.001, v == v ? v : 0);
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
            value = (clampd(voltage, -1, 1) + 1) * 0.5;
        }
        return 0;
    }
};

}  // namespace ms
