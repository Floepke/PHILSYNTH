// Stereo compressor; mirrors src/modules/compressor.dsp.js.
#pragma once
#include "kernel.h"

namespace ms {

struct Compressor : Kernel {
    enum { MODE, SIDECHAIN, SC_HPF, THRESHOLD, KNEE, SLOPE, ATTACK, RELEASE, MAKEUP, MIX, PARAMS };
    double threshold = -18, slope = 0.75, knee = 6, makeup = 1, mix = 1;
    double aa, ar, env = 0, meter = 0, quiet = INFINITY;
    int mode = 0, selected = 1000000000;
    bool keyed = false, hpf = false;
    int la, cap, rmsN, dpos = 0, qh = 0, qn = 0, rpos = 0;
    double t = 0, rsum = 0, hb[5] = {}, hz[8] = {};
    float *dl, *dr;
    double *qv, *qt, *rms;

    explicit Compressor(double rate) : Kernel(rate) {
        aa = coef(10); ar = coef(150);
        la = (int)maxd(1, jsRound(5 * sr / 1000));
        cap = la + 2;
        rmsN = (int)maxd(1, jsRound(10 * sr / 1000));
        dl = (float*)calloc(la, sizeof(float));
        dr = (float*)calloc(la, sizeof(float));
        qv = (double*)calloc(cap, sizeof(double));
        qt = (double*)calloc(cap, sizeof(double));
        rms = (double*)calloc(rmsN, sizeof(double));
    }
    ~Compressor() override { free(dl); free(dr); free(qv); free(qt); free(rms); }
    bool valid() const { return dl && dr && qv && qt && rms; }
    double coef(double ms) const { return ms > 0 ? exp(-1000 / (ms * sr)) : 0; }
    int carrier() const override { return selected; }

    void reset(bool all = true) {
        memset(dl, 0, la * sizeof(float)); memset(dr, 0, la * sizeof(float));
        qh = qn = 0;
        memset(rms, 0, rmsN * sizeof(double)); rsum = 0;
        if (all) { memset(hz, 0, sizeof hz); env = meter = 0; }
    }
    void panic() override { reset(); quiet = INFINITY; }

    void param(int id, double v) override {
        switch (id) {
            case THRESHOLD: threshold = v; break;
            case SLOPE: slope = clampd(v, 0, 1); break;
            case KNEE: knee = maxd(0, v); break;
            case ATTACK: aa = coef(v); break;
            case RELEASE: ar = coef(v); break;
            case MAKEUP: makeup = pow(10, v / 20); break;
            case MIX: mix = clampd(v / 100, 0, 1); break;
            case MODE: {
                int m = (int)clampd(toInt32(v), 0, 2);
                if (m != mode) { mode = m; reset(false); }
                break;
            }
            case SIDECHAIN: {
                int k = (int)maxd(0, toInt32(v));
                keyed = k > 0; selected = keyed ? k - 1 : 1000000000;
                break;
            }
            case SC_HPF: {
                hpf = v > 20.5;
                if (!hpf) break;
                double w = 2 * PI * mind(v, sr * 0.45) / sr;
                double cs = cos(w), al = sin(w) / (2 * 0.7071067811865476), a0 = 1 + al;
                hb[0] = (1 + cs) / 2 / a0; hb[1] = -(1 + cs) / a0;
                hb[2] = hb[0]; hb[3] = (-2 * cs) / a0; hb[4] = (1 - al) / a0;
                break;
            }
        }
    }

    double hold(double gr) {
        while (qn && qv[(qh + qn - 1) % cap] <= gr) qn--;
        int i = (qh + qn) % cap;
        qv[i] = gr; qt[i] = t; qn++;
        while (qt[qh] <= t - cap + 1) { qh = (qh + 1) % cap; qn--; }
        return qv[qh];
    }
    double filter(double x, int ch) {
        int o = ch * 4;
        double y = hb[0] * x + hb[1] * hz[o] + hb[2] * hz[o + 1] - hb[3] * hz[o + 2] - hb[4] * hz[o + 3];
        hz[o + 1] = hz[o]; hz[o] = x; hz[o + 3] = hz[o + 2]; hz[o + 2] = y;
        return y;
    }

    int process(const float* inL, const float* inR, float* outL, float* outR, int n) override {
        return processModulated(nullptr, nullptr, inL, inR, outL, outR, n);
    }
    int processModulated(const float* keyL, const float* keyR, const float* inL, const float* inR,
                         float* outL, float* outR, int n) override {
        if (!keyed) { keyL = inL; keyR = inR; }
        bool hasAudio = inL, hasKey = keyL, look = mode == 0;
        int drain = look ? la : 0;
        if (hasAudio || hasKey) quiet = 0;
        else if (quiet > drain + n && env < 1e-3) {
            if (env || meter) reset();
            return 0;
        }
        if (inL && !inR) inR = inL;
        if (keyL && !keyR) keyR = keyL;
        double e = env, maxGr = 0, dry = 1 - mix;
        for (int i = 0; i < n; i++, t++) {
            double kl = keyL ? keyL[i] : 0, kr = keyR ? keyR[i] : 0;
            if (hpf) { kl = filter(kl, 0); kr = filter(kr, 1); }
            double level;
            if (mode == 1) {
                double sq = 0.5 * (kl * kl + kr * kr);
                rsum += sq - rms[rpos]; rms[rpos] = sq;
                if (++rpos == rmsN) rpos = 0;
                double ms = rsum > 0 ? rsum / rmsN : 0;
                level = ms > 1e-20 ? 10 * log10(ms) : -200;
            } else {
                double pk = maxd(fabs(kl), fabs(kr));
                level = pk > 1e-10 ? 20 * log10(pk) : -200;
            }
            double over = level - threshold, gr;
            if (knee > 0 && 2 * fabs(over) <= knee) {
                double x = over + knee / 2;
                gr = slope * x * x / (2 * knee);
            } else gr = over > 0 ? slope * over : 0;
            if (look) gr = hold(gr);
            e = gr > e ? gr + aa * (e - gr) : gr + ar * (e - gr);
            if (e > maxGr) maxGr = e;
            double gain = pow(10, -e / 20) * makeup * mix + dry;
            double l = inL ? inL[i] : 0, r = inR ? inR[i] : 0;
            if (look) {
                double oldL = dl[dpos], oldR = dr[dpos];
                dl[dpos] = (float)l; dr[dpos] = (float)r;
                if (++dpos == la) dpos = 0;
                l = oldL; r = oldR;
            }
            outL[i] = (float)(l * gain); outR[i] = (float)(r * gain);
        }
        if (mode == 1 && fmod(t, 65536) < n) {
            double s = 0;
            for (int i = 0; i < rmsN; i++) s += rms[i];
            rsum = s;
        }
        env = e < 1e-6 ? 0 : e; meter = maxGr;
        if (!hasAudio) quiet += n;
        return hasAudio || quiet <= drain;
    }
};

}  // namespace ms
