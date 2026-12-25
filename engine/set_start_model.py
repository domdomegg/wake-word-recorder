"""Swap the model that personal training starts from:
  python engine/set_start_model.py WEIGHTS.weights.h5 "Name shown on the page"
Writes ../data/start.bin (weights and batch-norm averages, 38,337 floats) and ../data/start.json. To go back to the official model, set "weights" to null in start.json. Nothing needs rebuilding: the page loads them when it runs."""
import hashlib, json, os, sys, numpy as np, h5py
D = os.path.join(os.path.dirname(os.path.abspath(__file__)), '../data'); src, name = os.path.expanduser(sys.argv[1]), sys.argv[2]
L = {}
with h5py.File(src) as f: f.visititems(lambda n, o: L.__setitem__(n, o[()]) if isinstance(o, h5py.Dataset) else None)
n = lambda k, i: f'layers/{k}' + (f'_{i}' if i else '') + '/vars/'
W = [L.pop('layers/stream/cell/vars/0')] + [L.pop(n('batch_normalization', i) + v) for i in range(6) for v in '01'] + [L.pop(n('depthwise_conv2d', i) + '0') for i in range(8)] + [L.pop(n('depthwise_conv2d', i) + '1') for i in range(8)]
W += [L.pop(n('conv2d', i) + '0') for i in range(5)] + [L.pop('layers/dense/vars/0'), L.pop('layers/dense/vars/1')] + [L.pop(n('batch_normalization', i) + v) for i in range(6) for v in '23']
want = [(5, 1, 40, 64)] + [(64,)] * 12 + [(k, 1, c, 1) for k, c in ((3, 64), (5, 32), (9, 32), (7, 32), (13, 32), (9, 32), (15, 32), (17, 64))] + [(c,) for c in (64, 32, 32, 32, 32, 32, 32, 64)] + [(1, 1, 64, 64)] * 5 + [(64, 1), (1,)] + [(64,)] * 12
assert [w.shape for w in W] == want and not [k for k in L if k.startswith('layers/')], 'this is not the okay_nabu network'
b = np.concatenate([w.ravel() for w in W]).astype('<f4'); assert b.size == 38337 and np.isfinite(b).all()
os.makedirs(D, exist_ok=True); b.tofile(D + '/start.bin'); json.dump({'name': name, 'weights': 'start.bin', 'sha256': hashlib.sha256(b.tobytes()).hexdigest()}, open(D + '/start.json', 'w'), indent=1); print('starting model set:', name, b.size, 'values')
