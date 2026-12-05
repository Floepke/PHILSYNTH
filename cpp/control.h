// Control-rate value and note glides; see the JavaScript control kernels.
#pragma once
#include "kernel.h"

namespace ms {

struct NoteControl : Kernel {
    enum { NOTE_OFF_ACTION, SMOOTH, PARAMS };
    double value = NAN, target = NAN, step = 0, left = 0, smooth = 0;
    int action = 0;
    explicit NoteControl(double rate) : Kernel(rate) {}
    void param(int id, double v) override {
        if (isnan(v)) v = 0;
        if (id == NOTE_OFF_ACTION) action = (int)clampd(jsRound(v), 0, 2);
        else if (id == SMOOTH) smooth = clampd(v, 0, 5000);
    }
    void set(double v) {
        target = v;
        double blocks = (smooth / 1000) * sr / 128;
        if (isnan(value) || blocks <= 1) { value = v; left = 0; }
        else { step = (v - value) / blocks; left = ceil(blocks); }
    }
    void release() {
        if (action == 1) set(0);
        else if (action == 2) set(1);
    }
    int process(const float*, const float*, float*, float*, int) override {
        if (left > 0) value = --left == 0 ? target : value + step;
        return 0;
    }
};

struct MultiControl : Kernel {
    enum { VALUE, PARAMS };
    double value = 0.5;
    explicit MultiControl(double rate) : Kernel(rate) {}
    void param(int id, double v) override {
        if (id == VALUE) value = clampd((isnan(v) ? 0 : v) / 100, 0, 1);
    }
    int process(const float*, const float*, float*, float*, int) override { return 0; }
};

}  // namespace ms
