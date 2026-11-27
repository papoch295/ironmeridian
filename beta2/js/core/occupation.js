// Occupation and resistance (Beta 2, #45, values in OCCUPY in units.js). A province taken from a country that is not
// allied with the conqueror is occupied (pr.occ = { h: home country, p: integration 0–1, r: resistance 0–100 }).
// It yields only OCCUPY.start of its income at first, rising to full over OCCUPY.time seconds – but only while a
// garrison holds the centre (land units of the owner's alliance, infantry counts double, OCCUPY.need points).
// Without one the resistance grows; at 100 the home country rises: partisans (infantry of the home country) appear,
// the guard post is overrun (defence 0) and the province falls back unless the garrison beats them. Liberating a
// province (owner allied with its home country again) ends the occupation at once. Applies to every country alike.
'use strict';

const Occupy = {
  on() { const S = Game.state; return !!(S && S.ocp && S.ocp.on); },
  // Income factor of a province (Game.incomeAll, province panel).
  incK(pr) { return pr.occ ? OCCUPY.start + (1 - OCCUPY.start) * pr.occ.p : 1; },
  // Garrison points: land units of the owner's alliance near the province centre, infantry (soft) double.
  garrison(pid) {
    const S = Game.state, pr = S.prov[pid], p = Geo.provinces[pid];
    let g = 0;
    for (const u of Game.hash.query(p.x, p.y, OCCUPY.r, [])) {
      const T = UNIT_TYPES[u.t];
      if (T.dom !== 'land' || u.emb || u.inside || !Game.allied(u.s, pr.o)) continue;
      g += T.cls === 'soft' ? 2 : 1;
    }
    return g;
  },

  // Sim.capture: start, keep or end the occupation.
  captured(pid, side) {
    const S = Game.state, pr = S.prov[pid];
    if (!this.on()) { pr.occ = null; return; }
    const home = Geo.countries[Geo.provinces[pid].country].k;
    if (Game.allied(side, home)) { pr.occ = null; return; } // liberated (or retaken by the partisans)
    // A province changing hands between two occupiers starts over, the resistance stays.
    pr.occ = { h: home, p: 0, r: Math.max(OCCUPY.init, pr.occ ? pr.occ.r : 0), w: 0 };
  },

  // Every half second from Sim.step.
  tick(dt) {
    if (!this.on()) return;
    const S = Game.state, m = dt / 60;
    S.prov.forEach((pr, pid) => {
      const O = pr.occ;
      if (!O) return;
      if (!pr.o || Game.allied(pr.o, O.h)) { pr.occ = null; return; }
      const g = this.garrison(pid), full = g >= OCCUPY.need, p = Geo.provinces[pid];
      const rise = OCCUPY.rise * (p.type === 'capital' ? OCCUPY.capital : 1);
      // Integration only advances under a garrison (half pace with a weak one).
      if (g) O.p = Math.min(1, O.p + dt / OCCUPY.time * (full ? 1 : OCCUPY.weak));
      // A country at peace with the occupier does not fight back; otherwise the resistance grows without a garrison.
      const fights = Game.hostile(O.h, pr.o);
      if (full || !fights) O.r = Math.max(0, O.r - OCCUPY.fall * m);
      else O.r = Math.min(100, O.r + rise * m * (g ? OCCUPY.weakRise : 1));
      if (O.p >= 1) { pr.occ = null; Game.emit('integrated', { pid, side: pr.o }); return; }
      if (O.r >= OCCUPY.warn && !O.w) { O.w = 1; Game.emit('unrest', { pid, side: pr.o, home: O.h }); }
      if (O.r >= 100 && fights) this.uprising(pid);
    });
  },

  // Partisans of the home country appear around the centre and attack it; the guard post is overrun.
  uprising(pid) {
    const S = Game.state, pr = S.prov[pid], O = pr.occ, p = Geo.provinces[pid];
    const vp = PROVINCE_TYPES[p.type].vp, n = vp >= 5 ? OCCUPY.n[1] : vp >= 2 ? 2 : OCCUPY.n[0];
    const us = [];
    for (let i = 0; i < n; i++) {
      let x = p.x, y = p.y;
      for (let k = 0; k < 8; k++) {
        const a = Math.random() * Math.PI * 2, d = 0.3 + Math.random() * 0.3, q = Geo.provinceAt(p.x + Math.cos(a) * d, p.y + Math.sin(a) * d);
        if (q && q.id === pid) { x = p.x + Math.cos(a) * d; y = p.y + Math.sin(a) * d; break; }
      }
      const u = Game.spawn('inf', O.h, x, y);
      u.part = 1; u.hp = UNIT_TYPES.inf.hp * OCCUPY.hp;
      us.push(u);
    }
    Game.order(us, { k: 'amove', x: p.x, y: p.y });
    pr.def = 0; pr.calm = 0;
    O.r = OCCUPY.after; O.w = 0;
    Game.cmdDirty();
    Game.emit('uprising', { pid, side: pr.o, home: O.h, n: us.length });
  },
};
