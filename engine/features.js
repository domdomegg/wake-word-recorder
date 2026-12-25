// Audio features exactly as the Voice PE computes them. Values are stored as uint16 (x 0.0390625) or uint8 (x STEP8 = the model's own 8-bit input step).
((root) => {
	const STEP16 = 0.0390625,
		STEP8 = 0.10196078568696976;
	class Features {
		static async create(wasm) {
			const mod = await WebAssembly.compile(wasm),
				imp = {};
			for (const i of WebAssembly.Module.imports(mod)) (imp[i.module] ||= {})[i.name] = () => 0;
			const { exports: e } = await WebAssembly.instantiate(mod, imp);
			e._initialize?.();
			return new Features(e);
		}
		constructor(e) {
			this.e = e;
			this.cap = 0;
		}
		reserve(n) {
			if (n <= this.cap) return;
			if (this.cap) {
				this.e.drop(this.pi);
				this.e.drop(this.po);
			}
			this.cap = n;
			this.pi = this.e.buffer(n * 2);
			this.po = this.e.buffer(((n / 160 + 1) | 0) * 80);
		}
		stream() {
			return { h: this.e.open(), rest: new Int16Array(0) };
		}
		close(s) {
			this.e.close(s.h);
		}
		// float samples (-1..1) in, Uint16Array rows of 40 out; keeps a remainder shorter than 10 ms for the next call
		push(s, x) {
			const n = s.rest.length + x.length,
				k = n - (n % 160),
				a = new Int16Array(n);
			a.set(s.rest);
			for (let i = 0, o = s.rest.length; i < x.length; i++) {
				const v = x[i] * 32768;
				a[o + i] = v > 32767 ? 32767 : v < -32768 ? -32768 : v;
			}
			s.rest = a.slice(k);
			if (!k) return new Uint16Array(0);
			this.reserve(k);
			new Int16Array(this.e.memory.buffer, this.pi, k).set(a.subarray(0, k));
			const r = this.e.run(s.h, this.pi, k, this.po);
			return new Uint16Array(this.e.memory.buffer, this.po, r * 40).slice();
		}
		// a whole clip, as the training pipeline does it (which leaves out a last chunk that ends exactly at the end)
		clip(x) {
			const s = this.stream(),
				r = this.push(s, x.length % 160 ? x : x.subarray(0, x.length - 160));
			this.close(s);
			return r;
		}
	}
	const to8 = (a) => Uint8Array.from(a, (v) => Math.min(255, Math.round((v * STEP16) / STEP8))),
		toF = (a) => {
			const k = a instanceof Uint8Array ? STEP8 : STEP16,
				f = new Float32Array(a.length);
			for (let i = 0; i < f.length; i++) f[i] = a[i] * k;
			return f;
		};
	Object.assign(root, { Features, to8, toF, STEP8 });
	if (typeof module !== 'undefined') module.exports = { Features, to8, toF, STEP8 };
})(globalThis);
