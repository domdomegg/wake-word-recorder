// ---------- a phone that shows the phrases and has the buttons, so this device can stay where the voice assistant sits. This device runs exactly as normal; the phone shows a copy of its
// screen and sends button presses. Audio never crosses over. They connect directly over WebRTC, on the same network only (no STUN). No server is needed: each needs a few details from the
// other first (an address, a one-time password and a key fingerprint), and those travel as two QR codes.
const PHONE = location.hash.startsWith('#j=') ? location.hash.slice(3) : '';
if (PHONE) history.replaceState(null, '', location.pathname);
globalThis.remoteOn = false;
(() => {
	let pc,
		chan,
		live = false,
		seen = 0,
		beat = 0,
		cam = null,
		timer = 0;
	// ---------- the handshake, squeezed from ~500 characters of SDP to ~150 so the QR code stays easy to scan
	const b64 = (h) =>
			btoa(String.fromCharCode(...h.split(':').map((x) => parseInt(x, 16))))
				.replace(/\+/g, '-')
				.replace(/\//g, '_')
				.replace(/=/g, ''),
		hex = (b) =>
			[...atob(b.replace(/-/g, '+').replace(/_/g, '/'))].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0').toUpperCase()).join(':');
	const pack = (sdp) => {
		const g = (r) => sdp.match(r)[1],
			c = [...sdp.matchAll(/^a=candidate:\S+ 1 udp \d+ (\S+) (\d+) typ host/gim)].map((m) => m[1].replace(/\.local$/, '!') + '*' + m[2]);
		c.sort((a, b) => a.includes(':') - b.includes(':'));
		if (!c.length) throw Error('no network');
		return [g(/a=ice-ufrag:(\S+)/), g(/a=ice-pwd:(\S+)/), b64(g(/a=fingerprint:sha-256 (\S+)/i)), ...c.slice(0, 2)]
			.map(encodeURIComponent)
			.join('~');
	};
	const unpack2 = (s, setup) => {
		const [u, p, f, ...c] = s.split('~').map(decodeURIComponent);
		if (
			!/^[\w+/]{4,256}$/.test(u) ||
			!/^[\w+/]{22,256}$/.test(p) ||
			!/^[\w-]{43}$/.test(f) ||
			!c.length ||
			!c.every((x) => /^[\w.:-]+!?\*\d{1,5}$/.test(x))
		)
			throw Error('not our code');
		return [
			'v=0',
			'o=- 1 2 IN IP4 127.0.0.1',
			's=-',
			't=0 0',
			'a=group:BUNDLE 0',
			'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
			'c=IN IP4 0.0.0.0',
			'a=ice-ufrag:' + u,
			'a=ice-pwd:' + p,
			'a=fingerprint:sha-256 ' + hex(f),
			'a=setup:' + setup,
			'a=mid:0',
			'a=sctp-port:5000',
			'a=max-message-size:262144',
			...c.map((x, i) => {
				const [h, port] = x.split('*');
				return `a=candidate:${i + 1} 1 udp ${2122260223 - i * 256} ${h.replace('!', '.local')} ${port} typ host`;
			}),
			'a=end-of-candidates',
			'',
		].join('\r\n');
	};
	const gathered = () =>
		new Promise((r) => {
			if (pc.iceGatheringState === 'complete') return r();
			pc.addEventListener('icegatheringstatechange', () => pc.iceGatheringState === 'complete' && r());
			setTimeout(r, 4000);
		});
	const drawQR = (text) => {
		const q = qrcode(0, 'L');
		q.addData(text);
		q.make();
		const n = q.getModuleCount(),
			k = 10,
			c = document.createElement('canvas');
		c.width = c.height = (n + 8) * k;
		c.setAttribute('role', 'img');
		c.setAttribute('aria-label', 'QR code');
		const g = c.getContext('2d');
		g.fillStyle = '#fff';
		g.fillRect(0, 0, c.width, c.width);
		g.fillStyle = '#000';
		for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x)) g.fillRect((x + 4) * k, (y + 4) * k, k, k);
		return c;
	};

	// ---------- connecting
	const stopCam = () => {
			cam?.getTracks().forEach((x) => x.stop());
			cam = null;
		},
		drop = () => {
			stopCam();
			pc?.close();
			pc = chan = null;
		};
	let joined, got, gone_;
	function wire(c) {
		chan = c;
		c.onopen = () => {
			live = true;
			seen = Date.now();
			clearInterval(beat);
			beat = setInterval(() => {
				if (Date.now() - seen > 7000) return gone();
				if (c.readyState === 'open') c.send('{}');
			}, 2000);
			joined();
		};
		c.onmessage = (e) => {
			seen = Date.now();
			const m = JSON.parse(e.data);
			if (m.end) return gone();
			if (PHONE ? m.say !== undefined : m.press) got(m);
		};
		c.onclose = gone;
	}
	function gone() {
		if (!live) return;
		live = globalThis.remoteOn = false;
		clearInterval(beat);
		drop();
		gone_();
	}
	const patience = (fail) => {
		const mine = pc;
		setTimeout(() => {
			if (!live && pc === mine && pc) {
				drop();
				fail();
			}
		}, 20000);
	};

	if (!PHONE) {
		// ---------- this device
		joined = () => {
			globalThis.remoteOn = true;
			shut();
			toast(t('paired'));
			tab = 'record';
			phase = 'hub';
			shown = '';
			render();
		};
		gone_ = () => {
			if (recording()) pause(t('phoneLost'));
			else {
				shown = '';
				render();
				note(t('phoneLost'));
			}
		};
		got = (m) => {
			const b = m.press === 'pause' ? $('#pause') : $(`#view [data-press=${m.press === 'main' ? 'main' : 'second'}]`);
			if (b && b.checkVisibility() && b.textContent === m.text) b.click();
		}; // ignore taps made on an out-of-date screen
		const push = () => {
			clearTimeout(timer);
			timer = setTimeout(() => {
				if (!live || chan.readyState !== 'open') return;
				const T = (s) => ($(s).hidden ? '' : $(s).textContent),
					rec = !$('#rec').hidden,
					v = $('#view'),
					B = (k) => v.querySelector(`[data-press=${k}]`)?.textContent;
				chan.send(
					JSON.stringify(
						rec
							? {
									rec,
									where: T('#where'),
									badge: T('#badge'),
									tick: !$('#tick').hidden,
									say: T('#say'),
									why: T('#why'),
									warn: $('#why').className,
									total: $('#total').value,
									buttons: [['pause', t('pause')]],
								}
							: tab !== 'record' || !nextBatch()
								? { say: t('phoneLook'), text: t('phoneLookText'), buttons: [] }
								: {
										say: v.querySelector('h1')?.textContent || '',
										text: v.querySelector('h1 + p')?.textContent || '',
										alert: $('#note').textContent,
										buttons: ['main', 'second'].map((k) => [k, B(k)]).filter((b) => b[1]),
									},
					),
				);
			}, 20);
		};
		globalThis.onShow = push;
		new MutationObserver(push).observe($('main'), { subtree: true, childList: true, characterData: true });
		globalThis.unpair = () => {
			try {
				chan?.send('{"end":1}');
			} catch {}
			setTimeout(gone, 100);
		};
		const step = (n, nodes, buttons) =>
				dialog(
					t('pairTitle'),
					n ? t('pairStep', { n }) : '',
					nodes,
					[btn(t('cancel'), () => $('#dialog').close(), 'plain'), ...buttons],
					drop,
				),
			oops = (text) => {
				drop();
				step(0, [el('ha-alert', { alertType: 'error' }, text)], [btn(t('tryAgain'), () => pairUp(), 'main', null, 'again')]);
			};
		globalThis.explainPair = () => {
			if (recording()) pause();
			step(0, [P_('howText1'), P_('howText2'), P_('howText3')], [btn(t('connect'), () => pairUp(), 'main', null, 'connect')]);
		};
		// Step 1. On this computer's own "localhost" address the phone needs another one: the local server tells us it (server.py); on a public site the page's own address is right.
		globalThis.pairUp = async () => {
			if (recording()) pause();
			note('');
			let base = location.href.split('#')[0];
			if (/^(localhost|127\.|\[::1\])/.test(location.hostname)) {
				try {
					base = JSON.parse(new TextDecoder().decode(await file('lan.json'))).url;
				} catch {
					return oops(t('pairLocal'));
				}
			}
			{
				const u = new URL(base);
				u.search = '?lang=' + LANG;
				base = u.href;
			} // the same language on both: button presses are matched by their text
			try {
				const at = el('div', { role: 'status' });
				step(0, [at], []);
				await script(SITE + 'engine/qr.js');
				const no = await needMic(at);
				if (no) {
					if (no !== 'busy') at.replaceChildren(refused(no));
					return;
				}
				if (!at.isConnected || !$('#dialog').open) return;
				drop();
				const mine = (pc = new RTCPeerConnection({ iceServers: [] }));
				wire(pc.createDataChannel('remote'));
				await pc.setLocalDescription(await pc.createOffer());
				await gathered();
				if (pc !== mine) return;
				const link = base + '#j=' + pack(pc.localDescription.sdp);
				step(1, [el('h2', {}, t('pair1')), P_('pair1Text'), drawQR(link)], [btn(t('pair1Next'), scan, 'main', null, 'scan')]).dataset.code =
					link;
			} catch (e) {
				console.warn('pairing:', e.message);
				oops(t('pairFail'));
			}
		};
		async function scan() {
			const mine = pc,
				v = el('video', { muted: true, playsInline: true, 'aria-label': t('pair2') }),
				msg = el('p', { role: 'status' }, t('pairAsk'));
			step(2, [el('h2', {}, t('pair2')), msg, v], []);
			let s;
			try {
				s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 1280 } } });
			} catch {
				return pc === mine && oops(t('pairNoCam'));
			}
			if (pc !== mine || !mine) return s.getTracks().forEach((x) => x.stop());
			cam = s;
			msg.textContent = t('pair2Text');
			v.srcObject = cam;
			await v.play().catch(() => {});
			const c = document.createElement('canvas'),
				g = c.getContext('2d', { willReadFrequently: true });
			while (cam) {
				await new Promise((r) => setTimeout(r, 150));
				if (!cam || !v.videoWidth) continue;
				const k = Math.min(1, 800 / v.videoWidth);
				c.width = v.videoWidth * k;
				c.height = v.videoHeight * k;
				g.drawImage(v, 0, 0, c.width, c.height);
				const q = jsQR(g.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
				if (!q?.data.startsWith('nabu1~')) continue;
				stopCam();
				step(2, [el('p', { role: 'status' }, t('pairWait'))], []);
				try {
					await pc.setRemoteDescription({ type: 'answer', sdp: unpack2(q.data.slice(6), 'active') });
					patience(() => oops(t('pairFail')));
				} catch {
					return oops(t('pairFail'));
				}
			}
		}
	} else {
		// ---------- the phone
		document.body.classList.add('phone');
		const over = (text) => {
			$('#rec').hidden = true;
			$('#view').hidden = false;
			view('over', el('h1', {}, t('notConnected')), el('p', {}, text));
			$('#pause').hidden = true;
		};
		render = () => {};
		joined = () => {
			navigator.wakeLock?.request('screen').catch(() => {});
		};
		gone_ = () => {
			navigator.vibrate?.(200);
			over(t('recorderLost'));
		};
		const press = (id, text) => {
			if (live) chan.send(JSON.stringify({ press: id, text }));
			navigator.vibrate?.(15);
		};
		$('#pause').onclick = () => press('pause', t('pause'));
		got = (m) => {
			$('#rec').hidden = !m.rec;
			$('#view').hidden = !!m.rec;
			if (m.rec) {
				const put = (s, x) => {
					$(s).hidden = !x;
					if ($(s).textContent !== x) $(s).textContent = x;
				};
				put('#where', m.where);
				put('#badge', m.badge);
				put('#say', m.say);
				put('#why', m.why);
				$('#why').className = m.warn;
				$('#tick').hidden = !m.tick;
				$('#total').value = +m.total || 0;
			} else
				view(
					m.say + m.buttons.join(),
					el('h1', {}, m.say),
					m.text && el('p', {}, m.text),
					m.alert && el('ha-alert', { alertType: 'warning' }, m.alert),
					...m.buttons.map(([k, text]) => btn(text, () => press(k, text), k)),
				);
		};
		(async () => {
			try {
				await script(SITE + 'engine/qr.js');
				pc = new RTCPeerConnection({ iceServers: [] });
				pc.ondatachannel = (e) => wire(e.channel);
				await pc.setRemoteDescription({ type: 'offer', sdp: unpack2(PHONE, 'actpass') });
				await pc.setLocalDescription(await pc.createAnswer());
				await gathered();
				const code = 'nabu1~' + pack(pc.localDescription.sdp);
				view('show', el('h1', {}, t('pairShow')), P_('pairShowText'), drawQR(code));
				$('#view').dataset.code = code;
				navigator.wakeLock?.request('screen').catch(() => {});
			} catch (e) {
				console.warn('pairing:', e.message);
				view('expired', el('h1', {}, t('pairBadLink')), P_('pairBadLinkText'));
			}
		})();
	}
})();
