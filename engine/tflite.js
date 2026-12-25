// Reads and writes the Voice PE's model file (streaming, 8-bit .tflite) without TensorFlow. The network never changes shape, so the official file is used as a
// template: every weight, scale and activation range is overwritten in place. Checked against the real TensorFlow Lite interpreter by ../test/check_export.py.
((root) => {
	const C = 64,
		KS = [[3], [5, 9], [7, 13], [9, 15], [17]],
		EPS = 1e-3,
		NTRAIN = 37569;
	const views = (w) => {
		let o = 0;
		const t = (n) => w.subarray(o, (o += n)),
			v = { first: t(200 * C), bn: [], dw: [], pw: [] };
		for (let i = 0; i < 6; i++) v.bn.push({ gamma: t(C), beta: t(C) });
		KS.forEach((ks) => v.dw.push(ks.map((k) => ({ k, g: C / ks.length, w: t((k * C) / ks.length) }))));
		v.dw.forEach((l) => l.forEach((d) => (d.b = t(d.g))));
		for (let i = 0; i < 5; i++) v.pw.push(t(C * C));
		v.dense = t(C);
		v.bias = t(1);
		v.bn.forEach((b) => {
			b.mean = t(C);
			b.var = t(C);
		});
		return v;
	};
	function open(bytes) {
		const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.length),
			u32 = (o) => d.getUint32(o, true),
			field = (t, i) => {
				const vt = t - d.getInt32(t, true),
					o = 4 + 2 * i,
					r = o < d.getUint16(vt, true) ? d.getUint16(vt + o, true) : 0;
				return r && t + r;
			},
			ref = (t, i) => {
				const f = field(t, i);
				return f && f + u32(f);
			},
			at = (v, i) => {
				const p = v + 4 + 4 * i;
				return p + u32(p);
			};
		if (String.fromCharCode(...bytes.subarray(4, 8)) !== 'TFL3') throw Error('not a .tflite file');
		const m = u32(0),
			bufs = ref(m, 4),
			ts = ref(at(ref(m, 2), 0), 0),
			out = [];
		for (let i = 0; i < u32(ts); i++) {
			const t = at(ts, i),
				nm = ref(t, 3),
				q = ref(t, 4),
				bf = field(t, 2),
				data = ref(at(bufs, bf ? u32(bf) : 0), 0),
				sc = q && ref(q, 2),
				zp = q && ref(q, 3);
			out.push({
				name: new TextDecoder().decode(bytes.subarray(nm + 4, nm + 4 + u32(nm))),
				data: data && data + 4,
				scale: sc && sc + 4,
				n: sc ? u32(sc) : 0,
				zp: zp && zp + 4,
			});
		}
		const find = (n) =>
				out.find((t) => t.data && t.n && (t.name === n || t.name.startsWith(n + ';'))) ||
				(() => {
					throw Error('missing ' + n);
				})(),
			act = (n) =>
				out.find((t) => !t.data && t.n === 1 && t.name.startsWith(n)) ||
				(() => {
					throw Error('missing ' + n);
				})();
		return {
			d,
			all: out,
			find,
			act,
			relu: (i) => act(`model_1/activation_${6 + i}/Relu`),
			dw: (i) => act(`model_1/depthwise_conv2d_${[8, 9, 11, 13, 15][i]}/BiasAdd`),
			logit: act('model_1/dense_1/MatMul;'),
			input: act('serving_default_input_audio'),
		};
	}
	// The layers in one table: names, sizes, and where weight (channel c, index k) sits in our flat array and in the file
	const layers = (v, f) => {
		const L = [
			{
				w: 'model_1/stream_6/conv2d_6/Conv2D',
				b: 'model_1/batch_normalization_6/FusedBatchNormV3',
				in: f.input,
				c: C,
				n: 200,
				a: v.first,
				i: (c, k) => k * C + c,
				o: (c, k) => c * 200 + k,
				bn: v.bn[0],
			},
		];
		let di = 8;
		KS.forEach((ks, i) => {
			v.dw[i].forEach((l) => {
				const n = `model_1/depthwise_conv2d_${di++}`;
				L.push({
					w: n + '/depthwise',
					b: n + '/BiasAdd/ReadVariableOp',
					in: f.relu(i),
					c: l.g,
					n: l.k,
					a: l.w,
					i: (c, k) => k * l.g + c,
					o: (c, k) => k * l.g + c,
					bias: l.b,
				});
			});
			L.push({
				w: `model_1/conv2d_${7 + i}/Conv2D`,
				b: `model_1/batch_normalization_${7 + i}/FusedBatchNormV3`,
				in: f.dw(i),
				c: C,
				n: C,
				a: v.pw[i],
				i: (c, k) => k * C + c,
				o: (c, k) => c * C + k,
				bn: v.bn[i + 1],
			});
		});
		L.push({
			w: 'model_1/dense_1/MatMul',
			b: 'model_1/dense_1/BiasAdd/ReadVariableOp',
			in: f.relu(5),
			c: 1,
			n: C,
			a: v.dense,
			i: (c, k) => k,
			o: (c, k) => k,
			bias: v.bias,
		});
		return L;
	};
	const even = (v) => {
		const f = Math.floor(v),
			r = v - f;
		return r > 0.5 || (r === 0.5 && f % 2) ? f + 1 : f;
	};
	// ranges: Float32Array(24) of [min, max] per activation, gathered by Nabu.logits(x, B, ranges)
	function write(template, weights, ranges) {
		const bytes = template.slice(),
			f = open(bytes),
			{ d } = f,
			v = views(weights),
			rs = (t) => d.getFloat32(t.scale, true);
		const acts = [...Array(6).keys()]
				.map((i) => f.relu(i))
				.concat(
					[0, 1, 2, 3, 4].map((i) => f.dw(i)),
					[f.logit],
				),
			plan = acts.map((t, i) => {
				const lo = Math.min(0, ranges[2 * i]),
					hi = Math.max(0, ranges[2 * i + 1]),
					s = Math.fround(Math.max(hi - lo, 1e-3) / 255);
				return { old: rs(t), s, z: Math.max(-128, Math.min(127, even(-128 - lo / s))) };
			});
		for (const t of f.all) if (!t.data && t.n === 1) t.next = plan.find((p) => p.old === rs(t));
		for (const t of f.all)
			if (t.next) {
				d.setFloat32(t.scale, t.next.s, true);
				d.setBigInt64(t.zp, BigInt(t.next.z), true);
			} // buffers, splits and joins share the scale of the layer that feeds them
		for (const l of layers(v, f)) {
			const W = f.find(l.w),
				Bi = f.find(l.b),
				sIn = rs(l.in),
				g = (c) => (l.bn ? l.bn.gamma[c] / Math.sqrt(l.bn.var[c] + EPS) : 1),
				bias = (c) => (l.bn ? l.bn.beta[c] - g(c) * l.bn.mean[c] : l.bias[c]);
			for (let c = 0; c < l.c; c++) {
				let m = 0;
				const k1 = g(c);
				for (let k = 0; k < l.n; k++) m = Math.max(m, Math.abs(l.a[l.i(c, k)] * k1));
				const s = Math.fround(m / 127) || 1e-9,
					sb = s * sIn;
				d.setFloat32(W.scale + 4 * c, s, true);
				d.setFloat32(Bi.scale + 4 * c, sb, true);
				for (let k = 0; k < l.n; k++) d.setInt8(W.data + l.o(c, k), Math.max(-127, Math.min(127, even((l.a[l.i(c, k)] * k1) / s))));
				d.setInt32(Bi.data + 4 * c, even(bias(c) / sb), true);
			}
		}
		return bytes;
	}
	// the weights a file really holds, as our flat array (batch norms already folded in), so "Try it" runs what will be installed
	function read(bytes) {
		const f = open(bytes),
			{ d } = f,
			w = new Float32Array(NTRAIN + 768),
			v = views(w);
		for (const b of v.bn) {
			b.gamma.fill(1);
			b.var.fill(1 - EPS);
		}
		for (const l of layers(v, f)) {
			const W = f.find(l.w),
				Bi = f.find(l.b),
				out = l.bn ? l.bn.beta : l.bias;
			for (let c = 0; c < l.c; c++) {
				const s = d.getFloat32(W.scale + 4 * Math.min(c, W.n - 1), true),
					sb = d.getFloat32(Bi.scale + 4 * Math.min(c, Bi.n - 1), true);
				for (let k = 0; k < l.n; k++) l.a[l.i(c, k)] = d.getInt8(W.data + l.o(c, k)) * s;
				out[c] = d.getInt32(Bi.data + 4 * c, true) * sb;
			}
		}
		return w;
	}
	// Is this a file write() could have made? Same length as the template, and nothing different outside the numbers write() changes. For opening files from elsewhere.
	function valid(bytes, template) {
		if (bytes?.length !== template.length) return false;
		const f = open(template),
			free = new Uint8Array(template.length),
			d = new DataView(bytes.buffer, bytes.byteOffset, bytes.length),
			scales = [];
		const allow = (o, n) => free.fill(1, o, o + n),
			scale = (o, n) => {
				allow(o, 4 * n);
				for (let i = 0; i < n; i++) scales.push(o + 4 * i);
			};
		for (const t of f.all)
			if (!t.data && t.n === 1) {
				scale(t.scale, 1);
				allow(t.zp, 8);
			}
		for (const l of layers(views(new Float32Array(NTRAIN + 768)), f)) {
			const W = f.find(l.w),
				Bi = f.find(l.b);
			scale(W.scale, l.c);
			scale(Bi.scale, l.c);
			allow(W.data, l.c * l.n);
			allow(Bi.data, 4 * l.c);
		}
		for (let i = 0; i < bytes.length; i++) if (!free[i] && bytes[i] !== template[i]) return false;
		if (
			!scales.every((o) => {
				const v = d.getFloat32(o, true);
				return v > 0 && v < 1e4;
			})
		)
			return false;
		return f.all.every((t) => {
			if (t.data || t.n !== 1) return true;
			const z = d.getBigInt64(t.zp, true);
			return z >= -128n && z <= 127n;
		});
	}
	root.Tflite = { write, read, valid };
	if (typeof module !== 'undefined') module.exports = root.Tflite;
})(globalThis);
