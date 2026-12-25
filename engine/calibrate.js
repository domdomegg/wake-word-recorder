// Prepare the official model for more training. Its file has the batch norms folded away, and training from that directly goes badly: each batch norm would start by rescaling everything.
// So give each one the mean and spread it really sees in this person's own training batches, and adjust its gamma and beta to cancel out. The answers stay the same, and training starts gently.
// It has to be measured on the real batches: doing it once, on general sounds, caught far fewer faint wakes (../NOTES.md).
((root) => {
	const C = 64,
		KS = [[3], [5, 9], [7, 13], [9, 15], [17]],
		EPS = 1e-3;
	// w: weights read from the .tflite, changed in place. X: windows of 161 x 40 features. Returns the network's answers for X, which must not have changed
	function calibrate(w, X) {
		let o = 0;
		const t = (n) => w.subarray(o, (o += n)),
			first = t(200 * C),
			bn = KS.concat([0]).map(() => ({ g: t(C), b: t(C) })),
			dw = KS.map((ks) => ks.map((k) => ({ k, g: C / ks.length, w: t((k * C) / ks.length) })));
		dw.flat().forEach((d) => {
			d.b = t(d.g);
		});
		const pw = KS.map(() => t(C * C)),
			dense = t(C),
			bias = t(1);
		bn.forEach((b) => {
			b.m = t(C);
			b.v = t(C);
		});
		const norm = (Z, b, set) => {
			if (set)
				for (let c = 0; c < C; c++) {
					let s = 0,
						q = 0,
						n = 0;
					for (const z of Z)
						for (let i = c; i < z.length; i += C) {
							s += z[i];
							q += z[i] ** 2;
							n++;
						}
					const m = s / n,
						v = q / n - m * m;
					b.m[c] = m;
					b.v[c] = v;
					b.g[c] = Math.sqrt(v + EPS);
					b.b[c] += m;
				}
			return Z.map((z) =>
				z.map((v, i) => {
					const c = i % C;
					return Math.max(0, ((v - b.m[c]) * b.g[c]) / Math.sqrt(b.v[c] + EPS) + b.b[c]);
				}),
			);
		};
		// the network, one layer at a time over all the windows
		const run = (set) => {
			let Z = X.map((x) => {
				const T = Math.floor((x.length / 40 - 5) / 3) + 1,
					y = new Float32Array(T * C);
				for (let i = 0; i < T; i++)
					for (let k = 0; k < 200; k++) {
						const v = x[i * 120 + k];
						if (v) for (let c = 0; c < C; c++) y[i * C + c] += v * first[k * C + c];
					}
				return y;
			});
			Z = norm(Z, bn[0], set);
			KS.forEach((ks, l) => {
				const K = Math.max(...ks);
				Z = norm(
					Z.map((x) => {
						const T = x.length / C - K + 1,
							d = new Float32Array(T * C),
							y = new Float32Array(T * C);
						let c0 = 0;
						for (const { k, g, w, b } of dw[l]) {
							for (let i = 0; i < T; i++)
								for (let c = 0; c < g; c++) {
									let s = b[c];
									for (let j = 0; j < k; j++) s += x[(i + K - k + j) * C + c0 + c] * w[j * g + c];
									d[i * C + c0 + c] = s;
								}
							c0 += g;
						}
						for (let i = 0; i < T; i++)
							for (let k = 0; k < C; k++) {
								const v = d[i * C + k];
								for (let c = 0; c < C; c++) y[i * C + c] += v * pw[l][k * C + c];
							}
						return y;
					}),
					bn[l + 1],
					set,
				);
			});
			return Z.map((z) => {
				let s = bias[0];
				for (let c = 0; c < C; c++) s += z[z.length - C + c] * dense[c];
				return s;
			});
		};
		return run(true);
	}
	root.calibrate = calibrate;
	if (typeof module !== 'undefined') module.exports = { calibrate };
})(globalThis);
