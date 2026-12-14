import { BALLSET } from './ballset.js';
// 8-ball rules engine (WPA-style, no called pockets). Fed by shot records, which are built from
// either ground-truth sim events or the tracker's events, so both can be compared.

/** events: [{type:'hit',t,a,b} | {type:'rail',t,id} | {type:'pot',t,id,pocket}] */
export function buildShotRecord(events, isBreak = false) {
  const ev = events.slice().sort((p, q) => p.t - q.t);
  let firstContact = null, firstT = Infinity;
  for (const e of ev) {
    if (e.type === 'hit' && (e.a === 0 || e.b === 0)) { firstContact = e.a === 0 ? e.b : e.a; firstT = e.t; break; }
  }
  const pots = [], potPockets = {};
  for (const e of ev) if (e.type === 'pot' && !pots.includes(e.id)) { pots.push(e.id); potPockets[e.id] = e.pocket; }
  let railAfterContact = false;
  const railBalls = new Set();
  for (const e of ev) {
    if (e.type !== 'rail') continue;
    if (e.id !== 0) railBalls.add(e.id);
    if (e.t >= firstT) railAfterContact = true;
  }
  return { isBreak, firstContact, pots, potPockets, railAfterContact, railBalls: [...railBalls], events: ev };
}

const SOLIDS = [1, 2, 3, 4, 5, 6, 7], STRIPES = [9, 10, 11, 12, 13, 14, 15];
/** Words for the commentary: UK balls are reds and yellows (no numbers), a US set is solids and stripes. */
const groupWord = (g) => (BALLSET.name === 'uk' ? (g === 'solids' ? 'reds' : 'yellows') : g);
const ballWord = (id) => (BALLSET.name === 'uk' && id !== 0 && id !== 8 ? (id < 8 ? 'red' : 'yellow') : String(id));
const typeOf = (id) => (id === 8 ? 'eight' : id === 0 ? 'cue' : id < 8 ? 'solids' : 'stripes');

export class Game {
  constructor(names = ['Player 1', 'Player 2']) { this.reset(names); }

  reset(names) {
    if (names) this.names = names;
    this.players = this.names.map((n) => ({ name: n, group: null }));
    this.current = 0;
    this.tableOpen = true;
    this.down = new Set();
    this.over = false; this.winner = null;
    this.ballInHand = false;
    this.breakDone = false;
    this.shots = 0;
  }

  groupIds(g) { return g === 'solids' ? SOLIDS : STRIPES; }
  remaining(g) { return this.groupIds(g).filter((i) => !this.down.has(i)).length; }

  /** Which ball ids may legally be hit first right now. onTable: ids currently on the table. */
  legalTargets(onTable) {
    if (this.over) return [];
    const objs = onTable.filter((i) => i !== 0);
    if (!this.breakDone) return objs;
    const me = this.players[this.current];
    if (this.tableOpen) return objs.filter((i) => i !== 8);
    const own = objs.filter((i) => typeOf(i) === me.group);
    return own.length ? own : objs.filter((i) => i === 8);
  }

  snapshot() {
    return {
      current: this.current, groups: this.players.map((p) => p.group), tableOpen: this.tableOpen,
      down: [...this.down].sort((a, b) => a - b), over: this.over, winner: this.winner, ballInHand: this.ballInHand,
    };
  }

  /** A foul the cameras cannot see as a shot, e.g. a ball moved by accident. Opponent gets ball in hand. */
  manualFoul(reason) {
    const me = this.players[this.current], shooter = this.current;
    this.ballInHand = true; this.current = 1 - this.current;
    return { shooter, foul: true, reasons: [reason], continues: false, ballInHand: true, rerack: false, gameOver: false, winner: null, assigned: false, manual: true, message: `${me.name} fouls: ${reason}`, pots: [], next: this.current };
  }

  evaluate(rec) {
    const me = this.players[this.current], opp = this.players[1 - this.current];
    const shooter = this.current;
    const reasons = [];
    const pots = rec.pots.filter((i) => i !== 0);
    const scratch = rec.pots.includes(0);
    const res = { shooter, foul: false, reasons, continues: false, ballInHand: false, rerack: false, gameOver: false, winner: null, assigned: false, message: '', pots: rec.pots.slice() };
    this.shots++;

    // ---- break shot
    if (!this.breakDone) {
      if (pots.includes(8)) {
        res.rerack = true; res.message = `${me.name}: 8-ball potted on the break, re-rack`;
        this.down.clear(); this.breakDone = false; return res;
      }
      this.breakDone = true;
      if (scratch) reasons.push('Cue ball potted on break');
      if (!pots.length && rec.railBalls.length < 4) reasons.push(`Illegal break (${rec.railBalls.length} balls reached a rail)`);
      pots.forEach((i) => this.down.add(i));
      if (reasons.length) {
        res.foul = true; res.ballInHand = true; this.ballInHand = true; this.current = 1 - this.current;
        res.message = `${me.name} fouls on the break: ${reasons.join('; ')}`;
      } else if (pots.length) {
        res.continues = true; this.ballInHand = false;
        res.message = `${me.name} breaks and pots ${pots.map(ballWord).join(', ')}; table open`;
      } else {
        this.current = 1 - this.current; this.ballInHand = false;
        res.message = `${me.name} breaks, nothing falls`;
      }
      res.next = this.current; return res;
    }

    // ---- ordinary shot
    const remBefore = me.group ? this.remaining(me.group) : 99;
    let allowed;
    if (this.tableOpen) allowed = (i) => i !== 8;
    else if (remBefore > 0) allowed = (i) => typeOf(i) === me.group;
    else allowed = (i) => i === 8;
    if (rec.firstContact == null) reasons.push('No ball contacted');
    else if (!rec.inferredContact && !allowed(rec.firstContact)) reasons.push(`Wrong ball first (${ballWord(rec.firstContact)})`);       // a contact worked out afterwards from a pot or a moved ball is not evidence of which ball was hit first
    if (rec.firstContact != null && !pots.length && !rec.railAfterContact) reasons.push('No rail after contact');
    if (scratch) reasons.push('Cue ball potted');
    const foul = reasons.length > 0;

    if (pots.includes(8)) {
      const legal8 = !this.tableOpen && remBefore === 0;
      pots.forEach((i) => this.down.add(i));
      this.over = true; res.gameOver = true;
      if (legal8 && !foul) { this.winner = shooter; res.message = `${me.name} pots the 8 and wins`; }
      else {
        this.winner = 1 - shooter;
        res.message = `${me.name} loses: ${legal8 ? '8-ball potted on a foul' : '8-ball potted early'}`;
        if (foul) res.reasons = reasons;
      }
      res.winner = this.winner; res.foul = foul; res.next = this.current; return res;
    }

    pots.forEach((i) => this.down.add(i));
    if (foul) {
      res.foul = true; res.ballInHand = true; this.ballInHand = true;
      this.current = 1 - this.current;
      res.message = `${me.name} fouls: ${reasons.join('; ')}`;
    } else {
      this.ballInHand = false;
      if (this.tableOpen && pots.length) {
        const types = new Set(pots.map(typeOf));
        if (types.size === 1) {
          me.group = [...types][0]; opp.group = me.group === 'solids' ? 'stripes' : 'solids';
          this.tableOpen = false; res.assigned = true;
        }
        res.continues = true;
      } else if (!this.tableOpen) {
        res.continues = pots.some((i) => typeOf(i) === me.group);
      }
      if (!res.continues) this.current = 1 - this.current;
      res.message = pots.length
        ? `${me.name} pots ${pots.map(ballWord).join(', ')}${res.assigned ? ` (takes ${groupWord(me.group)})` : ''}${res.continues ? ', continues' : ', turn passes'}`
        : `${me.name} misses, turn passes`;
    }
    res.next = this.current;
    return res;
  }
}
