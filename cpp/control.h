// Control-rate note values; see the JavaScript control kernels.
#pragma once
#include "kernel.h"

namespace ms {

struct NoteControl : Kernel {
    enum { NOTE_OFF_ACTION, PARAMS };
    double value = NAN;
    int action = 0;
    explicit NoteControl(double rate) : Kernel(rate) {}
    void param(int id, double v) override {
        if (isnan(v)) v = 0;
        if (id == NOTE_OFF_ACTION) action = (int)clampd(jsRound(v), 0, 2);
    }
    void set(double v) { value = v; }
    void release() {
        if (action == 1) set(0);
        else if (action == 2) set(1);
    }
    int process(const float*, const float*, float*, float*, int) override {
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
