// Generals and automation (Beta 2, #53, values in GENERAL in units.js). A general is a person with a name, one trait
// and a rank (S.gens: id → { id, s, name, tr, xp, rk, army }). The player appoints generals for money (the price rises
// with every general, at most 1 + victory points / GENERAL.perVp at a time) and puts each in charge of one army
// (a.gen). The trait strengthens the units of that army; experience from destroyed enemies raises the rank and with it
// the bonus. If the army is wiped out, its general is lost. An army with a general can be handed over (a.auto):
// 'def' holds the sector where it stood and strikes at enemies that come close, 'atk' picks targets within supply
// reach where it has the upper hand and attacks in phases (Tactics), falling back after heavy losses. Own orders
// pause the automation for GENERAL.pause seconds. Large AI countries get generals too; they lead the AI's offensives.
'use strict';

const Generals = {
  byUnit: new Map(),  // unit id → general (rebuilt every AI frame)

  // ---------- People ----------
  NAMES: {
    W: [['Anna', 'Thomas', 'Michael', 'Sarah', 'James', 'Lukas', 'Erik', 'Paul', 'Laura', 'Daniel', 'Mark', 'Julia', 'Claire', 'Henrik'],
      ['Becker', 'Hartmann', 'Collins', 'Weber', 'Novak', 'Lindqvist', 'Moreau', 'Carter', 'Brandt', 'Keller', 'Hayes', 'Vogel', 'Dupont', 'Jansen']],
    E: [['Ivan', 'Dmitri', 'Oleg', 'Sergei', 'Anna', 'Pavel', 'Yuri', 'Nikolai', 'Arkadi', 'Irina', 'Wang', 'Li', 'Reza', 'Omid'],
      ['Volkov', 'Morozov', 'Petrov', 'Sokolov', 'Orlov', 'Belov', 'Kuznetsov', 'Zaitsev', 'Lebedev', 'Gromov', 'Chen', 'Zhao', 'Karimi', 'Tehrani']],
  },
  candidate(side) {
    const N = this.NAMES[EAST_DOCTRINE.has(side) ? 'E' : 'W'], pick = (a) => a[Math.floor(Math.random() * a.length)];
    return { name: pick(N[0]) + ' ' + pick(N[1]), tr: pick(Object.keys(GENERAL.traits)) };
  },
  // The next candidate the player can appoint (kept in the state so it does not change on every look).
  next(side) {
    const S = Game.state, C = (S.genNext = S.genNext || {});
    return C[side] || (C[side] = this.candidate(side));
  },
  reroll(side) { (Game.state.genNext = Game.state.genNext || {})[side] = this.candidate(side); },
  of(side) { return Object.values(Game.state.gens || {}).filter((g) => g.s === side); },
  get(id) { return id != null && Game.state.gens ? Game.state.gens[id] || null : null; },
  vp(side) { let v = 0; Game.state.prov.forEach((pr, pid) => { if (pr.o === side) v += PROVINCE_TYPES[Geo.provinces[pid].type].vp; }); return v; },
  limit(side) { return 1 + Math.floor(this.vp(side) / GENERAL.perVp); },
  cost(side) { return { m: GENERAL.cost * (1 + this.of(side).length), i: 0, o: 0 }; },
  // Why the player cannot appoint a general for army k now, or null.
  canAppoint(k) {
    const S = Game.state, a = S.groups && S.groups[k], me = S.player;
    if (!a) return 'notOwned';
    if (a.gen != null && this.get(a.gen)) return 'genHas';
    if (!a.ids.some((id) => Game.unit(id))) return 'genNoUnits';
    if (this.of(me).length >= this.limit(me)) return 'genLimit';
    if (!Game.afford(me, this.cost(me))) return 'noMoney';
    return null;
  },
  appoint(k) {
    const why = this.canAppoint(k);
    if (why) return why;
    const S = Game.state, me = S.player, c = this.cost(me), C = this.next(me);
    Game.pay(me, c);
    const g = this.make(me, C, k);
    S.groups[k].gen = g.id;
    this.reroll(me);
    Game.emit('genAppointed', { g, k });
    return null;
  },
  make(side, C, army) {
    const S = Game.state;
    S.gens = S.gens || {}; S.genN = (S.genN || 0) + 1;
    return (S.gens[S.genN] = { id: S.genN, s: side, name: C.name, tr: C.tr, xp: 0, rk: 0, army });
  },
  dismiss(k) {
    const S = Game.state, a = S.groups && S.groups[k];
    if (!a || a.gen == null) return;
    delete S.gens[a.gen]; a.gen = null; a.auto = null;
  },

  // ---------- Effects (Sim.hitUnit, Sim.updateUnit, Supply) ----------
  // Trait strength grows by GENERAL.rankK per rank.
  power(g) { return 1 + GENERAL.rankK * g.rk; },
  // Current size of the trait bonus in percent (UI).
  pct(g) { return Math.round(Object.values(GENERAL.traits[g.tr])[0] * this.power(g) * 100); },
  fx(u, key) { const g = this.byUnit.get(u.id); if (!g) return 0; const T = GENERAL.traits[g.tr]; return T[key] ? T[key] * this.power(g) : 0; },
  atk(u, w) {
    const g = this.byUnit.get(u.id);
    if (!g) return 1;
    const T = GENERAL.traits[g.tr], c = UNIT_TYPES[u.t].cls, k = this.power(g);
    if (T.veh && c !== 'soft' && UNIT_TYPES[u.t].dom === 'land') return 1 + T.veh * k;
    if (T.inf && c === 'soft') return 1 + T.inf * k;
    if (T.arty && w && (w.indirect || w.standoff)) return 1 + T.arty * k;
    return 1;
  },
  def(u) { const v = this.fx(u, 'def'); return v ? 1 - v : 1; },
  spd(u) { return 1 + this.fx(u, 'spd'); },
  supR(u) { return 1 + this.fx(u, 'sup'); },

  // ---------- Every AI frame: unit map, losses, experience, automation ----------
  tick(S) {
    S.gens = S.gens || {};
    const G = S.groups || {};
    this.byUnit.clear();
    for (const id in S.gens) {
      const g = S.gens[id];
      if (g.s === S.player) {
        const a = G[g.army];
        if (a && a.gen !== g.id) { delete S.gens[id]; continue; } // replaced (should not happen)
        const alive = a ? a.ids.filter((x) => Game.unit(x)) : [];
        // Army wiped out: the general is lost with it (disbanding dismisses the general first).
        if (!alive.length) {
          if (a) { a.gen = null; a.auto = null; }
          delete S.gens[id];
          Game.emit('genLost', { g, k: g.army });
          continue;
        }
        for (const x of alive) this.byUnit.set(x, g);
      } else {
        // AI generals lead the battle groups of their country's running offensive.
        const O = S.ai[g.s] && S.ai[g.s].off;
        if (!Game.countProv(g.s)) { delete S.gens[id]; continue; }
        if (O && O.groups && O.ph !== 'wait') { const grp = O.groups[(g.n || 0) % O.groups.length]; if (grp) for (const x of grp.ids) this.byUnit.set(x, g); }
      }
    }
    this.aiAppoint(S);
    for (const k in G) if (G[k].gen != null && G[k].auto) this.auto(S, k, G[k]);
  },

  // Experience: the general gains the destroyed enemy value (in thousands) of the kills of the units it leads.
  killed({ u, killer }) {
    if (!killer) return;
    const g = this.byUnit.get(killer.id);
    if (!g || !Game.hostile(g.s, u.s)) return;
    const c = UNIT_TYPES[u.t].cost;
    g.xp += (c.m + c.i) / 1000;
    while (g.rk < GENERAL.xp.length && g.xp >= GENERAL.xp[g.rk]) { g.rk++; Game.emit('genPromoted', { g }); }
  },

  // AI: countries of at least GENERAL.aiPow power get one general each (two on Hard) once they are at war.
  aiAppoint(S) {
    if (S.t < (S.genAiT || 0)) return;
    S.genAiT = S.t + 20;
    const n = S.diff === 'hard' ? 2 : 1;
    for (const k in S.side) {
      if (k === S.player || !Game.act[k] || (Geo.byKey[k].power || 0) < GENERAL.aiPow || !Game.countProv(k)) continue;
      const have = this.of(k);
      for (let i = have.length; i < n; i++) { const g = this.make(k, this.candidate(k), null); g.n = i; }
    }
  },

  // ---------- Automation of the player's armies ----------
  auto(S, k, a) {
    const us = a.ids.map((id) => Game.unit(id)).filter((u) => u && !u.inside && UNIT_TYPES[u.t].dom === 'land');
    if (!us.length) return;
    if (S.t < (a.autoP || 0) || S.t < (a.autoT || 0)) return;
    a.autoT = S.t + GENERAL.think;
    const g = a.task, busy = g && g.ph !== 'done' && g.ph !== 'hold' && g.k !== 'hold';
    const [cx, cy] = Tactics.center(us), me = S.player;
    const newTask = (kind, x, y, pid) => {
      const t = { ids: a.ids.slice(), side: me, ret: a.ret === false ? 0 : Tactics.RETREAT, auto: 1 };
      Tactics.task(t, kind, x, y, pid);
      a.task = t;
      Game.emit('genOrder', { k, kind, x, y, pid });
    };
    if (a.auto === 'def') {
      if (a.ax == null) { a.ax = cx; a.ay = cy; }
      // Enemies near the sector: strike at the closest visible group of ground units.
      let best = null, bd = GENERAL.defR * GENERAL.defR;
      for (const e of Game.hash.query(a.ax, a.ay, GENERAL.defR, [])) {
        if (!Game.hostile(me, e.s) || UNIT_TYPES[e.t].dom !== 'land' || !Sim.sees(me, e)) continue;
        const d = U.dist2(e.x, e.y, a.ax, a.ay);
        if (d < bd) { bd = d; best = e; }
      }
      if (best) { if (!busy) newTask('advance', best.x, best.y, null); return; }
      // Quiet: back to the sector and dig in.
      if (busy) return;
      if (U.dist(cx, cy, a.ax, a.ay) > 0.6) { if (!g || g.k !== 'advance' || g.ph === 'done' || g.ph === 'hold') newTask('advance', a.ax, a.ay, null); }
      else if (!g || g.k !== 'hold') newTask('hold');
      return;
    }
    // 'atk': rest after a retreat or heavy losses, otherwise attack the best target within supply reach.
    if (busy) return;
    if (g && g.ph === 'hold' && g.k === 'attack' && g.pid != null && Game.hostile(me, S.prov[g.pid].o)) { a.autoT = S.t + GENERAL.rest; newTask('hold'); return; }
    const hp = us.reduce((s, u) => s + u.hp / UNIT_TYPES[u.t].hp, 0) / us.length;
    if (hp < GENERAL.minHp) { if (!g || g.k !== 'hold') newTask('hold'); return; }
    const own = AI.value(us), tm = Game.team(me);
    let best = null, bs = 1e9;
    S.prov.forEach((pr, pid) => {
      if (!Game.hostile(me, pr.o)) return;
      const p = Geo.provinces[pid], d = U.dist(cx, cy, p.x, p.y);
      if (d > GENERAL.atkR || !Supply.reach(tm, p.x, p.y, SUPPLY.r * 1.2)) return;
      const foe = AI.foeValue(S, me, pid);
      if (foe * GENERAL.sup > own) return;
      const s = d + foe / Math.max(1, own) * 4 - (p.type === 'capital' ? 1 : 0);
      if (s < bs) { bs = s; best = pid; }
    });
    if (best !== null) newTask('attack', Geo.provinces[best].x, Geo.provinces[best].y, best);
    else if (!g || g.k !== 'hold') newTask('hold');
  },

  // Own orders pause the automation for a while.
  pause(units) {
    const S = Game.state, G = S.groups || {};
    for (const k in G) if (G[k].auto && units.some((u) => G[k].ids.includes(u.id))) { G[k].autoP = S.t + GENERAL.pause; Game.emit('genPaused', { k }); }
  },
  setAuto(k, mode) {
    const S = Game.state, a = S.groups[k];
    if (!a || a.gen == null) return;
    a.auto = mode || null; a.autoP = 0; a.autoT = 0;
    if (mode === 'def') { const us = a.ids.map((id) => Game.unit(id)).filter(Boolean); [a.ax, a.ay] = Tactics.center(us); }
  },
};

Game.on('killed', (e) => Generals.killed(e));
