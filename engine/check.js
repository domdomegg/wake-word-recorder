// Finds "Okay Nabu" in each recording and when "Nabu" ends. Two sources, because the starting model alone is often unsure about a new voice:
//  1. the starting model's output, which peaks a little after the word ends;
//  2. the person's own clips: every recording starts with the same words, so the ones the model is surest about act as templates for the rest (time-warped matching).
((root) => {
	const SR = 16000,
		LEAD = 24000,
		TRAIL = 9600,
		LAG = 0.425,
		AGAIN = 0.48; // LAG measured on 1,020 clips with known word ends
	function model(net, fe, x) {
		const p = new Float32Array(LEAD + x.length + TRAIL),
			u = root.rng(1);
		for (let i = 0; i < p.length; i++) p[i] = (u() - 0.5) * 2e-4;
		for (let i = 0; i < x.length; i++) p[LEAD + i] += x[i];
		const f = root.toF(root.to8(fe.clip(p))),
			l = net.logits(f),
			t = (j) => (160 + 3 * j) * 0.01 + 0.03 - LEAD / SR;
		let m = -99,
			k = 0;
		for (let j = 0; j < l.length; j++)
			if (l[j] > m) {
				m = l[j];
				k = j;
			}
		let a = k,
			b = k;
		while (a > 0 && l[a - 1] > m - 1.5) a--;
		while (b < l.length - 1 && l[b + 1] > m - 1.5) b++; // middle of the bump: steadier than its highest point
		const heard = Math.max(0.2, Math.min(x.length / SR, (t(a) + t(b)) / 2 - LAG));
		return { sure: m, heard, end: heard, f: shape(f.subarray((LEAD / 160) * 40 - 80)) };
	}
	// Each 20 ms: which bands are strong, ignoring overall loudness
	function shape(f) {
		const n = Math.floor(f.length / 80),
			o = new Float32Array(n * 40);
		for (let t = 0; t < n; t++) {
			let m = 0,
				s = 0;
			const r = o.subarray(t * 40, t * 40 + 40);
			for (let c = 0; c < 40; c++) {
				r[c] = (f[t * 80 + c] + f[t * 80 + 40 + c]) / 2;
				m += r[c] / 40;
			}
			for (let c = 0; c < 40; c++) {
				r[c] -= m;
				s += r[c] * r[c];
			}
			s = 1 / Math.sqrt(s + 40);
			for (let c = 0; c < 40; c++) r[c] *= s;
		}
		return o;
	}
	// Best match of template T (rows) anywhere in the first `lim` rows of X: { cost per row, end row }
	function dtw(T, X, lim) {
		const n = T.length / 40,
			m = Math.min(lim, X.length / 40);
		let prev = new Float32Array(m + 1).fill(0),
			cur = new Float32Array(m + 1);
		for (let i = 0; i < n; i++) {
			cur[0] = 1e9;
			for (let j = 1; j <= m; j++) {
				let d = 0;
				for (let c = 0; c < 40; c++) d += T[i * 40 + c] * X[(j - 1) * 40 + c];
				d = 1 - d;
				cur[j] = d + Math.min(prev[j - 1], (i ? prev[j] : 0) + 0.15, cur[j - 1] + 0.15);
			}
			[prev, cur] = [cur, prev];
		}
		let b = 1;
		for (let j = 2; j <= m; j++) if (prev[j] < prev[b]) b = j;
		return { cost: prev[b] / n, end: b };
	}
	const len = (r) => r.heard - r.start,
		templates = (R) =>
			R.filter((r) => r.wake && len(r) > 0.35 && len(r) < 1.3)
				.sort((a, b) => b.sure - a.sure)
				.slice(0, 7)
				.map((r) => ({ r, t: r.f.slice(Math.max(0, Math.round((r.start + 0.02) * 50)) * 40, Math.round((r.heard + 0.02) * 50) * 40) })); // `heard` is the starting model's own answer: reusing matched ends would let small errors build up from clip to clip
	const mean = (h) => (h.length ? (h[0].cost + h[Math.min(2, h.length - 1)].cost) / 2 : 1);
	// Adds to r: ok = it starts with "Okay Nabu", because it matches the other clips (cost up to 0.5) or the starting model clearly hears it. end = where "Nabu" ends. again = when a second
	// "Okay Nabu" starts, if there is one. That matters: the rest of each recording is used to teach the model what NOT to wake for.
	function match(r, T) {
		T = T.filter((q) => q.r !== r);
		const h = T.map((q) => dtw(q.t, r.f, r.wake ? Math.round((r.start + 1.6) * 50) : 1e9)).sort((a, b) => a.cost - b.cost),
			e = h
				.slice(0, 5)
				.map((q) => q.end / 50 - 0.04)
				.sort((a, b) => a - b);
		r.cost = mean(h);
		const fits = r.cost <= 0.5 && e.length;
		if (r.wake && fits) r.end = e[e.length >> 1];
		r.ok = !!fits || r.sure > 1;
		r.again = null;
		if (!r.wake) return r;
		const from = Math.round((r.end + 0.3) * 50),
			m = T.filter((q) => r.f.length / 40 - from > (q.t.length / 40) * 0.7)
				.map((q) => ({ ...dtw(q.t, r.f.subarray(from * 40), 1e9), n: q.t.length / 40 }))
				.sort((a, b) => a.cost - b.cost);
		if (m.length && mean(m) < AGAIN) r.again = Math.max(0, (from + m[0].end - m[0].n * 1.15) / 50 - 0.04);
		return r;
	}
	// All clips together, before training. clips: [{ x, start (seconds, where speech begins), wake }] -> [{ ok, end, again, sure, cost }]. Yields progress.
	function* findAll(net, fe, clips) {
		const R = [];
		for (const c of clips) {
			R.push({ ...model(net, fe, c.x), start: Math.max(0, c.start ?? 0), wake: c.wake !== false });
			yield R.length / clips.length / 2;
		}
		const T = templates(R);
		for (let i = 0; i < R.length; i++) {
			match(R[i], T);
			yield 0.5 + (i + 1) / R.length / 2;
		}
		for (const r of R) delete r.f;
		return R;
	}
	// One clip at a time, as they're recorded. With fewer than 4 to compare with it can't tell yet, so ok is null unless the starting model is sure.
	function listener(net, fe) {
		const R = [];
		return {
			hear(x, start, wake) {
				const r = { ...model(net, fe, x), start: Math.max(0, start ?? 0), wake },
					T = templates(R);
				if (T.length >= 4) {
					match(r, T);
					if (!wake) r.ok = r.cost < 0.36 && r.sure > 3.5;
				} else r.ok = wake ? (r.sure > 1 ? true : null) : false;
				return r;
			},
			keep(r) {
				R.push(r);
				if (R.length > 24) R.shift();
			},
		};
	}
	Object.assign(root, { findAll, listener });
	if (typeof module !== 'undefined') module.exports = { findAll, listener, model, LAG };
})(globalThis);
