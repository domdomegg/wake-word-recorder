'use strict';
// ---------- microphone, and making sense of what it hears
const $ = (s) => document.querySelector(s),
	SR = 16000,
	FR = 0.02;
let ctx,
	stream,
	node,
	frames = [],
	floorHist = [],
	cap = null,
	micSettings = {};
const rms = (a) => {
	let s = 0;
	for (const v of a) s += v * v;
	return 20 * Math.log10(Math.sqrt(s / a.length) + 1e-7);
};
const pct = (a, p) => {
	const s = [...a].sort((x, y) => x - y);
	return s[Math.min(s.length - 1, Math.floor(p * s.length))] ?? -90;
};
async function micOn() {
	if (!navigator.mediaDevices?.getUserMedia) throw Error(t('micHttps'));
	stream?.getTracks().forEach((t) => t.stop());
	await ctx?.close().catch(() => {});
	ctx = new AudioContext();
	const resumed = ctx.resume();
	stream = await navigator.mediaDevices.getUserMedia({
		audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
	});
	await resumed;
	const tr = stream.getAudioTracks()[0],
		s = tr.getSettings();
	micSettings = {
		input_sample_rate: ctx.sampleRate,
		echoCancellation: s.echoCancellation ?? null,
		noiseSuppression: s.noiseSuppression ?? null,
		autoGainControl: s.autoGainControl ?? null,
	};
	tr.onended = () => lost();
	{
		const c = ctx;
		c.onstatechange = () => {
			if (c === ctx && c.state !== 'running') lost();
		};
	}
	const src = `registerProcessor('tap', class extends AudioWorkletProcessor { constructor() { super(); this.n = Math.round(sampleRate * ${FR}); this.b = new Float32Array(this.n); this.i = 0; }
    process([i]) { const x = i[0]; if (x) for (const v of x) { this.b[this.i++] = v; if (this.i === this.n) { this.port.postMessage(this.b, [this.b.buffer]); this.b = new Float32Array(this.n); this.i = 0; } } return true; } })`;
	const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
	await ctx.audioWorklet.addModule(url);
	URL.revokeObjectURL(url);
	node = new AudioWorkletNode(ctx, 'tap', { numberOfOutputs: 0 });
	node.port.onmessage = (e) => onFrame(e.data);
	ctx.createMediaStreamSource(stream).connect(node);
	frames = [];
	floorHist = [];
	navigator.wakeLock?.request('screen').catch(() => {});
}
const floor = () => pct(floorHist, 0.2);
// Every 20 ms of sound. Ends a take once the phrase can be complete and it's gone quiet.
function onFrame(f) {
	const level = rms(f);
	globalThis.onMic?.(f);
	const m = $('#meter');
	if (m) m.value = Math.max(0, Math.min(100, ((level + 75) / 60) * 100));
	frames.push(f);
	if (!cap && frames.length > 25) frames.shift();
	if (!cap?.speech && phase !== 'saved') {
		floorHist.push(level);
		if (floorHist.length > 400) floorHist.shift();
	} // how loud the room is, leaving out speech and our own sound
	if (!cap) return;
	cap.n++;
	cap.top = Math.max(cap.top - 0.02, level);
	const loud = level > Math.max(floor() + 9, cap.speech ? cap.top - 26 : -999); // well below your voice counts as quiet, even if the room got louder
	cap.run = loud ? cap.run + 1 : Math.max(0, cap.run - 1);
	if (!cap.speech) {
		if (cap.run >= 6) {
			cap.speech = true;
			cap.voiced = 6;
			paint();
		} else if (cap.n > 45 / FR) finish();
		else if (frames.length > 40) frames.shift();
		return;
	} // keeps 0.8 s from before the speech; waits 45 s, long enough to walk to another room
	cap.said++;
	if (loud) {
		cap.voiced++;
		cap.quiet = 0;
	} else cap.quiet++;
	if (cap.quiet * FR > (cap.voiced * FR >= cap.need ? 0.9 : 2.4) || cap.said > cap.max / FR) finish(); // wait longer if the phrase can't be finished yet: some people pause in the middle
}

// ---------- processing: resample to 16 kHz, find the speech, check it, trim with half a second either side
function resample(x, from) {
	if (from === SR) return x;
	const r = from / SR,
		n = Math.floor(x.length / r),
		y = new Float32Array(n),
		fc = Math.min(1, 1 / r) * 0.94,
		W = Math.ceil(24 * Math.max(1, r));
	for (let i = 0; i < n; i++) {
		const c = i * r,
			a = Math.max(0, Math.ceil(c - W)),
			b = Math.min(x.length - 1, Math.floor(c + W));
		let s = 0,
			g = 0;
		for (let k = a; k <= b; k++) {
			const t = (k - c) * fc,
				w = (t === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t)) * (0.5 + 0.5 * Math.cos((Math.PI * (k - c)) / W));
			s += x[k] * w;
			g += w;
		}
		y[i] = s / g;
	}
	return y;
}
// Samples lost to being too loud: at the top of the range, or stuck at one high value for several samples (some microphones limit lower down). Counted as if at 16 kHz.
function clipped(x, rate) {
	let n = 0,
		run = 1;
	for (let i = 1; i < x.length; i++) {
		const v = Math.abs(x[i]);
		if (v > 0.985) n++;
		run = x[i] === x[i - 1] && v > 0.3 ? run + 1 : 1;
		if (run === 4) n += 4;
		else if (run > 4) n++;
	}
	return (n * SR) / rate;
}
// How many words a phrase has. Chinese and Japanese don't put spaces between them, so the browser finds them
const wordsIn = (text) =>
	/^(zh|ja)/.test(LANG) && Intl.Segmenter
		? [...new Intl.Segmenter(LANG, { granularity: 'word' }).segment(text)].filter((s) => s.isWordLike).length
		: text.split(/\s+/).length;
function analyse(x, skip, text, lost) {
	const N = SR * FR,
		d = [];
	for (let i = 0; i + N <= x.length; i += N) d.push(rms(x.subarray(i, i + N)));
	const noise = pct(d, 0.1),
		top = pct(d, 0.95),
		th = noise + Math.max(6, (top - noise) * 0.3),
		on = d.map((v) => v > th),
		real = on.map((v, i) => v && on.slice(Math.max(0, i - 4), i + 5).filter(Boolean).length >= 5),
		b = real.lastIndexOf(true),
		voiced = real.filter(Boolean).length * FR;
	let a = real.indexOf(true);
	for (;;) {
		let e = a;
		while (real[e]) e++;
		let g = e;
		while (g < b && !real[g]) g++;
		if (a < 0 || g >= b || (e - a) * FR > 0.4 || (g - e) * FR < 0.5) break;
		a = g;
	} // a cough just before the phrase isn't part of it
	if (a < 0 || top - noise < 6 || voiced < Math.max(0.4, wordsIn(text) * 0.09)) return { noise: true }; // too short to be the phrase: a cough, a door
	if (lost > 2) return { bad: t('whyClipped') };
	const s = Math.max(0, a * N - SR / 2),
		e = Math.min(x.length, (b + 1) * N + SR / 2),
		speech = pct(
			d.slice(a, b + 1).filter((v, i) => real[a + i]),
			0.8,
		),
		warn = [];
	return {
		pcm: x.slice(s, e),
		duration: (e - s) / SR,
		speech_start: (a * N - s) / SR,
		speech_end: ((b + 1) * N - s) / SR,
		level_db: speech,
		noise_db: noise,
		warnings: warn,
	};
}
const wav = (pcm) => {
	const b = new DataView(new ArrayBuffer(44 + pcm.length * 2)),
		t = (o, s) => [...s].forEach((c, i) => b.setUint8(o + i, c.charCodeAt(0)));
	t(0, 'RIFF');
	b.setUint32(4, 36 + pcm.length * 2, true);
	t(8, 'WAVEfmt ');
	b.setUint32(16, 16, true);
	b.setUint16(20, 1, true);
	b.setUint16(22, 1, true);
	b.setUint32(24, SR, true);
	b.setUint32(28, SR * 2, true);
	b.setUint16(32, 2, true);
	b.setUint16(34, 16, true);
	t(36, 'data');
	b.setUint32(40, pcm.length * 2, true);
	pcm.forEach((v, i) => b.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, Math.round(v * 32767))), true));
	return new Uint8Array(b.buffer);
};

// ---------- an uncompressed zip, written by hand
const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
		for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
		return n >>> 0;
	}),
	crc = (b) => {
		let c = ~0;
		for (const v of b) c = CRC[(c ^ v) & 255] ^ (c >>> 8);
		return ~c >>> 0;
	};
function zip(files) {
	const out = [],
		dir = [];
	let off = 0,
		dl = 0;
	for (const [name, data] of files) {
		const n = new TextEncoder().encode(name),
			c = crc(data),
			h = (sig, central) => {
				const d = new DataView(new ArrayBuffer(central ? 46 : 30));
				let o = 0;
				const a = (v, s) => {
					s === 4 ? d.setUint32(o, v, true) : d.setUint16(o, v, true);
					o += s;
				};
				a(sig, 4);
				if (central) a(20, 2);
				a(20, 2);
				a(0x800, 2);
				a(0, 2);
				a(0, 2);
				a(0x5a21, 2);
				a(c, 4);
				a(data.length, 4);
				a(data.length, 4);
				a(n.length, 2);
				a(0, 2);
				if (central) {
					a(0, 2);
					a(0, 2);
					a(0, 2);
					a(0, 4);
					a(off, 4);
				}
				return new Uint8Array(d.buffer);
			};
		const l = h(0x04034b50, false),
			k = h(0x02014b50, true);
		out.push(l, n, data);
		dir.push(k, n);
		off += l.length + n.length + data.length;
		dl += k.length + n.length;
	}
	const e = new DataView(new ArrayBuffer(22));
	e.setUint32(0, 0x06054b50, true);
	e.setUint16(8, files.length, true);
	e.setUint16(10, files.length, true);
	e.setUint32(12, dl, true);
	e.setUint32(16, off, true);
	return new Blob([...out, ...dir, new Uint8Array(e.buffer)], { type: 'application/zip' });
}
