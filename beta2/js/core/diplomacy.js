// Diplomacy and espionage (Beta 2, #54/#16, values in DIPLO and SPY in units.js).
// Relations: every country has a relation to the player (S.dip.rel, −100…+100): allies start friendly, enemies
// hostile. Aid packages raise it, war declarations, conquests and failed spy missions lower it; it drifts back towards
// 0 in peace. Peace: the player offers peace to an enemy alliance; it accepts when it is weary, has lost ground or likes
// the player (Diplomacy.peaceScore), never in the first minutes of a war. Peace keeps the front as it is (status quo),
// troops in the other side's territory withdraw, and a truce keeps escalations away for a while. AI alliances also make
// peace among themselves when both are worn out. Alliances: neutral countries with a good relation can be invited into
// the player's alliance (and may ask on their own). The AI offers peace or alliances in a dialog (S.dip.pend).
// Espionage: an intelligence HQ (building 'intel') runs one mission at a time against a country: reveal its attack
// plans, sabotage the production of one province, or make its troops visible. Missions cost money and may fail.
'use strict';

const Diplomacy = {
  // ---------- State ----------
  fresh(S) {
    const D = { rel: {}, since: {}, truce: {}, cd: {}, aid: {}, pend: null, last: {}, peace: 0, intel: {}, vis: {}, t: DIPLO.every };
    for (const k in S.side) D.rel[k] = this.base(S, k);
    for (const key in S.war) D.since[key] = S.t;
    return D;
  },
  base(S, k) { const p = S.player; return k === p ? 100 : Game.allied(k, p) ? DIPLO.rel.ally : Game.hostile(k, p) ? DIPLO.rel.foe : DIPLO.rel.neutral; },
  rel(k) { const D = Game.state.dip; return D && D.rel[k] !== undefined ? D.rel[k] : 0; },
  addRel(k, v) { const D = Game.state.dip; if (!D || k === Game.state.player) return; D.rel[k] = U.clamp((D.rel[k] || 0) + v, -100, 100); },
  truce(ta, tb) { const D = Game.state.dip; return !!(D && D.truce[Game.warKey(ta, tb)] > Game.state.t); },

  // ---------- Peace ----------
  // Readiness of alliance tm to make peace with the player's alliance: 0.25 base, + war weariness, + share of its
  // home victory points lost, − share gained, + relation. Accepted from DIPLO.accept on. Null while the war is too young.
  peaceScore(tm) {
    const S = Game.state, pt = Game.team(S.player), D = S.dip;
    if (!D || !Game.atWar(tm, pt)) return null;
    if (S.t - (D.since[Game.warKey(tm, pt)] ?? 0) < DIPLO.peaceMin) return null;
    const keys = Game.teamKeys(tm).filter((k) => Game.countProv(k));
    if (!keys.length) return 1;
    let w = 0, pw = 0, rel = 0, hv = 0;
    // Conquests sour relations, but must not make peace harder than plain enmity does.
    for (const k of keys) { const p = Geo.byKey[k].power || 1; w += (S.side[k].ww || 0) * p; rel += Math.max(DIPLO.rel.foe, this.rel(k)) * p; pw += p; }
    for (let i = 0; i < S.prov.length; i++) if (S.team[Geo.countries[Geo.provinces[i].country].k] === tm) hv += PROVINCE_TYPES[Geo.provinces[i].type].vp;
    const gain = Game.vpGain()[tm] || 0;
    return 0.25 + (w / pw) / 100 * 0.5 + Math.max(0, -gain) / Math.max(1, hv) * 1.5 - Math.max(0, gain) / Math.max(1, hv) * 1.5 + (rel / pw) / 200;
  },
  // Why the player cannot offer peace to alliance tm now ('dipTooEarly', 'dipCooldown', 'dipNoWar') or null.
  canPeace(tm) {
    const S = Game.state, pt = Game.team(S.player);
    if (!Game.atWar(tm, pt)) return 'dipNoWar';
    if (this.peaceScore(tm) === null) return 'dipTooEarly';
    if (S.t < (S.dip.cd['p' + tm] || 0)) return 'dipCooldown';
    return null;
  },
  offerPeace(tm) {
    const why = this.canPeace(tm);
    if (why) return why;
    const S = Game.state;
    if (this.peaceScore(tm) < DIPLO.accept) { S.dip.cd['p' + tm] = S.t + DIPLO.cooldown; Game.emit('dipRefused', { kind: 'peace', tm }); return 'dipRefused'; }
    this.makePeace(Game.team(S.player), tm);
    return null;
  },
  makePeace(ta, tb) {
    const S = Game.state, key = Game.warKey(ta, tb);
    if (!S.war[key]) return false;
    // Status quo: ground troops standing in the other side's territory go home (ordered while the war still counts,
    // so the path may lead through countries that are about to become neutral); the AI plans anew.
    for (const u of S.units) {
      if (u.inside || UNIT_TYPES[u.t].dom !== 'land') continue;
      const tu = Game.team(u.s);
      if (tu !== ta && tu !== tb) continue;
      const p = Geo.provinceAt(u.x, u.y), o = p && S.prov[p.id].o;
      if (!o || Game.team(o) === tu || (Game.team(o) !== ta && Game.team(o) !== tb)) continue;
      const home = Game.nearestOwnProvince(u.x, u.y, u.s, false);
      if (home) Game.order([u], { k: 'move', x: home.x, y: home.y });
    }
    delete S.war[key]; delete S.dip.since[key];
    S.dip.truce[key] = S.t + DIPLO.truce;
    Game.rebuild(true);
    for (const k of Game.teamKeys(ta).concat(Game.teamKeys(tb))) if (S.ai[k]) S.ai[k].off = { ph: 'wait', t: S.t + 60 };
    const pt = Game.team(S.player);
    if (ta === pt || tb === pt) { S.dip.peace++; for (const k of Game.teamKeys(ta === pt ? tb : ta)) this.addRel(k, DIPLO.peaceRel); }
    Render.dirty = true; Render.dirtyMini = true;
    Game.emit('peace', { a: ta, b: tb });
    return true;
  },

  // ---------- Alliances and aid ----------
  // A neutral country (not at war) with a good relation may join the player's alliance (it leaves its own).
  canInvite(k) {
    const S = Game.state, pt = Game.team(S.player);
    if (!S.side[k] || k === S.player || Game.team(k) === pt) return 'dipNoInvite';
    if (Game.act[k] || Object.keys(S.war).some((w) => w.split('|').includes(Game.team(k)))) return 'dipAtWar';
    if (S.t < (S.dip.cd['a' + k] || 0)) return 'dipCooldown';
    return null;
  },
  invite(k) {
    const why = this.canInvite(k);
    if (why) return why;
    const S = Game.state;
    if (this.rel(k) < DIPLO.allyRel) { S.dip.cd['a' + k] = S.t + DIPLO.cooldown; Game.emit('dipRefused', { kind: 'ally', k }); return 'dipRefused'; }
    this.join(k);
    return null;
  },
  join(k) {
    const S = Game.state, pt = Game.team(S.player);
    S.team[k] = pt;
    for (const key in S.war) { const [a, b] = key.split('|'); if (a === pt || b === pt) S.dip.since[key] = S.dip.since[key] ?? S.t; }
    Game.rebuild(true);
    Game.mobilize(pt);
    this.addRel(k, 10);
    Render.dirty = true; Render.dirtyMini = true;
    Game.emit('dipJoined', { k });
  },
  canAid(k, kind) {
    const S = Game.state, c = DIPLO.aid[kind];
    if (!c || !S.side[k] || k === S.player || Game.hostile(k, S.player)) return 'dipNoAid';
    if (S.t < (S.dip.aid[k] || 0)) return 'dipCooldown';
    if (!Game.afford(S.player, c)) return 'noMoney';
    return null;
  },
  aid(k, kind) {
    const why = this.canAid(k, kind);
    if (why) return why;
    const S = Game.state, c = DIPLO.aid[kind], s = S.side[k];
    Game.pay(S.player, c);
    s.m += c.m || 0; s.i += c.i || 0; s.o += c.o || 0;
    this.addRel(k, DIPLO.aidRel);
    S.dip.aid[k] = S.t + DIPLO.aidCd;
    Game.emit('dipAid', { k, kind });
    return null;
  },

  // ---------- Every 5 s: drift, AI offers, AI peace ----------
  tick() {
    const S = Game.state, D = S.dip;
    if (!D || S.over) return;
    const pt = Game.team(S.player);
    for (const k in D.rel) if (k !== S.player && !Game.hostile(k, S.player)) {
      const r = D.rel[k], b = Game.allied(k, S.player) ? DIPLO.rel.ally : 0;
      if (r !== b) D.rel[k] = r > b ? Math.max(b, r - DIPLO.drift * 5 / 60) : Math.min(b, r + DIPLO.drift * 5 / 60);
    }
    if (S.t < D.t) return;
    D.t = S.t + DIPLO.every;
    // AI alliances at war with each other make peace when both are worn out.
    for (const key in S.war) {
      const [a, b] = key.split('|');
      if (a === pt || b === pt || S.t - (D.since[key] ?? 0) < DIPLO.aiPeaceMin) continue;
      if (this.teamWeary(a) >= DIPLO.aiPeaceW && this.teamWeary(b) >= DIPLO.aiPeaceW) this.makePeace(a, b);
    }
    // An open offer is shown again (e.g. after an event dialog or loading); the self test plays an idle player.
    if (D.pend) { Game.emit('dipOffer', D.pend); return; }
    if (SelfTest.active) return;
    // An enemy alliance in trouble offers peace; a friendly neutral country offers to join.
    for (const key in S.war) {
      const [a, b] = key.split('|'), tm = a === pt ? b : b === pt ? a : null;
      if (!tm || S.t < (D.last['p' + tm] || 0)) continue;
      const sc = this.peaceScore(tm);
      if (sc !== null && sc >= DIPLO.offer) { D.pend = { kind: 'peace', tm }; D.last['p' + tm] = S.t + DIPLO.offerGap; Game.emit('dipOffer', D.pend); return; }
    }
    const atWar = Object.keys(S.war).some((w) => w.split('|').includes(pt));
    if (!atWar) return;
    for (const k in D.rel) {
      if (D.rel[k] < DIPLO.offerRel || this.canInvite(k) || S.t < (D.last['a' + k] || 0) || !Game.countProv(k)) continue;
      D.pend = { kind: 'ally', k }; D.last['a' + k] = S.t + DIPLO.offerGap * 2; Game.emit('dipOffer', D.pend); return;
    }
  },
  teamWeary(tm) {
    const S = Game.state;
    let w = 0, pw = 0;
    for (const k of Game.teamKeys(tm)) if (Game.countProv(k)) { const p = Geo.byKey[k].power || 1; w += (S.side[k].ww || 0) * p; pw += p; }
    return pw ? w / pw : 0;
  },
  // The player's answer to an AI offer.
  answer(yes) {
    const S = Game.state, P = S.dip && S.dip.pend;
    if (!P) return false;
    S.dip.pend = null;
    if (!yes) { if (P.kind === 'ally') this.addRel(P.k, -10); Game.emit('dipDeclined', P); return true; }
    if (P.kind === 'peace' && Game.atWar(P.tm, Game.team(S.player))) this.makePeace(Game.team(S.player), P.tm);
    if (P.kind === 'ally' && !this.canInvite(P.k)) this.join(P.k);
    return true;
  },

  // Relations react to wars and conquests (wired below).
  onWar({ a, b, why }) {
    const S = Game.state, D = S.dip;
    if (!D) return;
    D.since[Game.warKey(a, b)] = S.t;
    const pt = Game.team(S.player);
    if (a !== pt && b !== pt) return;
    const foe = a === pt ? b : a;
    for (const k of Game.teamKeys(foe)) D.rel[k] = Math.min(D.rel[k] || 0, DIPLO.rel.foe);
    // The player's own declaration of war (not an escalation against the player) worries everybody else.
    if (a === pt && why !== 'esc') for (const k in D.rel) if (!Game.allied(k, S.player) && !Game.hostile(k, S.player)) this.addRel(k, DIPLO.aggrRel);
  },
  onCaptured({ pid, side, prev }) {
    const S = Game.state;
    if (side === S.player && prev && prev !== S.player) this.addRel(prev, DIPLO.capRel);
  },
};

const Spy = {
  KINDS: ['plans', 'sab', 'recon'],
  chance(pr) { return Math.min(0.95, SPY.ok + SPY.okLvl * ((pr.b.intel || 1) - 1)); },
  cost(kind) { return { m: SPY.cost[kind], i: 0, o: 0 }; },
  // Countries a mission can target: everybody outside the player's alliance that still holds provinces.
  targets() {
    const S = Game.state;
    return Object.keys(S.side).filter((k) => !Game.allied(k, S.player) && Game.countProv(k))
      .sort((a, b) => (Game.hostile(b, S.player) ? 1 : 0) - (Game.hostile(a, S.player) ? 1 : 0) || (Geo.byKey[b].power || 0) - (Geo.byKey[a].power || 0));
  },
  can(pid, k, kind) {
    const S = Game.state, pr = S.prov[pid];
    if (pr.o !== S.player) return 'notOwned';
    if (!pr.b.intel) return 'needBuilding';
    if (pr.spy) return 'spyBusy';
    if (!S.side[k] || Game.allied(k, S.player) || !SPY.cost[kind]) return 'spyNoTarget';
    if (!Game.afford(S.player, this.cost(kind))) return 'noMoney';
    return null;
  },
  start(pid, k, kind) {
    const why = this.can(pid, k, kind);
    if (why) return why;
    const pr = Game.state.prov[pid];
    Game.pay(pr.o, this.cost(kind));
    pr.spy = { k, kind, t: 0, total: SPY.time[kind] * TIME_SCALE };
    return null;
  },
  cancel(pid) {
    const pr = Game.state.prov[pid];
    if (!pr.spy) return;
    Game.state.side[pr.o].m += SPY.cost[pr.spy.kind];
    pr.spy = null;
  },
  // From Game.productionStep.
  step(dt) {
    const S = Game.state;
    S.prov.forEach((pr, pid) => {
      const M = pr.spy;
      if (!M) return;
      if (pr.o !== S.player || !pr.b.intel) { pr.spy = null; return; }
      M.t += dt;
      if (M.t < M.total) return;
      pr.spy = null;
      if (Math.random() > this.chance(pr) || !Game.countProv(M.k)) { Diplomacy.addRel(M.k, SPY.fail); Game.emit('spyDone', { k: M.k, kind: M.kind, ok: false }); return; }
      const D = S.dip, until = S.t + SPY.dur[M.kind];
      let at = null;
      if (M.kind === 'plans') D.intel[M.k] = until;
      else if (M.kind === 'recon') D.vis[M.k] = until;
      else {
        // Sabotage: the province of the target with the most valuable production (or its capital) stands still.
        let best = null, bv = -1;
        S.prov.forEach((q, i) => {
          if (q.o !== M.k) return;
          const v = q.q.reduce((s, it) => s + (it.cost ? it.cost.m * (it.n || 1) : 0), 0) + (q.res ? 2000 : 0) + (Geo.provinces[i].type === 'capital' ? 500 : 0) + q.lvl * 10;
          if (v > bv) { bv = v; best = i; }
        });
        if (best !== null) { S.prov[best].sab = until; at = best; }
      }
      Game.emit('spyDone', { k: M.k, kind: M.kind, ok: true, pid: at });
    });
  },
  // Revealed attack plan of country k for the UI: { pid, ph, t } or null.
  plan(k) {
    const S = Game.state, D = S.dip;
    if (!D || !(D.intel[k] > S.t)) return null;
    const O = S.ai[k] && S.ai[k].off;
    if (!O) return { pid: null, ph: 'none' };
    return { pid: O.main ?? null, ph: O.ph, t: O.ph === 'wait' ? Math.max(0, (O.t || S.t) - S.t) : 0 };
  },
  visible(side) { const D = Game.state.dip; return !!(D && D.vis[side] > Game.state.t); },
};

Game.on('war', (e) => Diplomacy.onWar(e));
Game.on('captured', (e) => Diplomacy.onCaptured(e));
