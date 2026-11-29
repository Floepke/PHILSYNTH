// Shared size of editable points (curves, velocity, bends, envelopes, EQ), large enough that
// the arrow cursor at a point's centre leaves most of the dot visible.
export const POINT_R = 7; // px
export const POINT_ACTIVE_R = 8;
export const POINT_HIT = 11; // grab radius
// the rounding ring drawn around a point while its roundness r (0..1) is set
export const ringRadius = (r) => 22 + r * 8; // starts outside the ~20 px arrow cursor
