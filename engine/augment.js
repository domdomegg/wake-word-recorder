// Makes many varied copies of one clip: tone, distortion, notch, hiss, background noise, volume, volume drift, room echo. Follows the 'farfield' recipe in
// train/prepare_features.py (microWakeWord's Augmentation, which uses audiomentations), with the same order, chances and ranges, except: no pitch shift
// (10% of copies there; the speed versions cover some of it), and clips are 2.6 s instead of 3.2 s because the network only sees the last 1.6 s.
((root) => {
	const SR = 16000,
		LEN = 41600,
		NF = 65536;
	const rng = (seed) => {
		let a = (seed >>> 0) | 0;
		const u = () => {
			a = (a + 0x6d2b79f5) | 0;
			let t = Math.imul(a ^ (a >>> 15), 1 | a);
			t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
			return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
		};
		u.range = (a, b) => a + (b - a) * u();
		u.int = (n) => Math.floor(u() * n);
		u.log = (a, b) => Math.exp(u.range(Math.log(a), Math.log(b)));
		Object.defineProperty(u, 'state', {
			get: () => a,
			set: (v) => {
				a = v;
			},
		});
		u.gauss = () => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(6.283185307179586 * u());
		return u;
	};
	const rms = (x) => {
			let s = 0;
			for (let i = 0; i < x.length; i++) s += x[i] * x[i];
			return Math.sqrt(s / x.length);
		},
		db = (v) => Math.pow(10, v / 20);
	// in-place complex FFT, size NF
	const cos = new Float32Array(NF / 2),
		sin = new Float32Array(NF / 2),
		rev = new Uint32Array(NF);
	for (let i = 0; i < NF / 2; i++) {
		cos[i] = Math.cos((2 * Math.PI * i) / NF);
		sin[i] = -Math.sin((2 * Math.PI * i) / NF);
	}
	for (let i = 0, b = Math.log2(NF); i < NF; i++) rev[i] = (rev[i >> 1] >> 1) | ((i & 1) << (b - 1));
	function fft(re, im) {
		for (let i = 0; i < NF; i++) {
			const j = rev[i];
			if (j > i) {
				let t = re[i];
				re[i] = re[j];
				re[j] = t;
				t = im[i];
				im[i] = im[j];
				im[j] = t;
			}
		}
		for (let n = 2; n <= NF; n *= 2) {
			const h = n >> 1,
				st = NF / n;
			for (let k = 0; k < h; k++) {
				const c = cos[k * st],
					s = sin[k * st];
				for (let i = k; i < NF; i += n) {
					const j = i + h,
						a = re[j] * c - im[j] * s,
						b = re[j] * s + im[j] * c;
					re[j] = re[i] - a;
					im[j] = im[i] - b;
					re[i] += a;
					im[i] += b;
				}
			}
		}
	}
	function biquad(x, type, f, gain, q) {
		const A = Math.pow(10, gain / 40),
			w = (2 * Math.PI * f) / SR,
			c = Math.cos(w),
			al = Math.sin(w) / (2 * q),
			sA = 2 * Math.sqrt(A) * al;
		let b0, b1, b2, a0, a1, a2;
		if (type === 'peak') {
			b0 = 1 + al * A;
			b1 = a1 = -2 * c;
			b2 = 1 - al * A;
			a0 = 1 + al / A;
			a2 = 1 - al / A;
		} else {
			const s = type === 'low' ? 1 : -1;
			b0 = A * (A + 1 - s * (A - 1) * c + sA);
			b1 = s * 2 * A * (A - 1 - s * (A + 1) * c);
			b2 = A * (A + 1 - s * (A - 1) * c - sA);
			a0 = A + 1 + s * (A - 1) * c + sA;
			a1 = -s * 2 * (A - 1 + s * (A + 1) * c);
			a2 = A + 1 + s * (A - 1) * c - sA;
		}
		b0 /= a0;
		b1 /= a0;
		b2 /= a0;
		a1 /= a0;
		a2 /= a0;
		let x1 = 0,
			x2 = 0,
			y1 = 0,
			y2 = 0;
		for (let i = 0; i < x.length; i++) {
			const v = x[i],
				y = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
			x2 = x1;
			x1 = v;
			y2 = y1;
			y1 = y;
			x[i] = y;
		}
	}
	const BANDS = [
		['low', 42, 95],
		['peak', 91, 204],
		['peak', 196, 441],
		['peak', 421, 948],
		['peak', 909, 2045],
		['peak', 1957, 4404],
		['high', 4216, 7500],
	];
	const lowpass = (f) => {
		const a = Math.exp((-2 * Math.PI * f) / SR);
		return a;
	};

	class Augmenter {
		// bank: { rirs: [Float32Array], noises: [Float32Array] } at 16 kHz
		constructor(bank) {
			this.bank = bank;
			this.spec = [];
			this.re = new Float32Array(NF);
			this.im = new Float32Array(NF);
			this.white = new Float32Array(1 << 18);
			const u = rng(7);
			for (let i = 0; i < this.white.length; i++) this.white[i] = u.gauss();
		}
		rirSpec(i) {
			if (!this.spec[i]) {
				const re = new Float32Array(NF),
					im = new Float32Array(NF);
				re.set(this.bank.rirs[i]);
				fft(re, im);
				this.spec[i] = [re, im];
			}
			return this.spec[i];
		}
		hiss(n, u, tilt) {
			const x = new Float32Array(n),
				o = u.int(this.white.length - n);
			for (let i = 0; i < n; i++) x[i] = this.white[o + i];
			if (tilt < -1) {
				const a = lowpass(400);
				let y = 0;
				for (let i = 0; i < n; i++) x[i] = y += (1 - a) * (x[i] - y);
			} else if (tilt > 1) {
				for (let i = n - 1; i > 0; i--) x[i] -= 0.9 * x[i - 1];
			}
			return x;
		}
		noise(n, u) {
			const b = this.bank.noises,
				a = b[u.int(b.length)],
				x = new Float32Array(n),
				o = u.int(a.length);
			for (let i = 0; i < n; i++) x[i] = a[(o + i) % a.length];
			return x;
		}
		mix(x, n, snr) {
			const g = rms(x) / db(snr) / (rms(n) + 1e-9);
			for (let i = 0; i < x.length; i++) x[i] += n[i] * g;
		}
		// clip ends at the moment to detect; opts: { echo, noise } chances, for negatives that are already far away
		make(clip, u, o = {}) {
			const x = new Float32Array(LEN),
				tail = Math.round(u.range(0.195, 0.205) * SR),
				n = Math.min(clip.length, LEN - tail);
			x.set(clip.subarray(clip.length - n), LEN - tail - n);
			if (u() < 0.3) for (const [t, a, b] of BANDS) biquad(x, t, u.log(a, b), u.range(-6, 6), t === 'peak' ? 1 : 0.7);
			if (u() < 0.05) {
				const d = u.range(1e-4, 0.1),
					r = rms(x),
					pk = 1 / (percentile(x, 1 - d) + 1e-6);
				for (let i = 0; i < LEN; i++) x[i] = Math.tanh(x[i] * pk);
				const g = r / (rms(x) + 1e-9);
				for (let i = 0; i < LEN; i++) x[i] *= g;
			}
			const notch =
				u() < 0.2
					? (() => {
							const c = u.log(200, 4000),
								w = u.range(0.5, 1.99);
							return [c * (1 - w / 2), c * (1 + w / 2)];
						})()
					: null;
			if (notch) this.filter(x, notch, null);
			if (u() < 0.25) this.mix(x, this.hiss(LEN, u, u.range(-3, 3)), u.range(10, 30));
			if (u() < (o.noise ?? 0.85) && this.bank.noises.length) this.mix(x, this.noise(LEN, u), u.range(-5, 15));
			let g = db(u.range(-45, 0));
			for (let i = 0; i < LEN; i++) x[i] *= g;
			if (u() < 0.3) {
				const a = u.range(-10, 10),
					b = u.range(-10, 10),
					d = u.range(0.2, 6) * SR,
					s = u.range(-d, LEN);
				for (let i = 0; i < LEN; i += 32) {
					const k = db(a + (b - a) * Math.min(1, Math.max(0, (i - s) / d)));
					for (let j = i; j < i + 32; j++) x[j] *= k;
				}
			}
			if (u() < (o.echo ?? 0.85) && this.bank.rirs.length) {
				this.filter(x, null, this.rirSpec(u.int(this.bank.rirs.length)));
				let pk = 0;
				for (let i = 0; i < LEN; i++) pk = Math.max(pk, Math.abs(x[i]));
				g = 0.5 / (pk + 1e-9);
				for (let i = 0; i < LEN; i++) x[i] *= g;
			}
			let pk = 0;
			for (let i = 0; i < LEN; i++) pk = Math.max(pk, Math.abs(x[i]));
			if (pk > 1) for (let i = 0; i < LEN; i++) x[i] /= pk;
			return x;
		}
		filter(x, notch, h) {
			const { re, im } = this;
			re.fill(0);
			im.fill(0);
			re.set(x);
			fft(re, im);
			if (h) {
				const [a, b] = h;
				for (let i = 0; i < NF; i++) {
					const r = re[i] * a[i] - im[i] * b[i];
					im[i] = re[i] * b[i] + im[i] * a[i];
					re[i] = r;
				}
			}
			if (notch)
				for (let i = 0; i <= NF / 2; i++) {
					const f = (i * SR) / NF,
						d = Math.max(0, Math.min(Math.log2(Math.max(f, 1) / notch[0]), Math.log2(notch[1] / Math.max(f, 1)))),
						g = Math.pow(10, -Math.min(60, d * 18) / 20);
					re[i] *= g;
					im[i] *= g;
					if (i && i < NF / 2) {
						re[NF - i] *= g;
						im[NF - i] *= g;
					}
				}
			for (let i = 0; i < NF; i++) im[i] = -im[i];
			fft(re, im);
			for (let i = 0; i < x.length; i++) x[i] = re[i] / NF;
		}
	}
	const percentile = (x, q) => {
		const a = Float32Array.from({ length: 2000 }, (_, i) => Math.abs(x[i * 20])).sort();
		return a[Math.floor(q * 1999)];
	};
	// speed change by band-limited resampling; r > 1 = faster
	function speed(x, r) {
		const n = Math.floor(x.length / r),
			y = new Float32Array(n),
			fc = Math.min(1, 1 / r) * 0.97,
			W = 12;
		for (let i = 0; i < n; i++) {
			const c = i * r,
				a = Math.max(0, Math.ceil(c - W)),
				b = Math.min(x.length - 1, Math.floor(c + W));
			let s = 0;
			for (let k = a; k <= b; k++) {
				const t = (k - c) * fc * Math.PI,
					w = Math.cos((Math.PI * (k - c)) / (2 * W));
				s += x[k] * (Math.abs(t) < 1e-9 ? 1 : Math.sin(t) / t) * w * w;
			}
			y[i] = s * fc;
		}
		return y;
	}
	Object.assign(root, { Augmenter, rng, speed, rms, db });
	if (typeof module !== 'undefined') module.exports = { Augmenter, rng, speed, rms, db, LEN };
})(globalThis);
