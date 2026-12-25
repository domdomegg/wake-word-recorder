// The okay_nabu network (nabu_net.py) with hand-written gradients, as WebAssembly SIMD. Checked against TensorFlow by ../test/check_train.js.
// Build: build.sh. Layout of the parameter block P (floats), all trainable values first, then the batch-norm averages:
//   conv1[200x64], 6x{gamma[64],beta[64]}, depthwise kernels, depthwise biases, 5x pointwise[64x64], dense[64], bias[1], 6x{mean[64],var[64]}
#include <stdint.h>
#include <wasm_simd128.h>
#define EXPORT(n) __attribute__((export_name(#n)))
#define C 64
#define MEL 40
#define K0 5
#define STRIDE 3
#define EPS 1e-3f
typedef float f32; typedef double f64;
#define sqrtf_(x) __builtin_sqrtf(x)
extern unsigned char __heap_base; static uintptr_t top = 0;
EXPORT(alloc) void *alloc(uint32_t n) { if (!top) top = (uintptr_t)&__heap_base; top = (top + 63) & ~63u; void *p = (void *)top; top += n; uint32_t have = __builtin_wasm_memory_size(0) << 16; if (top > have && __builtin_wasm_memory_grow(0, (top - have + 65535) >> 16) == (unsigned long)-1) return 0; return p; }
EXPORT(mark) uint32_t mark(void) { return top; } EXPORT(release) void release(uint32_t m) { top = m; }
void *memset(void *d, int c, unsigned long n) { char *p = d; while (n--) *p++ = c; return d; } void *memcpy(void *d, const void *s, unsigned long n) { char *p = d; const char *q = s; while (n--) *p++ = *q++; return d; }
static void zero(f32 *p, int n) { for (int i = 0; i < n; i++) p[i] = 0; }

static const int KS[5][2] = {{3, 0}, {5, 9}, {7, 13}, {9, 15}, {17, 0}};
#define NTRAIN 37569
#define NALL (NTRAIN + 768)
static f32 *P, *G, *M, *V; static int offBN[6], offDW[5][2], offDB[5][2], offPW[5], offD, offB, offAvg;
EXPORT(init) f32 *init(void) {
  P = alloc(NALL * 4); G = alloc(NTRAIN * 4); M = alloc(NTRAIN * 4); V = alloc(NTRAIN * 4); if (!V) return 0; zero(M, NTRAIN); zero(V, NTRAIN);
  int o = 200 * C; for (int i = 0; i < 6; i++) { offBN[i] = o; o += 2 * C; }
  for (int i = 0; i < 5; i++) for (int g = 0; g < 2; g++) if (KS[i][g]) { offDW[i][g] = o; o += KS[i][g] * (KS[i][1] ? 32 : 64); }
  for (int i = 0; i < 5; i++) for (int g = 0; g < 2; g++) if (KS[i][g]) { offDB[i][g] = o; o += KS[i][1] ? 32 : 64; }
  for (int i = 0; i < 5; i++) { offPW[i] = o; o += C * C; } offD = o; o += C; offB = o; o += 1; offAvg = o; return o == NTRAIN ? P : 0;
}
EXPORT(grads) f32 *grads(void) { return G; } EXPORT(moments) f32 *moments(int second) { return second ? V : M; } EXPORT(nall) int nall(void) { return NALL; } EXPORT(ntrain) int ntrain(void) { return NTRAIN; }
EXPORT(reset) void reset(void) { zero(M, NTRAIN); zero(V, NTRAIN); }

// y[64] (+)= sum_k x[k*sx] * W[k][64]; the only hot loop, 32 floats at a time so it fits in registers
static inline void mv(const f32 *x, int sx, int p, const f32 *W, f32 *y, int add) {
  for (int h = 0; h < C; h += 32) {
    v128_t a[8]; for (int j = 0; j < 8; j++) a[j] = add ? wasm_v128_load(y + h + 4 * j) : wasm_f32x4_splat(0);
    const f32 *w = W + h; const f32 *q = x;
    for (int k = 0; k < p; k++, w += C, q += sx) { v128_t v = wasm_v128_load32_splat(q);
      a[0] = wasm_f32x4_add(a[0], wasm_f32x4_mul(v, wasm_v128_load(w))); a[1] = wasm_f32x4_add(a[1], wasm_f32x4_mul(v, wasm_v128_load(w + 4)));
      a[2] = wasm_f32x4_add(a[2], wasm_f32x4_mul(v, wasm_v128_load(w + 8))); a[3] = wasm_f32x4_add(a[3], wasm_f32x4_mul(v, wasm_v128_load(w + 12)));
      a[4] = wasm_f32x4_add(a[4], wasm_f32x4_mul(v, wasm_v128_load(w + 16))); a[5] = wasm_f32x4_add(a[5], wasm_f32x4_mul(v, wasm_v128_load(w + 20)));
      a[6] = wasm_f32x4_add(a[6], wasm_f32x4_mul(v, wasm_v128_load(w + 24))); a[7] = wasm_f32x4_add(a[7], wasm_f32x4_mul(v, wasm_v128_load(w + 28))); }
    for (int j = 0; j < 8; j++) wasm_v128_store(y + h + 4 * j, a[j]);
  }
}
static void depthwise(const f32 *X, int B, int T, int i, f32 *Y) {
  int two = KS[i][1] != 0, g = two ? 32 : 64, km = two ? KS[i][1] : KS[i][0], To = T - km + 1;
  for (int b = 0; b < B; b++) for (int t = 0; t < To; t++) for (int q = 0; q <= two; q++) { int k = KS[i][q]; f32 *y = Y + (b * To + t) * C + q * g; const f32 *w = P + offDW[i][q], *bi = P + offDB[i][q], *x = X + (b * T + t + km - k) * C + q * g;
    for (int j = 0; j < g; j += 4) { v128_t a = wasm_v128_load(bi + j); for (int s = 0; s < k; s++) a = wasm_f32x4_add(a, wasm_f32x4_mul(wasm_v128_load(x + s * C + j), wasm_v128_load(w + s * g + j))); wasm_v128_store(y + j, a); } }
}
static void depthwiseBack(const f32 *X, int B, int T, int i, const f32 *dY, f32 *dX) {
  int two = KS[i][1] != 0, g = two ? 32 : 64, km = two ? KS[i][1] : KS[i][0], To = T - km + 1; zero(dX, B * T * C);
  for (int b = 0; b < B; b++) for (int q = 0; q <= two; q++) { int k = KS[i][q]; const f32 *w = P + offDW[i][q]; f32 *dw = G + offDW[i][q], *db = G + offDB[i][q];
    for (int t = 0; t < To; t++) { const f32 *d = dY + (b * To + t) * C + q * g; int o = (b * T + t + km - k) * C + q * g; const f32 *x = X + o; f32 *dx = dX + o;
      for (int j = 0; j < g; j++) db[j] += d[j];
      for (int s = 0; s < k; s++) { const f32 *xs = x + s * C, *ws = w + s * g; f32 *dxs = dx + s * C, *dws = dw + s * g;
        for (int j = 0; j < g; j += 4) { v128_t D = wasm_v128_load(d + j); wasm_v128_store(dws + j, wasm_f32x4_add(wasm_v128_load(dws + j), wasm_f32x4_mul(D, wasm_v128_load(xs + j)))); wasm_v128_store(dxs + j, wasm_f32x4_add(wasm_v128_load(dxs + j), wasm_f32x4_mul(D, wasm_v128_load(ws + j)))); } } } }
}
// batch norm + ReLU, in place on Z -> Y; keeps the normalised values N when training
static void bnFwd(f32 *Z, int n, int i, f32 *Y, f32 *N, f32 *inv, int train) {
  f32 *g = P + offBN[i], *be = g + C, *av = P + offAvg + i * 128, *va = av + C; f32 mean[C], var[C];
  if (train) { f64 m[C], v[C]; for (int j = 0; j < C; j++) m[j] = v[j] = 0;
    for (int o = 0; o < n; o += 64) { f32 s[C]; zero(s, C); int e = o + 64 < n ? o + 64 : n; for (int r = o; r < e; r++) for (int j = 0; j < C; j++) s[j] += Z[r * C + j]; for (int j = 0; j < C; j++) m[j] += s[j]; }
    for (int j = 0; j < C; j++) { m[j] /= n; mean[j] = m[j]; }
    for (int o = 0; o < n; o += 64) { f32 s[C]; zero(s, C); int e = o + 64 < n ? o + 64 : n; for (int r = o; r < e; r++) for (int j = 0; j < C; j++) { f32 d = Z[r * C + j] - mean[j]; s[j] += d * d; } for (int j = 0; j < C; j++) v[j] += s[j]; }
    for (int j = 0; j < C; j++) { var[j] = v[j] / n; av[j] = av[j] * .99f + mean[j] * .01f; va[j] = va[j] * .99f + var[j] * .01f; }
  } else for (int j = 0; j < C; j++) { mean[j] = av[j]; var[j] = va[j]; }
  for (int j = 0; j < C; j++) inv[j] = 1 / sqrtf_(var[j] + EPS);
  for (int r = 0; r < n; r++) for (int j = 0; j < C; j += 4) { int o = r * C + j; v128_t z = wasm_f32x4_mul(wasm_f32x4_sub(wasm_v128_load(Z + o), wasm_v128_load(mean + j)), wasm_v128_load(inv + j)); if (N) wasm_v128_store(N + o, z);
    wasm_v128_store(Y + o, wasm_f32x4_max(wasm_f32x4_add(wasm_f32x4_mul(z, wasm_v128_load(g + j)), wasm_v128_load(be + j)), wasm_f32x4_splat(0))); }
}
static void bnBack(const f32 *Y, const f32 *N, f32 *dY, int n, int i, const f32 *inv) {      // dY becomes the gradient before the batch norm
  f32 *g = P + offBN[i], *dg = G + offBN[i], *db = dg + C; f64 sd[C], sz[C]; for (int j = 0; j < C; j++) sd[j] = sz[j] = 0;
  for (int o = 0; o < n; o += 64) { f32 a[C], z[C]; zero(a, C); zero(z, C); int e = o + 64 < n ? o + 64 : n;
    for (int r = o; r < e; r++) for (int j = 0; j < C; j += 4) { int q = r * C + j; v128_t d = wasm_v128_and(wasm_v128_load(dY + q), wasm_f32x4_gt(wasm_v128_load(Y + q), wasm_f32x4_splat(0))); wasm_v128_store(dY + q, d); wasm_v128_store(a + j, wasm_f32x4_add(wasm_v128_load(a + j), d)); wasm_v128_store(z + j, wasm_f32x4_add(wasm_v128_load(z + j), wasm_f32x4_mul(d, wasm_v128_load(N + q)))); }
    for (int j = 0; j < C; j++) { sd[j] += a[j]; sz[j] += z[j]; } }
  f32 s[C], u[C], v[C]; for (int j = 0; j < C; j++) { db[j] += sd[j]; dg[j] += sz[j]; s[j] = g[j] * inv[j]; u[j] = sd[j] / n; v[j] = sz[j] / n; }
  for (int r = 0; r < n; r++) for (int j = 0; j < C; j += 4) { int q = r * C + j; wasm_v128_store(dY + q, wasm_f32x4_mul(wasm_v128_load(s + j), wasm_f32x4_sub(wasm_f32x4_sub(wasm_v128_load(dY + q), wasm_v128_load(u + j)), wasm_f32x4_mul(wasm_v128_load(N + q), wasm_v128_load(v + j))))); }
}
static f32 *range; static void track(int slot, const f32 *a, int n) { if (!range) return; f32 lo = range[2 * slot], hi = range[2 * slot + 1]; for (int i = 0; i < n; i++) { if (a[i] < lo) lo = a[i]; if (a[i] > hi) hi = a[i]; } range[2 * slot] = lo; range[2 * slot + 1] = hi; }
// Inference on B sequences of F frames: writes B * ((F-5)/3+1 - 52) logits. ranges (24 floats, or 0) collects activation ranges for the 8-bit file.
EXPORT(forward) int forward(const f32 *x, int B, int F, f32 *out, f32 *ranges) {
  uint32_t mk = mark(); range = ranges; int T = (F - K0) / STRIDE + 1; f32 inv[C]; if (T < 53) return 0; f32 *X = alloc(B * T * C * 4), *D = alloc(B * T * C * 4), *Z = alloc(B * T * C * 4); if (!Z) return -1;
  for (int b = 0; b < B; b++) for (int t = 0; t < T; t++) mv(x + (b * F + t * STRIDE) * MEL, 1, 200, P, Z + (b * T + t) * C, 0);
  bnFwd(Z, B * T, 0, X, 0, inv, 0); track(0, X, B * T * C);
  for (int i = 0; i < 5; i++) { int To = T - (KS[i][1] ? KS[i][1] : KS[i][0]) + 1; depthwise(X, B, T, i, D); track(6 + i, D, B * To * C); for (int r = 0; r < B * To; r++) mv(D + r * C, 1, C, P + offPW[i], Z + r * C, 0); bnFwd(Z, B * To, i + 1, X, 0, inv, 0); T = To; track(i + 1, X, B * T * C); }
  for (int r = 0; r < B * T; r++) { f32 s = P[offB]; for (int j = 0; j < C; j++) s += X[r * C + j] * P[offD + j]; out[r] = s; } track(11, out, B * T); range = 0; release(mk); return B * T;
}
static f64 exp_(f64 x) { if (x > 700) x = 700; if (x < -700) return 0; int k = (int)(x * 1.4426950408889634 + (x < 0 ? -.5 : .5)); f64 r = x - k * 0.6931471805599453, s = 1, t = 1; for (int i = 1; i < 14; i++) { t *= r / i; s += t; } union { f64 d; uint64_t u; } v; v.u = (uint64_t)(1023 + k) << 52; return s * v.d; }
static f64 log_(f64 x) { union { f64 d; uint64_t u; } v; v.d = x; int e = (int)(v.u >> 52) - 1023; v.u = (v.u & 0xFFFFFFFFFFFFFULL) | (1023ULL << 52); f64 m = v.d, y = (m - 1) / (m + 1), y2 = y * y, s = 0, t = y; for (int i = 1; i < 40; i += 2) { s += t / i; t *= y2; } return 2 * s + e * 0.6931471805599453; }
// One Adam step on weighted binary cross-entropy: the same maths as Keras' train_on_batch. t = step number from 1. Returns the loss.
EXPORT(step) f32 step(const f32 *x, const f32 *y, const f32 *sw, int B, f32 lr, int t, f32 *pout) {
  uint32_t mk = mark(); int T = 53, Ts[6]; f32 *X[6], *N[6], *D[5], *inv[6]; zero(G, NTRAIN); Ts[0] = T;
  for (int i = 0; i < 6; i++) { if (i) Ts[i] = T = T - (KS[i-1][1] ? KS[i-1][1] : KS[i-1][0]) + 1; X[i] = alloc(B * T * C * 4); N[i] = alloc(B * T * C * 4); inv[i] = alloc(C * 4); if (i) D[i-1] = alloc(B * T * C * 4); }
  f32 *Z = alloc(B * 53 * C * 4), *W2 = alloc(B * 53 * C * 4), *Wt = alloc(C * C * 4); if (!Wt) return -1;
  for (int b = 0; b < B; b++) for (int s = 0; s < 53; s++) mv(x + (b * 161 + s * STRIDE) * MEL, 1, 200, P, Z + (b * 53 + s) * C, 0);
  bnFwd(Z, B * 53, 0, X[0], N[0], inv[0], 1);
  for (int i = 0; i < 5; i++) { int n = B * Ts[i+1]; depthwise(X[i], B, Ts[i], i, D[i]); for (int r = 0; r < n; r++) mv(D[i] + r * C, 1, C, P + offPW[i], Z + r * C, 0); bnFwd(Z, n, i + 1, X[i+1], N[i+1], inv[i+1], 1); }
  f64 loss = 0; f32 *dY = Z, *dD = W2;
  for (int b = 0; b < B; b++) { f64 s = P[offB]; for (int j = 0; j < C; j++) s += X[5][b * C + j] * P[offD + j]; f64 p = 1 / (1 + exp_(-s)), q = p < 1e-7 ? 1e-7 : p > 1 - 1e-7 ? 1 - 1e-7 : p; loss -= sw[b] * (y[b] > .5f ? log_(q) : log_(1 - q)) / B; if (pout) pout[b] = p;
    f32 d = sw[b] * (p - y[b]) / B; G[offB] += d; for (int j = 0; j < C; j++) { G[offD + j] += d * X[5][b * C + j]; dY[b * C + j] = d * P[offD + j]; } }
  for (int i = 4; i >= 0; i--) { int n = B * Ts[i+1]; f32 *W = P + offPW[i], *dW = G + offPW[i]; bnBack(X[i+1], N[i+1], dY, n, i + 1, inv[i+1]);
    for (int o = 0; o < n; o += 48) { int e = n - o < 48 ? n - o : 48; for (int k = 0; k < C; k++) mv(D[i] + o * C + k, C, e, dY + o * C, dW + k * C, 1); }
    for (int a = 0; a < C; a++) for (int b = 0; b < C; b++) Wt[b * C + a] = W[a * C + b]; for (int r = 0; r < n; r++) mv(dY + r * C, 1, C, Wt, dD + r * C, 0);
    depthwiseBack(X[i], B, Ts[i], i, dD, dY); }
  bnBack(X[0], N[0], dY, B * 53, 0, inv[0]);
  for (int b = 0; b < B; b++) for (int k = 0; k < 200; k++) mv(x + b * 161 * MEL + k, STRIDE * MEL, 53, dY + b * 53 * C, G + k * C, 1);
  f64 b1 = 1, b2 = 1; for (int i = 0; i < t; i++) { b1 *= .9; b2 *= .999; } f32 a = lr * __builtin_sqrt(1 - b2) / (1 - b1);
  for (int i = 0; i < NTRAIN; i++) { M[i] += (G[i] - M[i]) * .1f; V[i] += (G[i] * G[i] - V[i]) * .001f; P[i] -= a * M[i] / (sqrtf_(V[i]) + 1e-7f); }
  release(mk); return loss;
}
