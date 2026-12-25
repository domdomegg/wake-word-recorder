// ---------- the Model step: check the recordings, train on everyone's, compare
let worker = null,
	model = null,
	making = null,
	fault = null,
	choice = store.get('donate', null),
	answered = false,
	left = 0;
globalThis.TRAIN_OPTIONS ??= {};
// what we keep between visits, in its own database: the finished model, and a half-finished one
const vault = {
	db: null,
	open: () =>
		new Promise((r) => {
			try {
				const q = indexedDB.open('wake-word-model', 1);
				q.onupgradeneeded = () => q.result.createObjectStore('kept');
				q.onsuccess = () => r((vault.db = q.result));
				q.onerror = () => r(null);
			} catch {
				r(null);
			}
		}),
	go: (f) =>
		new Promise((r) => {
			if (!vault.db) return r(undefined);
			try {
				const t = vault.db.transaction('kept', 'readwrite'),
					q = f(t.objectStore('kept'));
				t.oncomplete = () => r(q.result);
				t.onerror = t.onabort = () => r(undefined);
			} catch {
				r(undefined);
			}
		}),
	get: (k) => vault.go((s) => s.get(k)),
	set: (k, v) => vault.go((s) => s.put(v, k)),
	del: (k) => vault.go((s) => s.delete(k)),
};
const VERSION = 4,
	signature = (cs) => cs.map((c) => c.id + ':' + c.pcm.length).join('|') + '#' + VERSION + JSON.stringify(TRAIN_OPTIONS),
	stopWorker = () => {
		worker?.terminate();
		worker = null;
		making = null;
		document.title = t('title');
		tabLabel();
	};
const tabLabel = () => {
	const b = $('#tab-model'),
		text = making ? `${t('stepModel')} ${Math.round(making.v)}%` : t('stepModel');
	if (b.lastChild.textContent !== text) b.lastChild.textContent = text;
};
function ask(msg, onmsg) {
	if (!worker) {
		try {
			worker = new Worker(SITE + 'engine/worker.js');
		} catch {
			return failed({ reason: 'download' });
		}
	}
	const w = worker;
	w.onmessage = (e) => {
		if (w === worker) e.data.type === 'failed' ? failed(e.data) : onmsg(e.data);
	};
	w.onerror = (e) => {
		e.preventDefault?.();
		if (w === worker) failed({ reason: 'download', detail: e.message });
	};
	w.postMessage(msg);
}
function failed(e) {
	stopWorker();
	console.warn('model:', e.reason, e.detail || '');
	fault = e;
	if (tab === 'model') {
		shown = '';
		render();
	} else toast(t('failOther'), t('see'), () => show('model'));
}
addEventListener('beforeunload', (e) => {
	if (worker) e.preventDefault();
});

// Straight from the recordings to a model. Unusable ones are left out; it only stops if too few are left
function make() {
	if (making) return show('model');
	stopTry();
	fault = null;
	const cs = all().sort((a, b) => a.at - b.at);
	cs.forEach((c) => {
		c.why = '';
	});
	if (anyone() < MIN_WAKE) return show('model');
	making = { v: 0, what: 'phaseCheck', eta: null, began: Date.now() };
	answered = false;
	show('model');
	ask({ cmd: 'check', clips: cs.map((c) => ({ x: c.pcm, start: c.speech_start, wake: c.kind === 'wake', person: c.person })) }, (m) => {
		if (m.type === 'progress') return say(m.done * 4, 'phaseCheck');
		if (m.type !== 'checked') return;
		m.result.forEach((r, i) => {
			const c = cs[i];
			if (c.kind !== 'wake') {
				if (r.cost < 0.36 && r.sure > 3.5) c.why = t('badWake');
				return;
			}
			c.end = r.end;
			c.again = r.again;
			c.why = !r.ok
				? t('badWake')
				: r.end > c.pcm.length / SR - 0.1
					? t('badCut')
					: r.end - (c.speech_start || 0) < 0.25
						? t('badStart')
						: '';
			if (c.why) save(c);
		});
		left = cs.filter((c) => c.why).length;
		if (anyone() >= MIN_WAKE) return train(cs.filter((c) => !c.why));
		stopWorker();
		fault = { reason: 'few', n: cs.length };
		render();
	});
}
async function train(cs) {
	const sig = signature(cs),
		half = await vault.get('half'),
		resume = half?.sig === sig ? half.state : null;
	making ||= { v: 0, what: 'phaseCopies', eta: null };
	making.n = cs.length;
	const t0 = Date.now();
	let t1 = 0;
	navigator.wakeLock?.request('screen').catch(() => {});
	ask(
		{
			cmd: 'train',
			recordings: cs.map((c) => ({ x: c.pcm, wake: c.kind === 'wake', end: c.end, again: c.again })),
			options: TRAIN_OPTIONS,
			resume,
		},
		async (m) => {
			// time left: making copies and training take about as long as each other, so the first gives a fair guess for both
			if (m.type === 'progress') {
				const f = m.done / (m.total || 2e7);
				if (m.phase === 'download') {
					t1 = Date.now();
					say(4 + f * 6, 'phaseDownload');
				}
				if (m.phase === 'prepare') {
					t1 ||= Date.now();
					const whole = (Date.now() - t1) / 1000 / Math.max(f, 0.02);
					say(10 + f * 40, 'phaseCopies', f > 0.04 ? whole * (1 - f) + whole * RATIO : null);
				}
				if (m.phase === 'train') say(50 + f * 50, 'phaseTrain', m.left);
			}
			if (m.type === 'checkpoint')
				vault.set('half', {
					sig,
					state: m.state,
					ids: cs.map((c) => c.id),
					ends: Object.fromEntries(cs.map((c) => [c.id, [c.end, c.again]])),
				});
			if (m.type === 'trained') {
				model = {
					file: m.file,
					clips: cs.length,
					ids: cs.map((c) => c.id),
					who: [...new Set(cs.map((c) => nameOf(c.person)))].filter(Boolean),
					left,
					made: Date.now(),
					ask: choice == null,
					seconds: (Date.now() - t0) / 1000,
					parts: m.seconds,
				};
				stopWorker();
				await vault.set('model', model);
				vault.del('half');
				if (tab === 'model') {
					shown = '';
					render();
				} else toast(t('modelMade'), t('see'), () => show('model'));
			}
		},
	);
}
const RATIO = 1.1;
function say(v, what, eta = null) {
	if (!making) return;
	Object.assign(making, { v, what, eta });
	document.title = `${Math.round(v)}% · ${t('title')}`;
	tabLabel();
	const bar = $('#makeBar');
	if (!bar) return;
	bar.value = v;
	const left =
			eta == null ? t('timeFirst') : eta < 50 ? t('timeSecs') : eta < 90 ? t('timeMin') : t('timeMins', { n: Math.round(eta / 60) }),
		text = left + '.';
	if ($('#makeTime').textContent !== text) $('#makeTime').textContent = text;
	if (eta != null)
		['stay', 'leave'].forEach((k, i) => {
			$('#makeAdvice').children[i].style.visibility = i === +(eta > 150) ? 'visible' : 'hidden';
		});
}
const names = (who) => new Intl.ListFormat(LANG).format(who),
	byline = (m) => {
		const when = ago(m.made);
		return t(when ? 'madeAgo' : 'madeOf', { ago: when, n: m.clips, who: m.who?.length ? t('madeBy', { who: names(m.who) }) : '' });
	};
function modelStep() {
	stopTry();
	if (making) {
		view(
			'making',
			el('h1', {}, t('makingTitle')),
			el('ha-progress-bar', { id: 'makeBar', label: t('makingTitle'), value: making.v }),
			el('p', { id: 'makeTime', role: 'status' }),
			el('div', { id: 'makeAdvice' }, P_('stay'), P_('leave')),
		);
		const q = donate();
		$('#below').replaceChildren(...(q ? [el('ha-card', {}, el('div', { class: 'card-content' }, q))] : []));
		return say(making.v, making.what, making.eta);
	}
	if (fault) {
		const few = fault.reason === 'few',
			T = { memory: ['failMemory', 'failMemoryText'], download: ['failLoad', 'failLoadText'], few: ['tooFew', 'tooFewText'] }[
				fault.reason
			] || ['failOther', 'failOtherText'];
		return view(
			'fault',
			el('h1', { id: 'fault' }, t(T[0])),
			P_(T[1], { bad: left, n: fault.n, min: MIN_WAKE }),
			few
				? btn(
						t('recordMore'),
						() => {
							fault = null;
							begin(nextBatch() || 'extra');
						},
						'main',
						'mdiMicrophone',
						'big',
					)
				: btn(t('tryAgain'), make, 'main', null, 'big'),
			few || !all().length ? null : getRec(),
		);
	}
	if (model?.ask && choice == null) return view('askFirst', el('h1', {}, t('modelMade')), P_('askFirst'), donate()); // whoever finished before answering is asked before seeing it
	if (model) return compare();
	const n = anyone();
	if (n < MIN_WAKE)
		return view(
			'nomodel',
			el('h1', {}, t('modelEmpty')),
			P_('modelEmptyText', { n: MIN_WAKE }),
			btn(t(n ? 'carryOn' : 'start'), () => begin(nextBatch() || 'extra'), 'main', 'mdiMicrophone', 'big'),
			n ? getRec() : null,
		);
	view('canmake', el('h1', {}, t('readyTitle')), P_('modelReadyText', { n }), btn(t('makeModel'), make, 'main', null, 'big'), getRec());
}
const getRec = () => btn(t('download'), everything, 'plain', 'mdiDownload', 'getZip');

// ---------- compare: both models listen to the live microphone, on this page
let listening = null;
function stopTry() {
	listening = null;
	globalThis.onMic = null;
}
// the same resampler as the recorder, but carrying on from one 20 ms block to the next
function resampler(from) {
	if (from === SR) return (x) => x;
	const r = from / SR,
		fc = Math.min(1, 1 / r) * 0.94,
		W = Math.ceil(24 * Math.max(1, r));
	let buf = new Float32Array(W * 2),
		base = -buf.length,
		next = 0;
	return (x) => {
		const b = new Float32Array(buf.length + x.length);
		b.set(buf);
		b.set(x, buf.length);
		buf = b;
		const out = [];
		for (; ; next++) {
			const c = next * r,
				hi = Math.floor(c + W);
			if (hi >= base + buf.length) break;
			let s = 0,
				g = 0;
			for (let k = Math.ceil(c - W); k <= hi; k++) {
				const t = (k - c) * fc,
					w = (t === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t)) * (0.5 + 0.5 * Math.cos((Math.PI * (k - c)) / W));
				s += (buf[k - base] || 0) * w;
				g += w;
			}
			out.push(s / g);
		}
		const keep = Math.floor(next * r) - W - 2;
		if (keep > base) {
			buf = buf.slice(keep - base);
			base = keep;
		}
		return Float32Array.from(out);
	};
}
const CUTOFF = 0.85 /* the official model's own setting too, from its okay_nabu.json */,
	HEAR = ['nabu.js', 'features.js', 'tflite.js'];
// One screen: what the model is, trying it, getting it, and improving it. How to install it is in a card below
async function compare() {
	const on = ctx?.state === 'running',
		newer = model.ids ? fresh() : 0,
		card = (id, name) => {
			const bar = el('ha-bar', { value: 0 }),
				n = el('b', {}, '0'),
				wrap = el(
					'div',
					{ class: 'ear', id },
					el('div', { class: 'earTop' }, el('span', {}, name), el('span', { class: 'muted' }, t('woke'), n)),
					bar,
				);
			return { wrap, bar, n, count: 0, probs: [], quiet: 0 };
		},
		mine = card('mine', t('yours')),
		stock = card('stock', t('standard')),
		said = el('p', { role: 'status', class: 'sr' }),
		oops = el('div', { id: 'tryNote', role: 'status' });
	const start = async () => {
		const no = await needMic(oops);
		if (!no) {
			if (tab === 'model' && oops.isConnected) compare();
		} else if (no !== 'busy') oops.replaceChildren(refused(no));
	};
	view(
		'compare',
		el('h1', {}, t('modelMade')),
		live('p', { id: 'facts' }, () => byline(model)),
		model.left ? muted(t('leftOutNote', { n: model.left })) : null,
		newer ? el('p', { id: 'newer' }, t('newer', { n: newer }), ' ', linkish(t('makeAgain'), make, 'makeAgain')) : null,
		el(
			'section',
			{ class: 'route', 'aria-labelledby': 'tryTitle' },
			el('h2', { id: 'tryTitle' }, t('compareTitle')),
			on ? muted(t('compareText')) : null,
			on ? [mine.wrap, stock.wrap, said] : btn(t('listen'), start, 'second', 'mdiMicrophone', 'listen'),
			oops,
		),
		el('p', { id: 'notEnough' }, t('notEnough'), ' ', linkish(t('addPerson'), addPerson, 'addPerson')),
		btn(t('improve'), () => show('record'), 'second', 'mdiMicrophone', 'improve'),
		btn(t('download'), everything, 'main', 'mdiDownload', 'getZip'),
	);
	$('#below').replaceChildren(...(gift ? [el('ha-card', {}, el('div', { class: 'card-content' }, giftBox()))] : []), install());
	if (!on) return;
	const me = (listening = {});
	try {
		await Promise.all(HEAR.map((s) => script(SITE + 'engine/' + s)));
		if (listening !== me) return;
		const wasm = await file('engine/nabu.wasm'),
			fe = await Features.create(await file('engine/features.wasm'));
		mine.net = await Nabu.create(wasm);
		mine.net.weights = Tflite.read(model.file);
		stock.net = await Nabu.create(wasm);
		stock.net.weights = Tflite.read(await file('data/template.tflite'));
		if (listening !== me) return;
		const s = fe.stream(),
			rs = resampler(ctx.sampleRate),
			ring = new Float32Array(161 * 40);
		let n = 0,
			seen = 0;
		globalThis.onMic = (f) => {
			if (listening !== me) return;
			const rows = toF(to8(fe.push(s, rs(f))));
			for (let i = 0; i < rows.length; i += 40) {
				ring.copyWithin(0, 40);
				ring.set(rows.subarray(i, i + 40), 160 * 40);
				seen++;
				if (++n % 3) continue;
				for (const c of [mine, stock]) {
					c.probs.push(seen < 161 ? 0 : 1 / (1 + Math.exp(-c.net.logits(ring)[0])));
					if (c.probs.length > 5) c.probs.shift();
					const v = c.probs.reduce((a, b) => a + b) / 5;
					c.bar.value = v * 100;
					if (c.quiet > 0) c.quiet--;
					if (v > CUTOFF && !c.quiet) {
						c.quiet = 67;
						c.n.textContent = ++c.count;
						c.wrap.classList.add('woke');
						setTimeout(() => c.wrap.classList.remove('woke'), 900);
						if (c === mine) {
							navigator.vibrate?.(60);
							said.textContent = t('wokeLive', { n: c.count });
						}
					}
				}
			}
		};
		globalThis.heard = () => ({ mine: mine.count, stock: stock.count });
	} catch (e) {
		stopTry();
		console.warn('compare:', e.message);
		oops.replaceChildren(el('ha-alert', { alertType: 'error' }, t('failLoadText')));
	}
}

// ---------- installing
const NAME = 'okay_nabu_personal',
	YAML = `micro_wake_word:\n  models:\n    - id: !extend okay_nabu\n      model: ${NAME}.json\n`;
const manifest = () =>
	JSON.stringify(
		{
			type: 'micro',
			wake_word: WAKE,
			author: 'Trained in the browser from my own recordings',
			website: 'https://www.home-assistant.io',
			model: NAME + '.tflite',
			trained_languages: [
				...new Set(
					all()
						.filter((c) => model?.ids?.includes(c.id))
						.map((c) => c.lang),
				),
			]
				.sort()
				.concat(model?.ids?.some((id) => clips[id]) ? [] : [LANG]),
			version: 2,
			micro: {
				probability_cutoff: CUTOFF,
				feature_step_size: 10,
				sliding_window_size: 5,
				tensor_arena_size: 37000,
				minimum_esphome_version: '2024.7.0',
			},
		},
		null,
		2,
	) + '\n';
function everything() {
	const enc = (s) => new TextEncoder().encode(s),
		dir = 'okay-nabu/',
		files = recordingFiles().map(([n, d]) => [`${dir}recordings/${n}`, d]);
	if (model)
		files.unshift(
			[
				dir + 'README.md',
				enc(t('readme', { n: model.clips, who: model.who?.length ? model.who.join(', ') : t('me'), yaml: '```yaml\n' + YAML + '```\n' })),
			],
			[`${dir}model/${NAME}.tflite`, model.file],
			[`${dir}model/${NAME}.json`, enc(manifest())],
		);
	download(model ? 'okay-nabu-model.zip' : 'okay-nabu-recordings.zip', zip(files));
}
function install() {
	const code = el('pre', { tabIndex: 0, 'aria-label': t('adv2') }, YAML),
		copied = copyBtn(YAML, code);
	return el(
		'ha-card',
		{ id: 'install' },
		el(
			'div',
			{ class: 'card-content ask' },
			el('h2', {}, t('installTitle')),
			P_('downloadText'),
			el('section', { class: 'route' }, el('h3', {}, t('simple')), P_('simpleText')),
			el(
				'ha-expansion-panel',
				{ id: 'advanced', header: t('advanced'), outlined: true },
				P_('adv0'),
				el('ol', {}, el('li', {}, t('adv1')), el('li', {}, t('adv2'), code, copied), el('li', {}, t('adv3'))),
				muted(t('advUndo')),
			),
		),
	);
}
// a page closed half way through training just carries on
async function resumeModel() {
	await vault.open();
	const [half, m] = [await vault.get('half'), await vault.get('model')];
	model = m || null;
	if (half?.ids.every((id) => clips[id])) {
		const cs = half.ids.map((id) => clips[id]);
		cs.forEach((c) => {
			[c.end, c.again] = half.ends[c.id] || [];
		});
		if (half.sig === signature(cs)) {
			tab = 'model';
			making = { v: 50, what: 'phaseCopies', eta: null };
			render();
			return train(cs);
		}
		vault.del('half');
	}
	if (model) {
		tab = 'model';
	}
	render();
}
