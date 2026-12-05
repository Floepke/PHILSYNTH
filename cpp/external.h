// External audio sources; the host fills their buffers before graph rendering.
#pragma once
#include "kernel.h"

namespace ms {

struct AudioClip : Kernel {
    enum { PARAMS };
    float samples[256] = {};
    bool live = false;
    explicit AudioClip(double rate) : Kernel(rate) {}
    float* data(int slot, int size) override { return slot == 0 && size <= 256 ? samples : nullptr; }
    int process(const float*, const float*, float* left, float* right, int n) override {
        if (!live) return 0;
        memcpy(left, samples, n * sizeof(float));
        if (right != left) memcpy(right, samples + 128, n * sizeof(float));
        return 1;
    }
};

struct Input : Kernel {
    enum { CHANNEL, GAIN, PARAMS };
    float samples[256] = {};
    double gain = 1, peak = 0, meter = -90;
    int channel = 0;
    bool live = false;
    explicit Input(double rate) : Kernel(rate) {}
    float* data(int slot, int size) override { return slot == 0 && size <= 256 ? samples : nullptr; }
    void param(int id, double v) override {
        if (id == GAIN) gain = pow(10, v / 20);
        else if (id == CHANNEL) channel = (int)clampd(toInt32(v), 0, 3);
    }
    int process(const float*, const float*, float* left, float* right, int n) override {
        peak *= pow(10, -20 * (n / sr) / 20);
        if (!live) {
            meter = peak > 1e-5 ? 20 * log10(peak) : -90;
            return 0;
        }
        double pk = 0;
        for (int i = 0; i < n; i++) {
            double l = samples[i], r = samples[128 + i];
            if (channel == 1) r = l;
            else if (channel == 2) l = r;
            else if (channel == 3) l = r = 0.5 * (l + r);
            l *= gain; r *= gain;
            left[i] = (float)l; right[i] = (float)r;
            pk = maxd(pk, maxd(fabs(l), fabs(r)));
        }
        if (pk > peak) peak = pk;
        meter = peak > 1e-5 ? maxd(-90, 20 * log10(peak)) : -90;
        return 1;
    }
};

}  // namespace ms
