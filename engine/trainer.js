// Turns prepared clips plus the background set into a personal model. Based on the blog post's recipe: each batch of 128 is about 10% wake words, 50% sound-alikes and 25% general
// background, plus 20% your other speech when there is any (shares are scaled to fit). Negatives count 50x (150x for your other speech and sound-alikes).
// Changes from that recipe, all measured (../NOTES.md): starts from the official model with its batch norms set for these clips, 1,000 steps at 5e-5, 10 copies of each clip and speed,
// 10% wake words instead of 6%, the finished weights are the average over the second half of training, and the output is shifted so 0.85 is a sensible cutoff.
((root) => {
	const F = 161,
		MEL = 40,
		ROW = F * MEL,
		KEEP = F + 9,
		B = 128,
		NBIAS = 37568; // each copy keeps 9 spare frames, for small time shifts
	const DEFAULTS = {
		steps: 1000,
		lr: 5e-5,
		copies: 10,
		negCopies: 2,
		seed: 1,
		mix: { pos: 10, neg: 20, alike: 50, speech: 25 },
		negWeight: 50,
		shift: 1.0,
		average: 0.5,
	};
	class Pool {
		constructor(rows, cap) {
			this.rows = rows;
			this.size = rows * MEL;
			this.d = new Uint8Array(cap * this.size);
			this.n = 0;
			this.cap = cap;
		}
		add(a) {
			if (this.n < this.cap) this.d.set(a, this.n++ * this.size);
		}
		static of(rows, d) {
			const p = Object.create(Pool.prototype);
			p.rows = rows;
			p.size = rows * MEL;
			p.d = d;
			p.n = p.cap = d.length / p.size;
			return p;
		}
	}
	// Cut whole recordings into training clips. Wake words end 0.15 s after "Nabu" and keep up to 1.7 s; whatever follows the wake word is an example of not waking.
	// recordings: [{ x: samples, wake: true/false, end: seconds, again: when a second wake word starts, if any }]
	function cut(recordings) {
		const pos = [],
			neg = [],
			S = 16000;
		for (const { x, wake, end, again } of recordings) {
			if (!wake) {
				neg.push(x);
				continue;
			}
			const e = Math.round((end + 0.15) * S),
				t = Math.round((end + 0.35) * S),
				z = again == null ? x.length : Math.round((again - 0.1) * S);
			pos.push(x.slice(Math.max(0, e - 1.7 * S), e));
			if (z - t > S) neg.push(x.slice(t, z));
		}
		return { pos, neg };
	}
	// background.bin: "NABUBG1\n", header length, JSON header, then one gzip stream: sound-alikes, general background (8-bit features), echoes, noises (8-bit mu-law audio)
	async function unpackBackground(b) {
		if (String.fromCharCode(...b.subarray(0, 7)) !== 'NABUBG1') throw Error('download');
		const n = new DataView(b.buffer, b.byteOffset).getUint32(8, true),
			h = JSON.parse(new TextDecoder().decode(b.subarray(12, 12 + n))),
			d = new Uint8Array(
				await new Response(new Blob([b.subarray(12 + n)]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer(),
			);
		let o = 0;
		const take = (k) => d.subarray(o, (o += k)),
			law = Float32Array.from({ length: 256 }, (_, i) => {
				const v = ~i & 255,
					e = (v >> 4) & 7,
					m = (((v & 15) << 3) | 132) << e;
				return (v & 128 ? 132 - m : m - 132) / 32768;
			}),
			sound = (L) => L.map((k) => Float32Array.from(take(k), (v) => law[v])),
			alike = Pool.of(h.rows, take(h.alike * h.rows * MEL)),
			speech = Pool.of(h.rows, take(h.speech * h.rows * MEL));
		return { alike, speech, bank: { rirs: sound(h.rirs), noises: sound(h.noises) } };
	}
	// The finished model as a .tflite file. SHIFT moves the output so the Voice PE's usual threshold (0.85) fits: measured, see ../NOTES.md
	function finish(tr, template) {
		const c = tr.calibration(),
			ranges = new Float32Array(24),
			w = tr.result();
		w[NBIAS] += tr.o.shift;
		tr.net.weights = w;
		for (let i = 0; i < c.length; i += 32 * ROW) tr.net.logits(c.subarray(i, i + 32 * ROW), 32, ranges);
		return root.Tflite.write(template, w, ranges);
	}
	// clips: { pos: [Float32Array ending 0.15 s after "Nabu"], neg: [Float32Array] }. Yields the finished fraction, so callers can spread the work out.
	function* prepare(aug, fe, clips, o, pools) {
		const { to8, speed, rng } = root,
			u = rng(o.seed * 7919),
			vers = clips.pos.map((c) => [0.9, 0.95, 1, 1.05, 1.1].map((r) => (r === 1 ? c : speed(c, r))));
		const np = vers.length * 5 * o.copies,
			neg = clips.neg.flatMap((c) => slices(c)),
			nn = neg.length * o.negCopies * 5;
		let k = 0;
		pools.pos = new Pool(KEEP, np);
		pools.neg = new Pool(KEEP, nn);
		const put = (p, x) => {
			const f = fe.clip(x),
				n = f.length / MEL;
			p.add(to8(f.subarray((n - KEEP) * MEL)));
		};
		for (let c = 0; c < o.copies; c++) {
			if (c % Math.max(1, Math.floor(o.copies / o.negCopies / 5)) === 0)
				for (const x of neg) if (pools.neg.n < nn) put(pools.neg, aug.make(x, u));
			for (let s = 0; s < 5; s++)
				for (const v of vers) {
					put(pools.pos, aug.make(v[s], u));
					if (++k % 10 === 0) yield k / np;
				}
		}
		while (pools.neg.n < nn) for (const x of neg) put(pools.neg, aug.make(x, u));
		yield 1;
	}
	const slices = (c) => {
		const w = 2.4 * 16000;
		if (c.length <= w) return [c];
		const o = [];
		for (let e = w; e < c.length + 8000; e += 12800) o.push(c.subarray(Math.max(0, Math.min(e, c.length) - w), Math.min(e, c.length)));
		return o;
	};
	class Trainer {
		constructor(net, pools, o) {
			Object.assign(this, {
				net,
				pools,
				o,
				u: root.rng(o.seed * 104729 + 1),
				x: new Float32Array(B * ROW),
				y: new Float32Array(B),
				sw: new Float32Array(B),
				done: 0,
			});
			const g = [
				['pos', 1, 1],
				['neg', 0, 3],
				['alike', 0, 3],
				['speech', 0, 1],
			].filter(([k]) => pools[k]?.cap && o.mix[k]);
			const t = g.reduce((s, [k]) => s + o.mix[k], 0);
			let c = 0;
			this.groups = g.map(([k, y, w]) => ({ k, y, w: y ? 1 : w * o.negWeight, to: (c += o.mix[k] / t) }));
		}
		batch() {
			const { u, x, y, sw } = this,
				S = root.STEP8;
			for (let b = 0; b < B; b++) {
				const r = u(),
					g = this.groups.find((g) => r <= g.to) || this.groups.at(-1),
					p = this.pools[g.k],
					i = u.int(p.n),
					s = u.int(p.rows - F + 1),
					o = i * p.size + s * MEL;
				for (let j = 0, q = b * ROW; j < ROW; j++) x[q + j] = p.d[o + j] * S;
				y[b] = g.y;
				sw[b] = g.w;
			}
		}
		step() {
			this.batch();
			this.done++;
			const l = this.net.step(this.x, this.y, this.sw, B, this.o.lr);
			if (this.done > this.o.steps * this.o.average && this.done % 25 === 0) {
				const w = this.net.weights;
				if (!this.sum) this.sum = new Float64Array(w.length);
				for (let i = 0; i < w.length; i++) this.sum[i] += w[i];
				this.k = (this.k || 0) + 1;
			}
			return l;
		}
		// the finished weights: an average over the last part of training
		result() {
			return this.sum ? Float32Array.from(this.sum, (v) => v / this.k) : this.net.weights;
		}
		// call once before the first step, when starting from the official file
		calibrate() {
			const was = this.u.state,
				X = [];
			for (let i = 0; i < 4; i++) {
				this.batch();
				for (let b = 0; b < B; b++) X.push(this.x.slice(b * ROW, (b + 1) * ROW));
			}
			this.u.state = was;
			const w = this.net.weights,
				r = root.calibrate(w, X);
			this.net.weights = w;
			return r;
		}
		save() {
			return { net: this.net.save(), rng: this.u.state, done: this.done, sum: this.sum, k: this.k };
		}
		load(s) {
			this.net.load(s.net);
			this.u.state = s.rng;
			this.done = s.done;
			this.sum = s.sum;
			this.k = s.k;
		}
		calibration(n = 256) {
			const out = new Float32Array(n * ROW),
				{ u } = this,
				S = root.STEP8;
			for (let b = 0; b < n; b++) {
				const p = this.pools[b % 2 ? 'pos' : this.groups[1 + (b % (this.groups.length - 1))].k],
					o = u.int(p.n) * p.size;
				for (let j = 0; j < ROW; j++) out[b * ROW + j] = p.d[o + j] * S;
			}
			return out;
		}
	}
	Object.assign(root, { cut, unpackBackground, finish, Trainer, Pool, prepare, DEFAULTS, slices });
	if (typeof module !== 'undefined')
		module.exports = { cut, unpackBackground, finish, Trainer, Pool, prepare, DEFAULTS, slices, F, MEL, KEEP };
})(globalThis);
