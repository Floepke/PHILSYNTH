// Control-rate ADSR and drawn envelopes; mirrors the JavaScript kernels.
#pragma once
#include "kernel.h"

namespace ms {

struct AdsrControl : Kernel {
    enum { TRIGGER, ATTACK, DECAY, SUSTAIN, RELEASE, ATK_CURVE, DEC_CURVE, REL_CURVE, VELOCITY, PARAMS };
    enum { IDLE, ATTACKING, DECAYING, SUSTAINING, RELEASING };
    double attack = 0.01, decay = 0.3, sustain = 0.5, release = 0.5;
    double atkCurve = 0, decCurve = 0, relCurve = 0, velAmount = 0;
    double level = 0, value = 0, peak = 1, relFrom = 0, decFrom = 1, u = 0;
    int stage = IDLE;
    bool legato = false;
    explicit AdsrControl(double rate) : Kernel(rate) {}
    void param(int id, double v) override {
        switch (id) {
            case TRIGGER: legato = v >= 0.5; break;
            case ATTACK: attack = v; break;
            case DECAY: decay = v; break;
            case SUSTAIN: sustain = v / 100; break;
            case RELEASE: release = v; break;
            case ATK_CURVE: atkCurve = v; break;
            case DEC_CURVE: decCurve = v; break;
            case REL_CURVE: relCurve = v; break;
            case VELOCITY: velAmount = v / 100; break;
        }
    }
    static double k(double amount, double maximum) { return clampd(isnan(amount) ? 0 : amount, -100, 100) / 100 * maximum; }
    static double at(double u, double k) { return fabs(k) < 1e-9 ? u : (1 - exp(-k * u)) / (1 - exp(-k)); }
    static double inverse(double y, double k) {
        double c = clampd(y, 0, 1);
        return fabs(k) < 1e-9 ? c : clampd(-log(1 - c * (1 - exp(-k))) / k, 0, 1);
    }
    void gate(bool on, double p) {
        if (on) { peak = p; stage = ATTACKING; u = inverse(level / peak, k(atkCurve, log(3))); }
        else if (stage != IDLE) { stage = RELEASING; relFrom = level; u = 0; }
    }
    void noteOn(bool first, double velocity) {
        double vel = clampd(velocity, 0, 1);
        if (first || !legato) gate(true, 1 - velAmount * (1 - vel));
    }
    void panic() override { stage = IDLE; level = value = 0; }
    int process(const float*, const float*, float*, float*, int n) override {
        double dt = n / sr, sus = sustain * peak;
        switch (stage) {
            case ATTACKING:
                if (level >= peak) { stage = DECAYING; decFrom = level; u = 0; break; }
                u += dt / maxd(attack, 1e-4);
                if (u >= 1) { level = peak; stage = DECAYING; decFrom = level; u = 0; }
                else level = peak * at(u, k(atkCurve, log(3)));
                break;
            case DECAYING:
                u += dt / maxd(decay, 1e-4);
                if (u >= 1 || decFrom <= sus) { level = sus; stage = SUSTAINING; }
                else level = decFrom + (sus - decFrom) * at(u, k(decCurve, log(1000)));
                break;
            case SUSTAINING: level = sus; break;
            case RELEASING:
                u += dt / maxd(release, 1e-4);
                if (u >= 1) { level = 0; stage = IDLE; }
                else level = relFrom * (1 - at(u, k(relCurve, log(1000))));
                break;
        }
        value = level;
        return 0;
    }
};

struct DrawnEnvelope : Kernel {
    enum { MODE, LENGTH, PARAMS };
    float table[1024] = {};
    double length = 1, pos = 0, value = NAN, meter = -1;
    int mode = 0, dir = 1;
    bool running = false, held = false;
    explicit DrawnEnvelope(double rate) : Kernel(rate) {}
    float* data(int slot, int size) override { return slot == 0 && size <= 1024 ? table : nullptr; }
    void stop() { running = false; value = NAN; meter = -1; }
    void panic() override { held = false; stop(); pos = 0; dir = 1; }
    void param(int id, double v) override {
        if (id == LENGTH) length = maxd(0, v) / 1000;
        else if (id == MODE) {
            mode = (int)clampd(jsRound(v), 0, 2);
            if (mode && running && !held) stop();
        }
    }
    void start(double phase) {
        double p = isfinite(phase) ? phase : 0;
        pos = p - floor(p); dir = 1; running = true;
    }
    double at(double u) const {
        double f = clampd(u, 0, 1) * 1023;
        int i = (int)mind((int)f, 1022);
        double a = table[i], b = table[i + 1];
        return a + (b - a) * (f - i);
    }
    int process(const float*, const float*, float*, float*, int n) override {
        if (!running) { value = NAN; return 0; }
        if (!mode) {
            if (length <= 0) pos = 1;
            value = at(pos);
            if (pos >= 1) running = false;
            else pos = mind(1, pos + n / (sr * length));
        } else {
            if (length <= 0) { pos = 1; dir = 1; }
            value = at(pos);
            if (length > 0) {
                double p = pos + dir * n / (sr * length);
                if (mode == 1) p -= floor(p);
                else {
                    for (int j = 0; j < 64 && (p > 1 || p < 0); j++) {
                        if (p > 1) { p = 2 - p; dir = -1; }
                        else { p = -p; dir = 1; }
                    }
                    p = clampd(p, 0, 1);
                }
                pos = p;
            }
        }
        meter = running ? pos : -1;
        return 0;
    }
};

}  // namespace ms
