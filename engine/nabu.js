// Thin wrapper round nabu.wasm. Weights travel as one flat Float32Array (38,337 values).
((root) => {
	class Nabu {
		static async create(wasm) {
			const { instance } = await WebAssembly.instantiate(wasm, {});
			return new Nabu(instance.exports);
		}
		constructor(e) {
			this.e = e;
			this.p = e.init();
			if (!this.p) throw Error('memory');
			this.n = e.nall();
			this.nt = e.ntrain();
			this.t = 0;
			this.base = e.mark();
		}
		f32(p, n) {
			return new Float32Array(this.e.memory.buffer, p, n);
		}
		alloc(n) {
			const p = this.e.alloc(n * 4);
			if (!p) throw Error('memory');
			return p;
		}
		get weights() {
			return this.f32(this.p, this.n).slice();
		}
		set weights(w) {
			if (w.length !== this.n) throw Error('weights: wrong size');
			this.f32(this.p, this.n).set(w);
		}
		get grads() {
			return this.f32(this.e.grads(), this.nt).slice();
		}
		// everything needed to carry on training later
		save() {
			return {
				w: this.weights,
				m: this.f32(this.e.moments(0), this.nt).slice(),
				v: this.f32(this.e.moments(1), this.nt).slice(),
				t: this.t,
			};
		}
		load(s) {
			this.weights = s.w;
			this.f32(this.e.moments(0), this.nt).set(s.m);
			this.f32(this.e.moments(1), this.nt).set(s.v);
			this.t = s.t;
		}
		step(x, y, sw, B, lr) {
			if (!this.buf || this.buf.B !== B) {
				this.e.release(this.base);
				this.buf = { B, x: this.alloc(B * 6440), y: this.alloc(B), sw: this.alloc(B), p: this.alloc(B) };
			}
			const b = this.buf;
			this.f32(b.x, B * 6440).set(x);
			this.f32(b.y, B).set(y);
			this.f32(b.sw, B).set(sw);
			const l = this.e.step(b.x, b.y, b.sw, B, lr, ++this.t, b.p);
			if (l < 0) throw Error('memory');
			this.probs = this.f32(b.p, B).slice();
			return l;
		}
		// logits for one long run of frames (a value every 3 frames once 161 have been seen), or for B windows of 161
		logits(x, B = 1, ranges = null) {
			const F = x.length / 40 / B,
				T = Math.floor((F - 5) / 3) + 1 - 52;
			if (T < 1) return new Float32Array(0);
			const m = this.e.mark(),
				px = this.alloc(x.length),
				po = this.alloc(B * T),
				pr = ranges ? this.alloc(24) : 0;
			this.f32(px, x.length).set(x);
			if (pr) this.f32(pr, 24).set(ranges);
			if (this.e.forward(px, B, F, po, pr) < 0) throw Error('memory');
			const r = this.f32(po, B * T).slice();
			if (pr) ranges.set(this.f32(pr, 24));
			this.e.release(m);
			return r;
		}
	}
	root.Nabu = Nabu;
	if (typeof module !== 'undefined') module.exports = { Nabu };
})(globalThis);
