// Shared curved ADSR and voice handling: twin of PolyKernel and curve helpers in poly.dsp.js.
#pragma once
#include "kernel.h"

namespace ms {

inline double sampleCubic(double a, double b, double c, double d, double f) {
    return ((0.5 * (-a + 3 * b - 3 * c + d) * f + a - 2.5 * b + 2 * c - 0.5 * d) * f
        + 0.5 * (c - a)) * f + b;
}

inline double sampleAt(const float* data, int size, int i) {
    return i >= 0 && i < size ? data[i] : 0;
}

inline double sampleRead(const float* data, int size, double x, int mode, bool wrap) {
    if (mode == 0) {
        const int i = (int)jsRound(x);
        return wrap ? data[i >= size ? i - size : i] : sampleAt(data, size, i);
    }
    const int i = (int)floor(x);
    const double f = x - i;
    const int i1 = i + 1 >= size ? i + 1 - size : i + 1;
    const double b = wrap ? data[i] : sampleAt(data, size, i);
    const double c = wrap ? data[i1] : sampleAt(data, size, i + 1);
    if (mode == 1) return b + (c - b) * f;
    const double a = wrap ? data[i ? i - 1 : size - 1] : sampleAt(data, size, i - 1);
    const double d = wrap ? data[i1 + 1 >= size ? i1 + 1 - size : i1 + 1] : sampleAt(data, size, i + 2);
    return sampleCubic(a, b, c, d, f);
}

struct SampleBank {
    int size;
    int refs = 1;
    bool stereo;
    float* samples;
    SampleBank(int n, bool two) : size(n), stereo(two) {
        samples = (float*)calloc((size_t)n * (two ? 2 : 1), sizeof(float));
    }
    ~SampleBank() { free(samples); }
    void retain() { refs++; }
    void release() { if (!--refs) delete this; }
    const float* right() const { return stereo ? samples + size : samples; }
};

struct SamplePoly : Kernel {
    struct Voice {
        int stage = 0, dir = 0;
        double id = 0, level = 0, age = 0, u = 0, e = 1, l0 = 0;
        double pitch = 0, vel = 0, pitchT = 0, velT = 0, pos = 0, step = 0;
    };
    struct Stage { double inc, k, m, norm; };
    struct Env { Stage A, D, R; double sus, k; };
    Voice voices[32];
    int poly = 8;
    double clock = 0, attack = 0.005, decay = 0.2, sustain = 1, release = 0.3, gain = 0.5;
    double atkCurve = 0, decCurve = 0, relCurve = 0;
    explicit SamplePoly(double sr) : Kernel(sr) {}
    void polyphony(double value) {
        poly = (int)clampd(toInt32(value), 1, 32);
        for (int i = poly; i < 32; i++) voices[i].stage = 0;
    }
    virtual void start(Voice&, double) = 0;
    void note(int type, double id, double pitch, double vel, double phase) override {
        if (type == ALL_OFF) { for (auto& v : voices) v.stage = 0; return; }
        Voice* v = nullptr;
        for (int i = 0; i < poly; i++) if (voices[i].stage && voices[i].id == id) { v = &voices[i]; break; }
        if (type == NOTE_MOD) { if (v) { v->pitchT = pitch; v->velT = vel; } return; }
        if (type == NOTE_OFF) {
            if (v && v->stage != 4) {
                v->stage = v->level > 0 ? 4 : 0;
                v->l0 = v->level; v->u = 0; v->e = 1;
            }
            return;
        }
        if (type != NOTE_ON) return;
        if (!v) for (int i = 0; i < poly; i++) if (!voices[i].stage) { v = &voices[i]; break; }
        if (!v) {
            v = &voices[0];
            for (int i = 1; i < poly; i++) if (voices[i].age < v->age) v = &voices[i];
        }
        v->id = id; v->pitch = v->pitchT = pitch; v->vel = v->velT = vel;
        v->level = 0; v->u = 0; v->e = 1; v->stage = 1; v->age = ++clock;
        start(*v, phase);
    }
    void panic() override { for (auto& v : voices) { v.stage = 0; v.level = 0; } }
    bool hasNote(double id) const override {
        for (int i = 0; i < poly; i++) if (voices[i].stage && voices[i].id == id) return true;
        return false;
    }
    Stage curveStage(double seconds, double amount, double kmax) const {
        const double inc = 1 / (maxd(seconds, 0.001) * sr);
        const double k = (amount == amount ? clampd(amount, -100, 100) : 0) / 100 * kmax;
        if (fabs(k) < 1e-9) return {inc, 0, 1, 1};
        return {inc, k, exp(-k * inc), 1 / (1 - exp(-k))};
    }
    Env envelope(int n) const {
        return {curveStage(attack, atkCurve, 1.0986122886681098),
            curveStage(decay, decCurve, 6.907755278982137),
            curveStage(release, relCurve, 6.907755278982137),
            sustain, 1 - exp(-n / (0.006 * sr))};
    }
    static void curveBlock(Voice& v, const Env& e) {
        const Stage* st = v.stage == 1 ? &e.A : v.stage == 2 ? &e.D : v.stage == 4 ? &e.R : nullptr;
        if (st) v.e = st->k ? exp(-st->k * v.u) : 1;
    }
    static double glide(Voice& v, double k, int n) {
        if (v.pitch != v.pitchT) v.pitch = fabs(v.pitchT - v.pitch) < 1e-5 ? v.pitchT : v.pitch + (v.pitchT - v.pitch) * k;
        const double vel = v.vel;
        if (v.vel != v.velT) v.vel = fabs(v.velT - v.vel) < 1e-6 ? v.velT : v.vel + (v.velT - v.vel) * k;
        return (v.vel - vel) / n;
    }
    static double tick(Voice& v, const Env& e) {
        switch (v.stage) {
            case 1:
                v.u += e.A.inc;
                if (v.u >= 1) { v.level = 1; v.stage = 2; v.u = 0; v.e = 1; }
                else { v.e *= e.A.m; v.level = e.A.k ? (1 - v.e) * e.A.norm : v.u; }
                break;
            case 2:
                v.u += e.D.inc;
                if (v.u >= 1) { v.level = e.sus; v.stage = 3; }
                else { v.e *= e.D.m; v.level = 1 + (e.sus - 1) * (e.D.k ? (1 - v.e) * e.D.norm : v.u); }
                break;
            case 3: v.level = e.sus; break;
            case 4:
                v.u += e.R.inc;
                if (v.u >= 1) { v.level = 0; v.stage = 0; }
                else { v.e *= e.R.m; v.level = v.l0 * (1 - (e.R.k ? (1 - v.e) * e.R.norm : v.u)); }
                break;
        }
        return v.level;
    }
};

} // namespace ms
