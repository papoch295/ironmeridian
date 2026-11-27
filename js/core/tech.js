// Technology tree (Beta 2, #43, values in TECH in units.js). Every country has four branches (ground forces, air force,
// navy, missiles & electronics) with TECH.max levels each (S.side[k].tech). A level is researched in a research
// facility (lab tab): it costs money and industry, takes longer the higher the level and runs faster in a bigger lab.
// Every lab works on one level at a time (pr.res, separate from the production queue), and one branch can only be in
// research in one lab at a time. Levels raise the firepower and lower the damage taken of the branch's units; the
// missile branch raises missile damage and the sight of all units. The last level of a branch unlocks its top units
// and weapons (TECH.lock). AI countries research by the same rules (AI.research).
'use strict';

const Tech = {
  newTech() { const t = {}; for (const b of TECH.branches) t[b] = 0; return t; },
  lvl(side, b) { const s = Game.state.side[side]; return (s && s.tech && s.tech[b]) || 0; },
  branchOf(T) { return T.dom === 'sea' ? 'sea' : T.dom === 'air' ? 'air' : 'land'; },

  // ---------- Effects (Sim.hitUnit, Sim.visibility, Sim.resolveMissiles) ----------
  atk(u) { return 1 + TECH.atk * this.lvl(u.s, this.branchOf(UNIT_TYPES[u.t])); },
  def(u) { return 1 - TECH.def * this.lvl(u.s, this.branchOf(UNIT_TYPES[u.t])); },
  mslK(side) { return 1 + TECH.msl * this.lvl(side, 'msl'); },
  visK(side) { return 1 + TECH.vis * this.lvl(side, 'msl'); },
  // Branch whose last level the unit, missile or warhead `key` still needs, or null.
  locked(side, key) { const b = TECH.lock[key]; return b && this.lvl(side, b) < TECH.max ? b : null; },
  unlocks(b) { return Object.keys(TECH.lock).filter((k) => TECH.lock[k] === b); },

  // ---------- Research ----------
  busy(side, b) { return Game.state.prov.some((pr) => pr.o === side && pr.res && pr.res.b === b); },
  cost(side, b, lab) {
    const L = this.lvl(side, b) + 1;
    return { m: TECH.cost.m[0] + TECH.cost.m[1] * L, i: TECH.cost.i[0] + TECH.cost.i[1] * L, o: 0,
      t: (TECH.t0 + TECH.tL * L) * TIME_SCALE * (1 - TECH.labK * Math.max(0, (lab || 1) - 1)) };
  },
  // Null when possible, otherwise a reason key for the UI.
  can(pid, b) {
    const pr = Game.state.prov[pid];
    if (!pr.o) return 'notOwned';
    if (!pr.b.lab) return 'needBuilding';
    if (!TECH.branches.includes(b)) return 'maxLevel';
    if (this.lvl(pr.o, b) >= TECH.max) return 'maxLevel';
    if (pr.res) return 'labBusy';
    if (this.busy(pr.o, b)) return 'techBusy';
    if (!Game.afford(pr.o, this.cost(pr.o, b, pr.b.lab))) return 'noMoney';
    return null;
  },
  start(pid, b) {
    const why = this.can(pid, b);
    if (why) return why;
    const pr = Game.state.prov[pid], c = this.cost(pr.o, b, pr.b.lab);
    Game.pay(pr.o, c);
    pr.res = { b, lvl: this.lvl(pr.o, b) + 1, t: 0, total: c.t, cost: { m: c.m, i: c.i, o: 0 } };
    return null;
  },
  cancel(pid) {
    const pr = Game.state.prov[pid], R = pr.res;
    if (!R || !pr.o) return;
    const s = Game.state.side[pr.o];
    s.m += R.cost.m; s.i += R.cost.i;
    pr.res = null;
  },

  // From Game.productionStep: research advances like production (difficulty and events count, not in fallout).
  step(dt) {
    const S = Game.state;
    S.prov.forEach((pr, pid) => {
      const R = pr.res;
      if (!R) return;
      if (!pr.o || !pr.b.lab) { pr.res = null; return; }
      if (Sim.inFallout(Geo.provinces[pid]) || pr.sab > S.t) return;
      R.t += dt * Game.eK(pr.o, 'build') * Events.modK(pr.o, 'prod');
      if (R.t < R.total) return;
      pr.res = null;
      const s = S.side[pr.o];
      s.tech = s.tech || this.newTech();
      s.tech[R.b] = Math.min(TECH.max, Math.max(s.tech[R.b] || 0, R.lvl));
      Game.emit('tech', { side: pr.o, b: R.b, lvl: s.tech[R.b], pid });
    });
  },
};
