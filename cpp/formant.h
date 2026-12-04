// FORMANT: twin of src/modules/formant.dsp.js and its vowel mapping.
#pragma once
#include "kernel.h"
#include "svf.h"

namespace ms {

struct Formant : Kernel {
    enum { X, Y, FOCUS, CHARACTER, SHIFT, BANDWIDTH, DRIVE, GLIDE, MIX, LEVEL, PARAMS };
    double p[PARAMS] = {0, 0, 4, 0.35, 0, 1, 0, 30, 1, 0};
    double points[5][2], target[15] = {}, coeff[15] = {};
    Svf filters[2][5];
    double sDrive = 1, sMix = 1, sLevel = 1, smooth;
    bool ready = false, dirty = true;
    int quiet = 0;

    explicit Formant(double sampleRate) : Kernel(sampleRate) {
        smooth = 1 - exp(-1 / (0.004 * sr));
        for (int i = 0; i < 5; i++) {
            const double angle = PI / 2 - i * PI * 2 / 5;
            points[i][0] = cos(angle);
            points[i][1] = sin(angle);
        }
    }

    void param(int id, double value) override {
        if (id < 0 || id >= PARAMS) return;
        p[id] = value;
        dirty = true;
    }

    void point(int i, double x, double y) {
        if (i < 0 || i >= 5) return;
        points[i][0] = x;
        points[i][1] = y;
        dirty = true;
    }

    void panic() override {
        for (auto& channel : filters) for (auto& st : channel) st.ic1 = st.ic2 = 0;
        ready = false;
        quiet = 0;
    }

    void update() {
        static const double voices[2][5][5][3] = {
            {
                {{600, 0, 60}, {1040, -7, 70}, {2250, -9, 110}, {2450, -9, 120}, {2750, -20, 130}},
                {{400, 0, 40}, {1620, -12, 80}, {2400, -9, 100}, {2800, -12, 120}, {3100, -18, 120}},
                {{250, 0, 60}, {1750, -30, 90}, {2600, -16, 100}, {3050, -22, 120}, {3340, -28, 120}},
                {{400, 0, 40}, {750, -11, 80}, {2400, -21, 100}, {2600, -20, 120}, {2900, -40, 120}},
                {{350, 0, 40}, {600, -20, 60}, {2400, -32, 100}, {2675, -28, 120}, {2950, -36, 120}},
            },
            {
                {{800, 0, 80}, {1150, -6, 90}, {2900, -32, 120}, {3900, -20, 130}, {4950, -50, 140}},
                {{350, 0, 60}, {2000, -20, 100}, {2800, -15, 120}, {3600, -40, 150}, {4950, -56, 200}},
                {{270, 0, 60}, {2140, -12, 90}, {2950, -26, 100}, {3900, -26, 120}, {4950, -44, 120}},
                {{450, 0, 40}, {800, -11, 80}, {2830, -22, 100}, {3800, -22, 120}, {4950, -50, 120}},
                {{325, 0, 50}, {700, -16, 60}, {2700, -35, 170}, {3800, -40, 180}, {4950, -60, 200}},
            },
        };
        const double r = maxd(1, hypot(p[X], p[Y]));
        const double x = p[X] / r, y = p[Y] / r;
        double weights[5], nearest = INFINITY;
        for (int i = 0; i < 5; i++) {
            const double dx = points[i][0] - x, dy = points[i][1] - y;
            weights[i] = dx * dx + dy * dy;
            nearest = mind(nearest, weights[i]);
        }
        double sum = 0;
        for (double& w : weights) {
            w = pow((nearest + 0.000625) / (w + 0.000625), p[FOCUS] / 2);
            sum += w;
        }
        for (double& w : weights) w /= sum;
        const double ratio = pow(2, p[SHIFT] / 12);
        for (int b = 0; b < 5; b++) {
            double logF = 0, db = 0, logBw = 0;
            for (int v = 0; v < 5; v++) {
                const double* a = voices[0][v][b];
                const double* z = voices[1][v][b];
                const double w = weights[v], character = p[CHARACTER];
                logF += w * (log(a[0]) * (1 - character) + log(z[0]) * character);
                db += w * (a[1] * (1 - character) + z[1] * character);
                logBw += w * (log(a[2]) * (1 - character) + log(z[2]) * character);
            }
            const double freq = exp(logF) * ratio;
            const double bandwidth = exp(logBw) * ratio * p[BANDWIDTH];
            const int j = b * 3;
            target[j] = tan(PI * maxd(20, mind(sr * 0.45, freq)) / sr);
            target[j + 1] = bandwidth / freq;
            target[j + 2] = pow(10, db / 20);
        }
        dirty = false;
    }

    int process(const float* inL, const float* inR, float* outL, float* outR, int n) override {
        const bool silent = !inL;
        if (silent && !ready) return 0;
        if (dirty) update();
        const double drive = pow(10, p[DRIVE] / 20), level = pow(10, p[LEVEL] / 20);
        if (!ready) {
            memcpy(coeff, target, sizeof coeff);
            sDrive = drive;
            sMix = p[MIX];
            sLevel = level;
            ready = true;
        }
        const double glide = 1 - exp(-1 / (maxd(0.004, p[GLIDE] / 1000) * sr));
        const float* in[2] = {inL, inR ? inR : inL};
        float* out[2] = {outL, outR};
        for (int i = 0; i < n; i++) {
            for (int j = 0; j < 15; j++) coeff[j] += (target[j] - coeff[j]) * glide;
            sDrive += (drive - sDrive) * smooth;
            sMix += (p[MIX] - sMix) * smooth;
            sLevel += (level - sLevel) * smooth;
            double peak = 0;
            for (int ch = 0; ch < 2; ch++) {
                const double dry = silent ? 0 : in[ch][i];
                const double amount = mind(1, (sDrive - 1) / 3);
                const double x = dry + amount * (tanh(dry * sDrive) - dry);
                double wet = 0;
                for (int b = 0; b < 5; b++) {
                    const int j = b * 3;
                    const double g = coeff[j], k = coeff[j + 1];
                    const double a1 = 1 / (1 + g * (g + k));
                    Svf& st = filters[ch][b];
                    st.tick(x + 1e-24, a1, g * a1, g * g * a1);
                    wet += k * st.band * coeff[j + 2];
                    peak = maxd(peak, maxd(fabs(st.ic1), fabs(st.ic2)));
                }
                out[ch][i] = (float)((dry + (wet * 2.5 - dry) * sMix) * sLevel);
            }
            quiet = silent && peak < 1e-7 ? quiet + 1 : 0;
        }
        if (silent && quiet >= 1024) {
            panic();
            memset(outL, 0, n * sizeof(float));
            if (outR != outL) memset(outR, 0, n * sizeof(float));
            return 0;
        }
        return 1;
    }
};

}  // namespace ms
