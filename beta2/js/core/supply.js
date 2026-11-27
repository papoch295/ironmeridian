// Supply lines (Beta 2, #46, values in SUPPLY in units.js). Every SUPPLY.every seconds each team at war gets a supply
// network: starting from its capitals and ports (port provinces, shipyards, the coast of the home country) it spreads over
// neighbouring provinces held by the team. Provinces cut off from all of them (encircled) supply nobody.
// A ground unit is supplied while it stands in a networked province or within SUPPLY.r of one, or within SUPPLY.truck
// of a supplied supply truck. Without supply it gets no ammunition and no healing, and its firepower sinks over
// SUPPLY.fade seconds to 1 − SUPPLY.loss; with supply again it recovers SUPPLY.rec times as fast.
// Aircraft, helicopters and ships keep their own resupply at bases and ports. Unit fields: u.oos = seconds without
// supply (0 = full strength), u.nos = currently cut off. The network itself is rebuilt, not saved.
'use strict';

const Supply = {
  net: {},     // team → Uint8Array over provinces (1 = connected)
  list: {},    // team → connected province ids
  trucks: {},  // team → supplied supply trucks
  _adj: null,

  // Province neighbours (sharing an edge of the land grid), computed once.
  adj() {
    if (this._adj && this._adj.length === Geo.provinces.length) return this._adj;
    const G = Geo, gw = G.gw, gc = G.gc, pc = new Int16Array(gc.length).fill(-1);
    for (let i = 0; i < gc.length; i++) {
      const c = gc[i];
      if (c < 0) continue;
      const [x, y] = G.cellCenter(i);
      let best = -1, bd = 1e18;
      for (const pid of G.countries[c].provinces) { const p = G.provinces[pid], d = U.dist2(p.x, p.y, x, y); if (d < bd) { bd = d; best = pid; } }
      pc[i] = best;
    }
    const adj = G.provinces.map(() => new Set());
    for (let i = 0; i < pc.length; i++) {
      const a = pc[i];
      if (a < 0) continue;
      for (const j of [i + 1, i + gw]) {
        if (j >= pc.length || (j === i + 1 && j % gw === 0)) continue;
        const b = pc[j];
        if (b >= 0 && b !== a) { adj[a].add(b); adj[b].add(a); }
      }
    }
    return (this._adj = adj.map((s) => [...s]));
  },

  // Capitals, ports and shipyards feed the network; so does every coastal province of the owner's home country (supplied
  // by sea: exclaves and islands). Conquered coast needs a port or a shipyard.
  source(pr, pid) {
    const p = Geo.provinces[pid];
    return p.type === 'capital' || p.type === 'port' || pr.b.shipyard > 0 || (!!p.seaPt && Geo.countries[p.country].k === pr.o);
  },

  // Rebuild the networks of every team and update the supply state of all ground units (every SUPPLY.every seconds).
  tick(dt) {
    const S = Game.state, adj = this.adj(), n = S.prov.length;
    this.net = {}; this.list = {}; this.trucks = {};
    const teams = new Set();
    S.prov.forEach((pr) => { if (pr.o && Game.act[pr.o]) teams.add(Game.team(pr.o)); });
    for (const tm of teams) {
      const on = new Uint8Array(n), q = [];
      S.prov.forEach((pr, pid) => { if (pr.o && Game.team(pr.o) === tm && this.source(pr, pid)) { on[pid] = 1; q.push(pid); } });
      while (q.length) {
        const a = q.pop();
        for (const b of adj[a]) { const o = S.prov[b].o; if (!on[b] && o && Game.team(o) === tm) { on[b] = 1; q.push(b); } }
      }
      this.net[tm] = on;
      const ls = (this.list[tm] = []);
      for (let i = 0; i < n; i++) if (on[i]) ls.push(i);
    }
    // Supply trucks pass on supply only while they are supplied themselves.
    for (const u of S.units) if (UNIT_TYPES[u.t].supply && !u.inside && this.near(u, Game.team(u.s), false)) (this.trucks[Game.team(u.s)] = this.trucks[Game.team(u.s)] || []).push(u);
    const cut = [];
    for (const u of S.units) {
      const T = UNIT_TYPES[u.t];
      if (T.dom !== 'land' || u.inside) continue;
      const tm = Game.team(u.s), ok = u.emb || u.part || this.near(u, tm, true); // partisans live off the land
      if (ok) { if (u.oos) u.oos = Math.max(0, u.oos - dt * SUPPLY.rec); u.nos = false; }
      else {
        if (!u.nos && u.s === S.player) cut.push(u);
        u.nos = true; u.oos = Math.min(SUPPLY.fade, (u.oos || 0) + dt);
      }
    }
    if (cut.length) Game.emit('supplyLost', cut);
  },

  // Is (x, y) of a unit of team tm within reach of its network (and, with trucks, of a supplied truck)?
  near(u, tm, trucks) {
    const on = this.net[tm];
    if (!on) return !Game.act[u.s]; // a team without any province: only countries at peace count as supplied
    const p = Geo.provinceAt(u.x, u.y);
    if (p && on[p.id]) return true;
    if (this.reach(tm, u.x, u.y, SUPPLY.r * Generals.supR(u))) return true;
    if (trucks) for (const k of this.trucks[tm] || []) if (U.dist2(k.x, k.y, u.x, u.y) <= SUPPLY.truck * SUPPLY.truck) return true;
    return false;
  },
  // Any networked province of team tm within r of (x, y)? Without a network yet (just loaded) everything counts.
  reach(tm, x, y, r = SUPPLY.r) {
    const ls = this.list[tm];
    if (!ls) return true;
    const r2 = r * r;
    for (const pid of ls) { const q = Geo.provinces[pid]; if (U.dist2(q.x, q.y, x, y) <= r2) return true; }
    return false;
  },

  // Firepower factor of a unit (Sim.hitUnit).
  k(u) { return u.oos ? 1 - SUPPLY.loss * Math.min(1, u.oos / SUPPLY.fade) : 1; },
};
