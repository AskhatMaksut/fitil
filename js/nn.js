/* Полносвязная нейросеть без библиотек: tanh в скрытых слоях, сигмоида на выходе,
   бинарная кросс-энтропия, оптимизатор Adam с затуханием весов. */
(function (root) {
  'use strict';
  const Core = typeof module !== 'undefined' ? require('./core.js') : root.Core;

  function rng(seed) {
    return () => {
      seed = (seed + 0x6D2B79F5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  class Net {
    constructor(sizes, seed = 7) {
      this.sizes = sizes; this.rand = rng(seed); this.step = 0;
      this.layers = [];
      for (let l = 1; l < sizes.length; l++) {
        const nIn = sizes[l - 1], nOut = sizes[l], size = nOut * (nIn + 1); // последний вес нейрона — смещение
        const w = new Float64Array(size), lim = Math.sqrt(6 / (nIn + nOut));
        for (let i = 0; i < size; i++) w[i] = (i + 1) % (nIn + 1) ? (this.rand() * 2 - 1) * lim : 0;
        this.layers.push({ nIn, nOut, w, g: new Float64Array(size), m: new Float64Array(size), v: new Float64Array(size) });
      }
      this.act = sizes.map(n => new Float64Array(n));
      this.err = sizes.map(n => new Float64Array(n));
    }

    get paramCount() { return this.layers.reduce((s, l) => s + l.w.length, 0); }

    forward(x) {
      this.act[0].set(x);
      this.layers.forEach((L, l) => {
        const a = this.act[l], b = this.act[l + 1], last = l === this.layers.length - 1;
        for (let j = 0, p = 0; j < L.nOut; j++) {
          let s = 0;
          for (let i = 0; i < L.nIn; i++) s += L.w[p++] * a[i];
          s += L.w[p++];
          b[j] = last ? 1 / (1 + Math.exp(-s)) : Math.tanh(s);
        }
      });
      return this.act[this.act.length - 1][0];
    }

    /* Добавляет градиент одного примера к накопленному. */
    backward(y) {
      const top = this.layers.length;
      this.err[top][0] = this.act[top][0] - y;
      for (let l = top - 1; l >= 0; l--) {
        const L = this.layers[l], a = this.act[l], e = this.err[l + 1], prev = this.err[l];
        prev.fill(0);
        for (let j = 0, p = 0; j < L.nOut; j++) {
          for (let i = 0; i < L.nIn; i++, p++) { L.g[p] += e[j] * a[i]; prev[i] += e[j] * L.w[p]; }
          L.g[p++] += e[j];
        }
        if (l > 0) for (let i = 0; i < L.nIn; i++) prev[i] *= 1 - a[i] * a[i];
      }
    }

    update(batch, lr, decay) {
      const t = ++this.step, c1 = 1 - Math.pow(0.9, t), c2 = 1 - Math.pow(0.999, t);
      for (const L of this.layers) for (let i = 0; i < L.w.length; i++) {
        const g = L.g[i] / batch;
        L.m[i] = 0.9 * L.m[i] + 0.1 * g;
        L.v[i] = 0.999 * L.v[i] + 0.001 * g * g;
        L.w[i] -= lr * (L.m[i] / c1 / (Math.sqrt(L.v[i] / c2) + 1e-8) + decay * L.w[i]);
        L.g[i] = 0;
      }
    }

    loss(X, Y) {
      let s = 0;
      for (let i = 0; i < X.length; i++) {
        const p = Core.clamp(this.forward(X[i]), 1e-7, 1 - 1e-7);
        s -= Y[i] ? Math.log(p) : Math.log(1 - p);
      }
      return s / X.length;
    }

    save() { return this.layers.map(l => l.w.slice()); }
    load(ws) { this.layers.forEach((l, i) => l.w.set(ws[i])); }
  }

  /* Обучение на свечах. onEpoch вызывается после каждой эпохи;
     между эпохами управление возвращается странице, чтобы она не зависала. */
  async function train(k, ind, { onEpoch, cancelled, maxEpochs = 60, patience = 10, seed = 7, fractions } = {}) {
    const parts = Core.split(k.length, fractions);
    const make = ([a, b]) => {
      const X = [], Y = [];
      for (let i = a; i < b; i++) { X.push(Core.features(k, ind, i)); Y.push(k[i + Core.HORIZON].c > k[i].c ? 1 : 0); }
      return { X, Y };
    };
    const tr = make(parts.train), va = make(parts.val), te = make(parts.test);

    // среднее и разброс считаются только по обучающей части
    const F = Core.FEATURE_COUNT, mean = new Array(F).fill(0), std = new Array(F).fill(0);
    for (const x of tr.X) for (let j = 0; j < F; j++) mean[j] += x[j] / tr.X.length;
    for (const x of tr.X) for (let j = 0; j < F; j++) std[j] += (x[j] - mean[j]) ** 2 / tr.X.length;
    for (let j = 0; j < F; j++) std[j] = Math.sqrt(std[j]) || 1;
    const norm = x => x.map((v, j) => Core.clamp((v - mean[j]) / std[j], -5, 5));
    for (const p of [tr, va, te]) p.X = p.X.map(norm);

    const net = new Net([F, 24, 12, 1], seed), order = tr.X.map((_, i) => i);
    const history = [], BATCH = 64;
    let best = Infinity, bestW = net.save(), bestEpoch = 0;
    for (let ep = 1; ep <= maxEpochs; ep++) {
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(net.rand() * (i + 1)); [order[i], order[j]] = [order[j], order[i]];
      }
      for (let s = 0; s < order.length; s += BATCH) {
        const e = Math.min(s + BATCH, order.length);
        for (let q = s; q < e; q++) { net.forward(tr.X[order[q]]); net.backward(tr.Y[order[q]]); }
        net.update(e - s, 0.0007, 0.02);
      }
      const h = { epoch: ep, train: net.loss(tr.X, tr.Y), val: net.loss(va.X, va.Y) };
      history.push(h);
      if (h.val < best - 1e-5) { best = h.val; bestW = net.save(); bestEpoch = ep; }
      if (onEpoch) onEpoch(history, maxEpochs);
      await new Promise(r => setTimeout(r));
      if (cancelled && cancelled()) return null;
      if (ep - bestEpoch >= patience) break;
    }
    net.load(bestW);

    const n = te.X.length, major = tr.Y.reduce((a, b) => a + b, 0) >= tr.Y.length / 2 ? 1 : 0;
    let ok = 0, base = 0;
    te.X.forEach((x, i) => { ok += (net.forward(x) >= 0.5 ? 1 : 0) === te.Y[i]; base += te.Y[i] === major; });
    // соседние ответы перекрываются на HORIZON свечей, поэтому независимых примеров примерно n / HORIZON
    const acc = ok / n, margin = 1.96 * Math.sqrt(0.25 / (n / Core.HORIZON)), baseline = base / n;
    return {
      net, history, bestEpoch, testFrom: parts.test[0],
      counts: { train: tr.X.length, val: va.X.length, test: n },
      acc, margin, baseline, proven: acc - margin > Math.max(0.5, baseline),
      predict: (kk, ii, i) => net.forward(norm(Core.features(kk, ii, i)))
    };
  }

  const api = { Net, train };
  if (typeof module !== 'undefined') module.exports = api; else root.NN = api;
})(this);
