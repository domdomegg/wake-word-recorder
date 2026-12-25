// All the heavy work, off the page's own thread: checking recordings, making copies, training, writing the model file.
importScripts('nabu.js', 'features.js', 'augment.js', 'check.js', 'calibrate.js', 'trainer.js', 'tflite.js');
const get = async (path, onbyte) => {
	const r = await fetch(new URL(path, location.href));
	if (!r.ok) throw Error('download');
	if (!onbyte) return new Uint8Array(await r.arrayBuffer());
	const rd = r.body.getReader(),
		total = +r.headers.get('content-length') || 0,
		parts = [];
	let n = 0;
	for (;;) {
		const { done, value } = await rd.read();
		if (done) break;
		parts.push(value);
		n += value.length;
		onbyte(n, total);
	}
	const o = new Uint8Array(n);
	n = 0;
	for (const p of parts) {
		o.set(p, n);
		n += p.length;
	}
	return o;
};
let engine;
const load = async () =>
	(engine ||= {
		fe: await Features.create(await get('features.wasm')),
		wasm: await get('nabu.wasm'),
		start: JSON.parse(new TextDecoder().decode(await get('../data/start.json'))).weights,
		listen: new Float32Array((await get('../data/listen.bin')).buffer),
		template: await get('../data/template.tflite'),
	});
const newNet = async (w) => {
	const n = await Nabu.create(engine.wasm);
	n.weights = w;
	return n;
};
const post = (type, d = {}, tr = []) => postMessage({ type, ...d }, tr);
onmessage = async ({ data: q }) => {
	try {
		await load();
		// each person's recordings are compared with their own, not with someone else's
		if (q.cmd === 'check') {
			const net = await newNet(engine.listen),
				out = [];
			let done = 0;
			for (const who of new Set(q.clips.map((c) => c.person))) {
				const ix = q.clips.map((c, i) => i).filter((i) => q.clips[i].person === who),
					g = findAll(
						net,
						engine.fe,
						ix.map((i) => q.clips[i]),
					);
				let r;
				while (!(r = g.next()).done) post('progress', { phase: 'check', done: (done + r.value * ix.length) / q.clips.length, total: 1 });
				done += ix.length;
				ix.forEach((i, k) => {
					out[i] = r.value[k];
				});
			}
			post('checked', { result: out });
		}
		if (q.cmd === 'train') {
			const o = { ...DEFAULTS, ...q.options },
				bg = await unpackBackground(
					await get('../data/background.bin', (n, t) => post('progress', { phase: 'download', done: n, total: t })),
				),
				pools = { alike: bg.alike, speech: bg.speech },
				t0 = performance.now();
			let last = 0;
			const g = prepare(new Augmenter(bg.bank), engine.fe, cut(q.recordings), o, pools);
			let r;
			while (!(r = g.next()).done)
				if (performance.now() - last > 200) {
					last = performance.now();
					post('progress', { phase: 'prepare', done: r.value, total: 1 });
				}
			const tr = new Trainer(
				await newNet(engine.start ? new Float32Array((await get('../data/' + engine.start)).buffer) : Tflite.read(engine.template)),
				pools,
				o,
			);
			if (q.resume) tr.load(q.resume);
			else if (!engine.start) tr.calibrate();
			const from = tr.done,
				t1 = performance.now();
			let loss = 0;
			while (tr.done < o.steps) {
				loss = loss * 0.98 + tr.step() * 0.02;
				if (!Number.isFinite(loss)) throw Error('diverged');
				if (performance.now() - last > 250) {
					last = performance.now();
					post('progress', {
						phase: 'train',
						done: tr.done,
						total: o.steps,
						left: (((last - t1) / (tr.done - from)) * (o.steps - tr.done)) / 1000,
					});
				}
				if (tr.done % 100 === 0) post('checkpoint', { state: tr.save() });
			}
			const file = finish(tr, engine.template);
			post('trained', { file, seconds: { prepare: (t1 - t0) / 1000, train: (performance.now() - t1) / 1000 } });
		}
	} catch (e) {
		post('failed', {
			reason:
				/memory|allocation|Array buffer|Invalid typed array length/i.test(e.message) || e instanceof RangeError
					? 'memory'
					: /download|fetch|network|load/i.test(e.message)
						? 'download'
						: 'other',
			detail: String(e.stack || e).slice(0, 600),
		});
	}
};
