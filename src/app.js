// ---------- the page: two steps (Record, Model) you can always move between
const SITE = new URL('.', location.href).href,
	PER_BATCH = 10,
	BATCHES = ['close', 'further', 'far'],
	ENOUGH = BATCHES.length * PER_BATCH,
	MIN_WAKE = 10;
let tab = 'record',
	phase = 'hub'; // phase of the Record step: hub (choosing what's next), rec, saved (the tick), off (microphone lost), blocked (not allowed to use it)
const el = (tag, props = {}, ...kids) => {
	const e = document.createElement(tag);
	for (const k in props) {
		if (props[k] == null) continue;
		if (k === 'class') e.className = props[k];
		else if (k.includes('-') || k === 'slot' || k === 'role') e.setAttribute(k, props[k]);
		else e[k] = props[k];
	}
	e.append(...kids.flat().filter((k) => k != null && k !== false));
	return e;
};
const icon = (name, slot) => el('ha-svg-icon', { path: ICON[name], slot }),
	P_ = (k, v) => el('p', {}, t(k, v)),
	muted = (text) => el('p', { class: 'muted' }, text);
// kind: main (one per screen), second, or plain
const btn = (text, onclick, kind = 'second', ic, id) =>
	el(
		'ha-button',
		{
			onclick,
			id: id || null,
			size: 'l',
			class: kind,
			appearance: kind === 'main' ? 'accent' : kind === 'second' ? 'filled' : 'plain',
			'data-press': kind === 'plain' ? null : kind,
		},
		ic && icon(ic, 'start'),
		text,
	);
const linkish = (text, onclick, id) => el('button', { class: 'link', onclick, id, type: 'button' }, text);
const actions = (B) =>
	el(
		'div',
		{ class: 'actions' },
		B.filter((b) => !b.classList.contains('main')),
		B.filter((b) => b.classList.contains('main')),
	);
let shown = '';
function view(key, ...nodes) {
	const v = $('#view'),
		h = nodes
			.flat()
			.map((n) => (n?.tagName === 'H1' ? n : n?.querySelector?.('.head > h1')))
			.find(Boolean);
	const L = nodes.flat().filter(Boolean),
		B = L.filter((n) => n.tagName === 'HA-BUTTON');
	v.replaceChildren(...L.filter((n) => !B.includes(n)), ...(B.length ? [actions(B)] : []));
	if (key !== shown) {
		if (shown) {
			hush();
			note('');
		}
		shown = key;
		if (h) {
			h.tabIndex = -1;
			if (view.moved) h.focus({ preventScroll: true });
		}
		if (view.moved) scrollTo(0, 0);
	}
	view.moved = true;
}
const note = (text, kind = 'warning') => {
	$('#note').replaceChildren(...(text ? [el('ha-alert', { alertType: kind }, text)] : []));
};
let toastOff = 0;
function toast(text, label, f) {
	clearTimeout(toastOff);
	$('#toast').replaceChildren(
		text,
		...(f
			? [
					el(
						'button',
						{
							onclick: () => {
								$('#toast').hidden = true;
								f();
							},
						},
						label,
					),
				]
			: []),
	);
	$('#toast').hidden = false;
	toastOff = setTimeout(hush, f ? 8000 : 4000);
}
const hush = () => {
	$('#toast').hidden = true;
};

// a dialog laid out as Home Assistant's are: close and title on top, buttons at the end, main one last
const shut = () => {
	const d = $('#dialog');
	d.onclose = null;
	d.close();
};
function dialog(title, step, nodes, buttons, onclose) {
	const d = $('#dialog');
	d.onkeydown = null;
	for (const b of buttons) {
		b.size = 'm';
		b.slot = b.classList.contains('main') ? 'primaryAction' : 'secondaryAction';
	}
	d.replaceChildren(
		el(
			'ha-dialog-header',
			{},
			el('ha-icon-button', { slot: 'navigationIcon', path: ICON.mdiClose, label: t('close'), onclick: () => d.close() }),
			el('span', { slot: 'title' }, title),
			step ? el('span', { slot: 'subtitle' }, step) : null,
		),
		el('div', { class: 'body' }, nodes),
		el('ha-dialog-footer', {}, buttons),
	);
	d.setAttribute('aria-label', title);
	d.onclose = () => {
		d.onclose = null;
		onclose?.();
	};
	if (!d.open) d.showModal();
	return d;
}

// "20 seconds ago", kept up to date. Recordings from before the page noted the time show nothing
const AGO = new Intl.RelativeTimeFormat(LANG, { numeric: 'auto' }),
	ago = (at) => {
		if (!(at > 1e12)) return '';
		const s = Math.max(0, (Date.now() - at) / 1000),
			[d, u] = s < 60 ? [s < 5 ? 0 : 1, 'second'] : s < 3600 ? [60, 'minute'] : s < 86400 ? [3600, 'hour'] : [86400, 'day'];
		return AGO.format(d && -Math.floor(s / d), u);
	};
const live = (tag, props, text) => el(tag, { ...props, 'data-live': '', live: text, textContent: text() });
setInterval(
	() =>
		document.querySelectorAll('[data-live]').forEach((e) => {
			const x = e.live();
			if (e.textContent !== x) e.textContent = x;
		}),
	5000,
);

// ---------- people and their recordings. Kept in this browser (IndexedDB), so a reload or a locked phone loses nothing
const store = {
	get: (k, d) => {
		try {
			return JSON.parse(localStorage[k]) ?? d;
		} catch {
			return d;
		}
	},
	set: (k, v) => {
		try {
			localStorage[k] = JSON.stringify(v);
		} catch {}
	},
};
let people = store.get('people', [{ id: '', name: '' }]),
	who = store.get('person', '');
if (!people.some((p) => p.id === who)) who = people[0].id;
const clips = {};
let db = null,
	saveFailed = false;
const openDb = () =>
	new Promise((r) => {
		try {
			const q = indexedDB.open('wake-word-recordings', 1);
			q.onupgradeneeded = () => q.result.createObjectStore('clips', { keyPath: 'id' });
			q.onsuccess = () => r(q.result);
			q.onerror = () => r(null);
		} catch {
			r(null);
		}
	});
const tx = (f) =>
		new Promise((ok, no) => {
			if (!db) return no(Error('no storage'));
			const x = db.transaction('clips', 'readwrite'),
				q = f(x.objectStore('clips'));
			x.oncomplete = () => ok(q.result);
			x.onerror = x.onabort = () => no(x.error);
		}),
	save = (c) =>
		tx((s) => s.put(c)).catch(() => {
			saveFailed = true;
		});
const OLD = { near: 'close', mid: 'further', far: 'far', move: 'far', more: 'extra', other: 'other' },
	tidy = (c, i = 0) => {
		c.person ??= '';
		c.batch ??= Object.hasOwn(OLD, c.position || '') ? OLD[c.position] : 'extra';
		c.at ??= i;
		c.why ??= '';
		c.lang ??= 'en';
		return c;
	}; // recordings made with earlier versions of the page
const all = () => Object.values(clips),
	of = (id = who) => all().filter((c) => c.person === id),
	wakes = (list) => list.filter((c) => c.kind === 'wake' && !c.why),
	nameOf = (id) => people.find((p) => p.id === id)?.name || (people.length > 1 ? t('me') : ''),
	batchName = (b) => ({ close: t('close_'), further: t('further'), far: t('far') })[b] || t('extra');
const count = (b) => wakes(of()).filter((c) => c.batch === b).length,
	nextBatch = () => (wakes(of()).length >= ENOUGH ? null : BATCHES.find((b) => count(b) < PER_BATCH)),
	started = (b) => count(b) > 0,
	doneOf30 = () => BATCHES.reduce((n, b) => n + Math.min(count(b), PER_BATCH), 0),
	anyone = () => wakes(all()).length;
const setWho = (id) => {
	who = id;
	store.set('person', id);
	ear = null;
	near = '';
	render();
};

// ---------- choosing the next phrase: one this person hasn't said yet. One that keeps failing goes to the back of the queue
const fails = {},
	mix = (id) => {
		let h = 9;
		for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
		const a = [...COMMANDS];
		for (let i = a.length - 1; i > 0; i--) {
			h = (Math.imul(h ^ (h >>> 15), 2246822519) + 0x6d2b79f5) >>> 0;
			const j = h % (i + 1);
			[a[i], a[j]] = [a[j], a[i]];
		}
		return a;
	};
const pick = () => {
	const said = {};
	of().forEach((c) => {
		said[c.text] = (said[c.text] || 0) + 1;
	});
	return mix(who)
		.map((c, i) => {
			const text = `${WAKE}, ${c}`;
			return { text, order: (said[text] || 0) * 1e6 + Math.floor((fails[who + text] || 0) / 3) * 1e3 + i };
		})
		.sort((a, b) => a.order - b.order)[0].text;
};

// ---------- recording: hands-free from the moment a batch starts. A phrase is only on screen while it's being listened for
let batch = '',
	phrase = '',
	goal = 0,
	settling = false,
	tick = 0,
	noMic = 0,
	streak = 0,
	checked = false,
	ear = null,
	near = '',
	good = '',
	why = '';
function halt() {
	clearTimeout(tick);
	clearTimeout(noMic);
	stopPlay();
	cap = null;
	settling = false;
}
const recording = () => ['rec', 'saved'].includes(phase);
async function begin(b) {
	batch = b;
	const no = await needMic();
	if (no) {
		if (no !== 'busy') {
			tab = 'record';
			phase = 'blocked';
			blocked = no;
			render();
		}
		return;
	}
	goal = b === 'extra' ? (Math.floor(count('extra') / PER_BATCH) + 1) * PER_BATCH : PER_BATCH;
	tab = 'record';
	phase = 'rec';
	phrase = '';
	streak = 0;
	why = '';
	note('');
	loadEar();
	loadSound();
	if (floorHist.length < 35) {
		settling = true;
		render();
		const c = ctx,
			s = Date.now();
		while (floorHist.length < 35 && Date.now() - s < 3000) await new Promise((r) => setTimeout(r, 50));
		if (c !== ctx || !settling) return;
		settling = false;
		if (!floorHist.length) return lost();
	}
	next();
}
function next() {
	halt();
	if (count(batch) >= goal) {
		phase = 'hub';
		phrase = '';
		return render();
	}
	phrase = pick();
	why = '';
	listen();
}
// again: the same phrase straight away, keeping the last half second in case they've already started
function listen(again) {
	halt();
	if (!again) frames = [];
	phase = 'rec';
	const words = wordsIn(phrase);
	cap = { n: 0, run: 0, quiet: 0, voiced: 0, said: 0, speech: false, top: -99, need: words * 0.16, max: 5.5 + 0.6 * words };
	const c = cap;
	noMic = setTimeout(() => {
		if (cap === c && c.n < 5) lost();
	}, 2000);
	render();
}
function pause(text) {
	halt();
	phase = 'hub';
	phrase = '';
	render();
	note(text || '');
}
// The starting model listens to each take. Until it has loaded, takes are only checked for loudness and length; all are checked again before training
let engine = null;
async function loadEar() {
	if (ear) return;
	const me = who;
	try {
		engine ||= await (async () => {
			await Promise.all(['nabu.js', 'features.js', 'augment.js', 'check.js'].map((s) => script(SITE + 'engine/' + s)));
			const net = await Nabu.create(await file('engine/nabu.wasm'));
			net.weights = new Float32Array((await file('data/listen.bin')).buffer);
			return [net, await Features.create(await file('engine/features.wasm'))];
		})();
		const e = listener(...engine);
		for (const c of wakes(of(me)).slice(-12)) e.keep(e.hear(c.pcm, c.speech_start, true));
		if (me === who) ear = e;
	} catch (e) {
		console.warn('live check unavailable:', e.message);
	}
}
function finish() {
	const c = cap;
	if (!c) return;
	cap = null;
	clearTimeout(noMic);
	const got = frames;
	frames = got.slice(-25);
	if (!c.speech) return bad(t(floor() < -110 ? 'whySilent' : 'whyNothing'), true);
	const raw = new Float32Array(got.reduce((n, f) => n + f.length, 0));
	let o = 0;
	for (const f of got) {
		raw.set(f, o);
		o += f.length;
	}
	const r = analyse(resample(raw, ctx.sampleRate), 0, phrase, clipped(raw, ctx.sampleRate));
	if (r.noise) return listen(true); // a cough or a bump: carry on listening
	const snr = r.level_db - r.noise_db,
		first = !checked && batch === 'close',
		key = who + phrase;
	if (r.bad) return bad(r.bad);
	if (r.speech_start < 0.2) return bad(t('whyStart'));
	if (c.said >= c.max / FR) return bad(t('whyLong'));
	let h = null;
	if (ear) {
		h = ear.hear(r.pcm, r.speech_start, true);
		if (h.ok === false || (h.ok == null && h.sure < -2.5 && (fails[key] || 0) % 3 < 2)) return bad(t('whyNoWake')); // the first few takes have nothing to be compared with: ask again if it's very unlike, but give way on the third try
		if (h.ok && h.end - r.speech_start < 0.25) return bad(t('whyStart'));
	}
	if (snr < (first ? 25 : batch === 'close' ? 14 : 9) && (fails[key] || 0) % 3 < 2) return bad(t(first ? 'whyRoom' : 'whyQuiet'));
	if (h) ear.keep(h);
	good = first ? t(snr < 25 ? 'levelLoud' : 'levelGood') : '';
	checked = true;
	streak = 0;
	fails[key] = 0;
	const at = Date.now(),
		clip = { id: `${who || 'p'}-${at}`, person: who, batch, kind: 'wake', text: phrase, lang: LANG, at, why: '', ...r };
	delete clip.warnings;
	clips[clip.id] = clip;
	save(clip).then(() => saveFailed && note(t('noStore')));
	phase = 'saved';
	render();
	chime();
	tick = setTimeout(next, first ? 1900 : 1350); // the sound lasts 0.95 s, and the next take starts with an empty buffer
}
// Say why, and listen for the same phrase again. After 3 tries, try another. If nothing is working, stop
function bad(text, silent) {
	const key = who + phrase;
	fails[key] = (fails[key] || 0) + 1;
	if (++streak >= (silent ? 2 : 7)) return pause(silent ? text : t('stopped', { why: text }));
	if (fails[key] % 3 === 0) {
		next();
		why = t('later', { why: text });
	} else {
		why = t('again', { why: text });
		listen(true);
	}
	paint();
}
function lost() {
	if (!recording()) return;
	halt();
	phase = 'off';
	render();
}
document.addEventListener('visibilitychange', () => {
	if (document.hidden && recording()) pause(t('leftPage'));
	else if (!document.hidden && ctx) navigator.wakeLock?.request('screen').catch(() => {});
});
// Returns nothing if the microphone is on, or else what to tell them. If they then allow it in the browser's settings, recording starts by itself
let busy = false,
	blocked = null;
const permission = async () => {
	try {
		return await navigator.permissions.query({ name: 'microphone' });
	} catch {
		return null;
	}
};
permission().then((p) => {
	if (p)
		p.onchange = () => {
			if (p.state !== 'denied' && phase === 'blocked' && tab === 'record') begin(batch);
		};
});
// where this browser keeps the switch. Chrome's has no switch once it has been refused, only "Reset permissions", which asks again
const where = () => {
	const u = navigator.userAgent;
	return t(
		/Firefox/.test(u)
			? 'whereFirefox'
			: /iPhone|iPad/.test(u)
				? 'wherePhoneSafari'
				: /Safari/.test(u) && !/Chrome|Android/.test(u)
					? 'whereSafari'
					: 'whereChrome',
	);
};
const refused = (no) =>
	el(
		'ha-alert',
		{ alertType: 'warning' },
		[t(no[0]) + '.', no[1] ? t(no[0] === 'micBlocked' ? 'micBlockedTry' : no[1], { where: where() }) : no[2]].join(' '),
	); // the short version, for anywhere but the Record step
async function needMic(at = $('#note')) {
	if (ctx?.state === 'running') return;
	if (busy) return 'busy';
	if (!navigator.mediaDevices) return ['micHttpsTitle', 'micHttps'];
	busy = true;
	at.replaceChildren(el('ha-alert', { alertType: 'info' }, t('micAsk')));
	try {
		await micOn();
		at.replaceChildren();
	} catch (e) {
		at.replaceChildren();
		const c = ctx;
		ctx = null;
		c?.close().catch(() => {});
		if (e.name === 'NotFoundError') return ['micNoneTitle', 'micNone'];
		if (e.name !== 'NotAllowedError') return ['micLost', null, e.message];
		const p = await permission();
		return p?.state === 'prompt' ? ['micAskTitle', 'micAskText'] : ['micBlocked', 'micBlockedText', 'micBlockedMore'];
	} finally {
		busy = false;
	}
}
// The Voice PE's own sound (Clayton Charles Tapp, CC BY 4.0), after each good take
let sound = null;
async function loadSound() {
	if (sound || !ctx) return;
	try {
		sound = await ctx.decodeAudioData((await file('data/wake.m4a')).buffer);
	} catch {
		sound = null;
	}
}
function chime() {
	if (!sound || ctx?.state !== 'running') return;
	try {
		const s = ctx.createBufferSource(),
			g = ctx.createGain();
		s.buffer = sound;
		g.gain.value = 0.5;
		s.connect(g).connect(ctx.destination);
		s.start();
	} catch {}
}

// ---------- playback: one at a time; its row shows the progress
const player = new Audio();
let purl,
	playing = null;
function paintPlay() {
	document.querySelectorAll('[data-plays]').forEach((b) => {
		const on = playing && b.clip === playing,
			bar = b.closest('ha-row-item')?.querySelector('ha-progress-bar');
		b.path = ICON[on ? 'mdiStop' : 'mdiPlay'];
		b.label = t(on ? 'stop' : 'play', { what: b.dataset.plays });
		if (bar) {
			bar.hidden = !on;
			bar.value = on ? (player.currentTime / (playing.pcm.length / SR)) * 100 : 0;
		}
	});
	if (playing) requestAnimationFrame(() => playing && paintPlay());
}
function stopPlay() {
	player.pause();
	if (playing) {
		playing = null;
		paintPlay();
	}
}
function play(c) {
	if (cap) return;
	if (playing === c) return stopPlay();
	URL.revokeObjectURL(purl);
	purl = URL.createObjectURL(new Blob([wav(c.pcm)], { type: 'audio/wav' }));
	player.src = purl;
	const idle = !playing;
	playing = c;
	player.play().catch(stopPlay);
	if (idle) paintPlay();
}
player.onended = stopPlay;
function remove(c) {
	if (playing === c) stopPlay();
	delete clips[c.id];
	tx((s) => s.delete(c.id)).catch(() => {});
	render();
	toast(t('deleted'), t('undo'), () => {
		clips[c.id] = c;
		save(c);
		render();
	});
}
let listOpen = true;
function list() {
	const items = all().sort((a, b) => b.at - a.at);
	if (!items.length) return null;
	const panel = el(
		'ha-expansion-panel',
		{ id: 'listBox', header: t('recordings', { n: items.length }), expanded: listOpen },
		el(
			'div',
			{ id: 'list' },
			items.map((c) => {
				const what = c.text,
					bar = el('ha-progress-bar', { hidden: true, label: t('playback') }),
					play_ = el('ha-icon-button', {
						path: ICON.mdiPlay,
						label: t('play', { what }),
						'data-plays': what,
						clip: c,
						onclick: () => play(c),
					}),
					del = el('ha-icon-button', { path: ICON.mdiDelete, label: t('delete', { what }), 'data-do': 'Delete', onclick: () => remove(c) });
				return el(
					'ha-row-item',
					{ headline: what, wrapHeadline: true, wrapSupportingText: true },
					el(
						'div',
						{ slot: 'supporting-text' },
						c.why
							? t('leftOut', { why: c.why })
							: live('span', {}, () => [ago(c.at), nameOf(c.person), batchName(c.batch)].filter(Boolean).join(' · ')),
						bar,
					),
					el('div', { slot: 'end' }, play_, del),
				);
			}),
		),
	);
	panel.addEventListener('expanded-changed', (e) => {
		listOpen = e.detail.expanded;
	});
	return el('ha-card', { id: 'done' }, panel);
}

// ---------- the Record step
const chips = () =>
	people.length < 2
		? null
		: el(
				'div',
				{ class: 'chips', role: 'group' },
				people.map((p) =>
					el(
						'button',
						{ type: 'button', class: 'chip', 'aria-pressed': String(p.id === who), onclick: () => setWho(p.id) },
						`${nameOf(p.id)} · ${wakes(of(p.id)).length}`,
					),
				),
			);
const batches = (b) =>
	el(
		'ul',
		{ class: 'batches' },
		BATCHES.map((x) => {
			const n = Math.min(count(x), PER_BATCH);
			return el(
				'li',
				{ class: x === b ? 'now' : '' },
				el('span', {}, batchName(x)),
				el('span', { class: 'muted' }, n >= PER_BATCH ? icon('mdiCheckCircle') : t('batchCount', { n, of: PER_BATCH })),
			);
		}),
	);
// ---------- languages. Choosing one reloads the page in it; recordings and the model are kept
const ownName = (l) => {
	try {
		const n = new Intl.DisplayNames([l], { type: 'language' }).of(l);
		return n[0].toLocaleUpperCase(l) + n.slice(1);
	} catch {
		return l;
	}
};
const langs = () => {
	const s = el(
		'select',
		{
			id: 'lang',
			'aria-label': t('language'),
			onchange: () => {
				if (recording() || making) return;
				store.set('lang', s.value);
				location.replace(location.pathname);
			},
		},
		LANGS.map((l) => [ownName(l), l])
			.sort((a, b) => a[0].localeCompare(b[0], 'en'))
			.map(([n, l]) => el('option', { value: l, lang: l }, n)),
	);
	s.value = LANG;
	return s;
};
const langOf = (list) => {
	const l = [...new Set(list.map((c) => c.lang))];
	return l.length > 1 ? 'mul' : l[0] || LANG;
}; // “mul” is the standard code for several languages
const phoneLine = () =>
	el(
		'p',
		{ class: 'muted' },
		t('introPhone'),
		' ',
		linkish(t('introPhoneLink'), () => explainPair(), 'phoneLink'),
	);
const fresh = () => all().filter((c) => !c.why && !model?.ids?.includes(c.id)).length; // recordings the model hasn't learned from
function hub() {
	const b = nextBatch(),
		mine = wakes(of()).length,
		go = () => begin(b || 'extra'),
		model_ = el(
			'p',
			{ class: 'muted' },
			t('early'),
			' ',
			linkish(t('earlyLink', { n: anyone() }), () => make(), 'early'),
		);
	if (!all().length && people.length < 2)
		return view(
			'intro',
			el('div', { class: 'head' }, el('h1', {}, t('introTitle')), globalThis.remoteOn || LANGS.length < 2 ? null : langs()),
			P_('introText', { n: ENOUGH }),
			muted(t(DONATE_API ? 'introLocal' : 'introPrivate')),
			btn(t('start'), go, 'main', 'mdiMicrophone', 'big'),
			globalThis.remoteOn ? null : phoneLine(),
		);
	if (b)
		return view(
			'hub' + b + who,
			chips(),
			el('h1', {}, batchName(b)),
			P_(b + 'How'),
			batches(b),
			making ? btn(t('seeProgress'), () => show('model')) : null,
			btn(t(started(b) ? 'carryOn' : 'startBatch'), go, 'main', 'mdiMicrophone', 'big'),
			!making && anyone() >= MIN_WAKE && fresh() ? model_ : null,
		);
	if (making || (model && !fresh()))
		return view(
			'done' + who + !!making,
			chips(),
			el('h1', {}, t('betterTitle')),
			P_('readyText'),
			btn(t('recordMore'), go, 'main', 'mdiMicrophone', 'big'),
			btn(t(making ? 'seeProgress' : 'seeModel'), () => show('model')),
			el('p', { class: 'muted' }, t('others'), ' ', linkish(t('addPerson'), addPerson, 'addPerson')),
		);
	view(
		'ready' + who,
		chips(),
		el('h1', {}, t('readyTitle')),
		model?.ids ? P_('newer', { n: fresh() }) : P_('readyDone', { n: mine }),
		P_('readyText'),
		btn(t(model ? 'makeAgain' : 'makeModel'), () => make(), 'main', null, 'big'),
		btn(t('recordMore'), go, 'second', 'mdiMicrophone'),
		el('p', { class: 'muted' }, t('others'), ' ', linkish(t('addPerson'), addPerson, 'addPerson')),
	);
}
function paint() {
	const rec = phase === 'rec' && !settling && phrase;
	$('#badge').hidden = !rec;
	const bt = rec ? t(cap?.speech ? 'hearing' : 'listening') : '';
	if ($('#badge').textContent !== bt) $('#badge').textContent = bt;
	$('#tick').hidden = phase !== 'saved';
	const say = settling ? t('gettingReady') : phase === 'saved' ? t('gotIt') : phrase;
	if ($('#say').textContent !== say) $('#say').textContent = say;
	$('#meter').parentElement.style.visibility = rec ? '' : 'hidden';
	const more = batch === 'extra',
		of = more ? PER_BATCH : ENOUGH,
		done = more ? count('extra') - goal + PER_BATCH : doneOf30(); // how far through all 30, not just this batch
	$('#where').textContent = [
		people.length > 1 && nameOf(who),
		batchName(batch),
		t('batchCount', { n: Math.min(done + (phase === 'saved' ? 0 : 1), of), of }),
	]
		.filter(Boolean)
		.join(' · ');
	$('#total').value = (done / of) * 100;
	$('#why').textContent = phase === 'saved' ? good : why;
	$('#why').className = phase !== 'saved' && why ? 'warn' : '';
	globalThis.onShow?.();
}
function render() {
	const rec = tab === 'record' && recording();
	$('#rec').hidden = !rec;
	$('#view').hidden = rec;
	for (const s of ['record', 'model']) {
		const b = $('#tab-' + s);
		b.setAttribute('aria-current', s === tab ? 'step' : 'false');
	}
	document.body.classList.toggle('talking', rec);
	$('#below').replaceChildren();
	if (rec) return paint();
	if (tab === 'record') {
		if (phase === 'blocked')
			view(
				'blocked' + blocked[0],
				el('h1', {}, t(blocked[0])),
				el('p', {}, blocked[1] ? t(blocked[1], { where: where() }) : blocked[2]),
				blocked[1] && blocked[2] ? muted(t(blocked[2])) : null,
				btn(
					t('back'),
					() => {
						phase = 'hub';
						render();
					},
					'plain',
				),
				btn(t('tryAgain'), () => begin(batch), 'main', 'mdiMicrophone', 'big'),
			);
		else if (phase === 'off')
			view(
				'off',
				el('h1', {}, t('micLost')),
				P_('micLostText'),
				btn(t('carryOn'), () => begin(batch), 'main', 'mdiMicrophone', 'big'),
			);
		else hub();
		$('#below').replaceChildren(...[list()].filter(Boolean));
	} else modelStep();
	globalThis.onShow?.();
}
function show(s) {
	hush();
	if (recording()) halt();
	if (phase !== 'off') phase = 'hub';
	stopPlay();
	note('');
	tab = s;
	shown = '';
	render();
}

// ---------- adding a person
// The next person first: that's who the question is about. Whoever recorded before them can stay "Me"
function addPerson() {
	const sole = people.length === 1 && !people[0].name ? people[0] : null,
		had = sole && of(sole.id).length,
		field = (k, id) => el('ha-input', { id, label: t(k), maxlength: 30, autocomplete: 'off' }),
		next_ = field('personName', 'nextName'),
		prev = had ? field('yourName', 'prevName') : null,
		val = (i) => (i?.value || '').trim();
	const ok = () => {
		const name = val(next_);
		if (!name) return next_.focus();
		if (val(prev)) sole.name = val(prev);
		let p = had ? null : sole;
		if (p) p.name = name;
		else people.push((p = { id: 'p' + Date.now().toString(36), name }));
		store.set('people', people);
		shut();
		tab = 'record';
		phase = 'hub';
		setWho(p.id);
	};
	dialog(t('personTitle'), '', [next_, prev, muted(t('personHint'))].filter(Boolean), [
		btn(t('cancel'), shut, 'plain'),
		btn(t('personAdd'), ok, 'main', null, 'personOk'),
	]).onkeydown = (e) => {
		if (e.key === 'Enter' && e.target.tagName === 'HA-INPUT') ok();
	};
	next_.updateComplete.then(() => next_.focus());
}

// ---------- the menu: everything that isn't part of the normal path
const menu = [
	['addPerson', addPerson, () => true],
	['download', () => everything(), () => all().length || model],
	['import', () => $('#file').click(), () => true],
	['secondPhone', () => explainPair(), () => !globalThis.remoteOn],
	['disconnect', () => unpair(), () => globalThis.remoteOn],
	[
		'deleteAll',
		() => {
			dialog(
				t('deleteAllTitle'),
				'',
				[P_('deleteAllText')],
				[btn(t('cancel'), shut, 'plain'), Object.assign(btn(t('deleteAllYes'), wipe, 'main', null, 'wipe'), { variant: 'danger' })],
			);
		},
		() => all().length || model,
	],
	['deleteGift', () => deleteGift(), () => DONATE_API],
	[
		'language',
		() => dialog(t('language'), '', [langs()], [btn(t('cancel'), shut, 'plain')]),
		() => LANGS.length > 1 && !making && !globalThis.remoteOn,
	],
	[
		'credits',
		() =>
			dialog(
				t('credits'),
				'',
				TEXT.creditsText.map((c) =>
					el(
						'p',
						{},
						[c].flat().map((x) => (x.href ? el('a', { class: 'link', href: x.href, target: '_blank', rel: 'noopener' }, x.text) : x)),
					),
				),
				[btn(t('close'), shut, 'main')],
			),
		() => true,
	],
];
$('#menuButton').onclick = () => {
	if (recording()) pause();
	$('#menu').replaceChildren(
		...menu
			.filter((m) => m[2]())
			.map(([k, f]) =>
				el(
					'button',
					{
						id: 'm-' + k,
						role: 'menuitem',
						onclick: () => {
							$('#menu').hidePopover();
							f();
						},
					},
					t(k),
				),
			),
	);
	$('#menu').togglePopover();
	$('#menu').querySelector('button')?.focus();
};
function wipe() {
	shut();
	gift = null;
	choice = null;
	store.set('donateFor', '');
	store.set('donate', null);
	stopWorker();
	stopTry();
	halt();
	for (const k in clips) delete clips[k];
	tx((s) => s.clear()).catch(() => {});
	model = null;
	vault.del('model');
	vault.del('half');
	stream?.getTracks().forEach((x) => {
		x.onended = null;
		x.stop();
	});
	const old = ctx;
	ctx = null;
	old?.close();
	people = [{ id: '', name: '' }];
	who = '';
	store.set('people', people);
	store.set('person', '');
	ear = null;
	checked = false;
	tab = 'record';
	phase = 'hub';
	render();
	note(t('deletedAll'), 'success');
}

// ---------- opening the zip this page makes: recordings, who said what, and the model. The file could come from anyone, so everything in it is checked before use. Names inside it
// are only ever looked up, never used as paths. It reads zips made by other programs too, as some browsers unpack a download by themselves and people zip it up again.
const LIMIT = { zip: 1e9, clips: 3000, clip: 44 + 60 * SR * 2, json: 5e6 };
async function unzip(blob) {
	if (blob.size > LIMIT.zip) throw Error('too big');
	const b = new Uint8Array(await blob.arrayBuffer()),
		d = new DataView(b.buffer),
		out = new Map();
	let e = b.length - 22;
	while (e >= 0 && e > b.length - 66000 && d.getUint32(e, true) !== 0x06054b50) e--;
	if (e < 0 || d.getUint32(e, true) !== 0x06054b50) throw Error('not a zip');
	let o = d.getUint32(e + 16, true);
	for (let i = d.getUint16(e + 10, true); i > 0; i--) {
		if (d.getUint32(o, true) !== 0x02014b50) throw Error('damaged zip');
		const how = d.getUint16(o + 10, true),
			packed = d.getUint32(o + 20, true),
			size = d.getUint32(o + 24, true),
			nl = d.getUint16(o + 28, true),
			h = d.getUint32(o + 42, true),
			name = new TextDecoder().decode(b.subarray(o + 46, o + 46 + nl));
		o += 46 + nl + d.getUint16(o + 30, true) + d.getUint16(o + 32, true);
		if (/(^|\/)(__MACOSX|\.)/.test(name) || !/\.(wav|json|tflite)$/.test(name)) continue;
		if (d.getUint32(h, true) !== 0x04034b50) throw Error('damaged zip');
		const at = h + 30 + d.getUint16(h + 26, true) + d.getUint16(h + 28, true);
		if (at + packed > b.length || ![0, 8].includes(how)) throw Error('damaged zip');
		out.set(name, async (max) => {
			if (size > max) throw Error('too big: ' + name);
			const raw = b.slice(at, at + packed);
			if (!how) return raw;
			const r = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader(),
				parts = [];
			let n = 0;
			for (;;) {
				const { done, value } = await r.read();
				if (done) break;
				if ((n += value.length) > max) {
					r.cancel();
					throw Error('too big: ' + name);
				}
				parts.push(value);
			}
			return new Uint8Array(await new Blob(parts).arrayBuffer());
		});
	}
	return out;
}
const str = (v, n) =>
		typeof v === 'string'
			? v
					.replace(/[\u0000-\u001f]/g, ' ')
					.trim()
					.slice(0, n)
			: '',
	num = (v, lo, hi) => (typeof v === 'number' && v >= lo && v <= hi ? v : null);
// only what this page writes: 16 kHz, mono, 16-bit
const unwav = (w) => {
	if (!w || w.length < 8000) return null;
	const d = new DataView(w.buffer, w.byteOffset, w.length),
		s = (o) => String.fromCharCode(...w.subarray(o, o + 4));
	return s(0) === 'RIFF' &&
		s(8) === 'WAVE' &&
		s(36) === 'data' &&
		d.getUint16(20, true) === 1 &&
		d.getUint16(22, true) === 1 &&
		d.getUint32(24, true) === SR &&
		d.getUint16(34, true) === 16 &&
		d.getUint32(40, true) === w.length - 44 &&
		w.length % 2 === 0
		? Float32Array.from(new Int16Array(w.slice(44).buffer), (v) => v / 32767)
		: null;
};
$('#file').onchange = async () => {
	const f = $('#file').files[0];
	$('#file').value = '';
	if (!f) return;
	try {
		const files = await unzip(f),
			at = [...files.keys()].find((k) => /(^|\/)recordings\.json$/.test(k));
		if (!at) throw Error('no recordings.json');
		// read and check everything first, so a bad file changes nothing here
		const root = at.replace(/recordings\.json$/, ''),
			top = root.replace(/recordings\/$/, ''),
			meta = JSON.parse(new TextDecoder().decode(await files.get(at)(LIMIT.json))),
			found = [];
		if (!Array.isArray(meta?.clips) || meta.clips.length > LIMIT.clips) throw Error('bad list');
		for (const m of meta.clips) {
			const get = files.get(root + m?.file),
				pcm = get && unwav(await get(LIMIT.clip)),
				text = str(m?.text, 200);
			if (!pcm || !text) continue;
			const long = pcm.length / SR,
				start = num(m.speech_start_s, 0, long) ?? 0.3;
			found.push({
				from: str(m.person, 60),
				used: m.in_model === true,
				person: '',
				batch: [...BATCHES, 'extra', 'other'].includes(m.batch) ? m.batch : undefined,
				position: str(m.position, 9),
				kind: m.kind === 'not_wake' || /^other/.test(m.id || '') ? 'not_wake' : 'wake',
				text,
				lang: [m.language, meta.language].find((l) => LANGS.includes(l)) || 'en',
				at: num(m.recorded_at, 1, 1e14) ?? found.length,
				why: str(m.left_out, 100),
				pcm,
				duration: long,
				speech_start: start,
				speech_end: num(m.speech_end_s, start, long) ?? long,
				level_db: num(m.speech_db, -200, 20) ?? -30,
				noise_db: num(m.noise_db, -200, 20) ?? -60,
			});
		}
		const mf = files.get(`${top}model/okay_nabu_personal.tflite`);
		let theirs = null;
		if (mf) {
			await script(SITE + 'engine/tflite.js');
			theirs = await mf(2e5);
			if (!Tflite.valid(theirs, await file('data/template.tflite'))) throw Error('bad model');
		}
		if (!found.length && !theirs) throw Error('nothing in it');
		const fresh = !all().length && people.length === 1 && !people[0].name,
			ids = new Map();
		let n = 0;
		const used = [];
		const personFor = (from) => {
			if (ids.has(from)) return ids.get(from);
			const name = str((Array.isArray(meta.people) ? meta.people : []).find((p) => str(p?.id, 60) === from)?.name, 30),
				plain = name === t('me') ? '' : name;
			let q = people.find((p) => p.name === plain);
			if (!q && fresh && !ids.size) {
				q = people[0];
				q.name = plain;
			}
			if (!q) {
				q = { id: 'p' + Math.random().toString(36).slice(2, 10), name: name || t('me') };
				people.push(q);
			}
			ids.set(from, q.id);
			return q.id;
		};
		for (const { from, used: u, ...c } of found) {
			c.person = personFor(from);
			let mine = all().find(
				(o) =>
					o.person === c.person &&
					o.text === c.text &&
					o.pcm.length === c.pcm.length &&
					Math.abs(o.pcm[4000] - c.pcm[4000]) < 1e-4 &&
					Math.abs(o.pcm[6000] - c.pcm[6000]) < 1e-4,
			);
			if (!mine) {
				mine = tidy({ ...c, id: `${c.person || 'p'}-${c.at}-i${n}` });
				while (clips[mine.id]) mine.id += 'x';
				clips[mine.id] = mine;
				await save(mine);
				n++;
			}
			if (u) used.push(mine.id);
		} // importing the same file twice adds nothing
		store.set('people', people);
		if (!people.some((p) => p.id === who)) who = people[0].id;
		ear = null;
		const old = model;
		if (theirs) {
			stopWorker();
			const m = meta.model || {};
			model = {
				file: theirs,
				clips: num(m.recordings, 1, 1e5) ?? used.length,
				ids: used,
				who: (Array.isArray(m.people) ? m.people : [])
					.map((p) => str(p, 30))
					.filter(Boolean)
					.slice(0, 50),
				left: num(m.left_out, 0, 1e5) ?? 0,
				made: num(m.made_at, 1, 1e14) ?? Date.now(),
			};
			vault.set('model', model);
			vault.del('half');
			fault = null;
		}
		show(theirs ? 'model' : 'record');
		const said = t(theirs ? 'importedModel' : 'imported', { n });
		if (theirs && old)
			toast(said, t('keepOld'), () => {
				model = old;
				vault.set('model', old);
				show('model');
			});
		else toast(said);
	} catch (e) {
		console.warn('import:', e.message);
		note(t('importBad'), 'error');
	}
};
const script = (src) =>
		new Promise((ok, no) => {
			if (document.querySelector(`script[src="${src}"]`)) return ok();
			document.head.append(el('script', { src, onload: ok, onerror: () => no(Error('download')) }));
		}),
	file = async (p) => {
		const r = await fetch(SITE + p);
		if (!r.ok) throw Error('download');
		return new Uint8Array(await r.arrayBuffer());
	};
const safe = (s) =>
	s
		.normalize('NFKD')
		.replace(/[^\w-]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 30) || 'person';
// recordings as files: one folder per person, and who said what in recordings.json
function recordingFiles() {
	const r3 = (v) => (v == null ? null : Math.round(v * 1000) / 1000),
		files = [],
		meta = [],
		n = {},
		dirs = {};
	people.forEach((p, i) => {
		let d = safe(nameOf(p.id) || t('me'));
		if (Object.values(dirs).includes(d)) d += '-' + (i + 1);
		dirs[p.id] = d;
	});
	for (const c of all().sort((a, b) => a.at - b.at)) {
		n[c.person] = (n[c.person] || 0) + 1;
		const f = `${dirs[c.person] || 'person'}/${String(n[c.person]).padStart(3, '0')}_${c.batch}.wav`;
		files.push([f, wav(c.pcm)]);
		meta.push({
			file: f,
			person: c.person,
			kind: c.kind,
			text: c.text,
			language: c.lang,
			batch: c.batch,
			recorded_at: c.at,
			duration_s: r3(c.duration),
			speech_start_s: r3(c.speech_start),
			speech_end_s: r3(c.speech_end),
			speech_db: r3(c.level_db),
			noise_db: r3(c.noise_db),
			left_out: c.why || null,
			in_model: !!model?.ids?.includes(c.id),
		});
	}
	files.push([
		'recordings.json',
		new TextEncoder().encode(
			JSON.stringify(
				{
					format: 2,
					wake_word: WAKE,
					language: langOf(all()),
					sample_rate: SR,
					microphone: micSettings,
					people: people.filter((p) => n[p.id]).map((p) => ({ id: p.id, name: nameOf(p.id) || t('me'), recordings: n[p.id] })),
					model: model ? { made_at: model.made, recordings: model.clips, people: model.who, left_out: model.left } : null,
					clips: meta,
				},
				null,
				1,
			),
		),
	]);
	return files;
}
const download = (name, blob) => {
	const a = el('a', { href: URL.createObjectURL(blob), download: name });
	a.click();
	setTimeout(() => URL.revokeObjectURL(a.href), 6e4);
};
