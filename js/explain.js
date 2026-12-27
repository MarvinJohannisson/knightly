// Plain-language reasons why an engine move is strong, built from simple board
// heuristics (captures, forks, pins, threats, safety, development) plus the engine's main line.
import { Chess } from '../vendor/chess.js';
import { esc, PIECE_VALUE, uciToMove, scoreToCp, fmtScore, winPct, classify, CLASS_LABEL } from './util.js';

const NAMES = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const FILES = 'abcdefgh';
const DIAGONALS = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
const STRAIGHTS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const LINES = { b: DIAGONALS, r: STRAIGHTS, q: [...DIAGONALS, ...STRAIGHTS] };
const CENTER_PUSHES = ['c4', 'd4', 'e4', 'f4', 'c5', 'd5', 'e5', 'f5'];
const val = t => (t === 'k' ? 100 : PIECE_VALUE[t]);
const other = c => (c === 'w' ? 'b' : 'w');
const tryMove = (fen, uci) => { try { return new Chess(fen).move(uciToMove(uci)); } catch { return null; } };
const step = (sq, [df, dr]) => {
  const f = FILES.indexOf(sq[0]) + df, r = +sq[1] + dr;
  return f >= 0 && f < 8 && r >= 1 && r <= 8 ? FILES[f] + r : null;
};

function pieces(chess, color) {
  const out = [];
  for (const row of chess.board()) for (const p of row) if (p && p.color === color) out.push(p);
  return out;
}

/** A piece is in danger if it is attacked and either undefended or attacked by something cheaper. */
function inDanger(chess, sq) {
  const p = chess.get(sq);
  if (!p || p.type === 'k') return false;
  const att = chess.attackers(sq, other(p.color));
  if (!att.length) return false;
  const def = chess.attackers(sq, p.color);
  if (!def.length || att.length > def.length) return true;
  return Math.min(...att.map(s => val(chess.get(s).type))) < val(p.type);
}

/** A checkmate the side NOT to move would have if it could move now (null-move threat). */
function mateThreat(chess) {
  if (chess.inCheck()) return null;
  const f = chess.fen().split(' ');
  f[1] = other(f[1]); f[3] = '-';
  let c;
  try { c = new Chess(f.join(' ')); } catch { return null; }
  for (const m of c.moves({ verbose: true })) {
    c.move(m);
    const mate = c.isCheckmate();
    c.undo();
    if (mate) return m.san;
  }
  return null;
}

/** The first two pieces a bishop, rook or queen on `from` looks at along each of its lines. */
function lineUps(chess, from, type) {
  const out = [];
  for (const d of LINES[type] || []) {
    const seen = [];
    for (let sq = step(from, d); sq && seen.length < 2; sq = step(sq, d)) {
      const p = chess.get(sq);
      if (p) seen.push({ type: p.type, color: p.color, square: sq });
    }
    if (seen.length === 2) out.push({ front: seen[0], back: seen[1] });
  }
  return out;
}

/** Own bishops and queens whose diagonal was blocked by the piece on `m.from` and opens up once it leaves. */
function unblocked(before, m, me) {
  const out = [];
  for (const p of pieces(before, me)) {
    if (!'bq'.includes(p.type) || p.square === m.from || out.includes(p.type)) continue;
    for (const d of DIAGONALS) {
      let sq = step(p.square, d);
      while (sq && !before.get(sq)) sq = step(sq, d);
      if (sq !== m.from) continue;
      let gained = 1;
      for (sq = step(sq, d); sq && sq !== m.to && !before.get(sq); sq = step(sq, d)) gained++;
      if (gained >= 3) { out.push(p.type); break; }
    }
  }
  // A queen's diagonal alone is rarely the point of a move, so it is only named next to a bishop.
  return out.includes('b') ? out.sort() : [];
}

/** How many squares the piece on `sq` attacks or defends. */
function reach(chess, sq, color) {
  let n = 0;
  for (const f of FILES) for (let r = 1; r <= 8; r++) {
    const t = f + r;
    if (t !== sq && chess.attackers(t, color).includes(sq)) n++;
  }
  return n;
}

/** A square in the opponent's half that one of `me`'s pawns guards and no enemy pawn can ever attack. */
function isOutpost(chess, sq, me) {
  const r = +sq[1], f = FILES.indexOf(sq[0]), dir = me === 'w' ? 1 : -1;
  if (me === 'w' ? r < 4 || r > 6 : r > 5 || r < 3) return false;
  const guarded = chess.attackers(sq, me).some(s => chess.get(s).type === 'p');
  const chasers = pieces(chess, other(me)).some(p => p.type === 'p'
    && Math.abs(FILES.indexOf(p.square[0]) - f) === 1 && (+p.square[1] - r) * dir > 0);
  return guarded && !chasers;
}

/**
 * A list of UCI moves as plain words (HTML): "you play Rb1, they reply Kg8, then you play dxc6".
 * `me` is the side called "you"; it defaults to the side to move.
 */
export function movesInWords(fen, pv, max = 4, me = null) {
  const c = new Chess(fen);
  const you = me || c.turn();
  const out = [];
  for (const uci of pv.slice(0, max)) {
    const who = c.turn() === you ? 'you' : 'they';
    let m;
    try { m = c.move(uciToMove(uci)); } catch { break; }
    const i = out.length;
    out.push(`${i === 2 ? 'then ' : ''}${who} ${i % 2 ? 'reply' : 'play'} <b>${esc(m.san)}</b>`);
  }
  return out.join(', ');
}

// ---------- material ----------
function census(chess) {
  const n = { w: { p: 0, n: 0, b: 0, r: 0, q: 0 }, b: { p: 0, n: 0, b: 0, r: 0, q: 0 } };
  for (const row of chess.board()) for (const p of row) if (p && p.type !== 'k') n[p.color][p.type]++;
  return n;
}
const points = side => Object.entries(side).reduce((s, [t, k]) => s + k * PIECE_VALUE[t], 0);
const balance = (n, color) => points(n[color]) - points(n[other(color)]);

const COUNT = ['', 'a', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'];
function listPieces(types) {
  const out = [];
  for (const t of ['q', 'r', 'b', 'n', 'p']) {
    const k = types.filter(x => x === t).length;
    if (k) out.push(`${COUNT[k]} ${NAMES[t]}${k > 1 ? 's' : ''}`);
  }
  return out.length > 1 ? `${out.slice(0, -1).join(', ')} and ${out.at(-1)}` : out[0] || '';
}

/** What `color` came out ahead by between two piece counts: "a knight", "a rook for a bishop". */
function swapText(a, b, color) {
  const made = ['q', 'r', 'b', 'n'].find(t => b[color][t] > a[color][t]);
  if (made) return `a new ${NAMES[made]}`;
  const lost = side => ['q', 'r', 'b', 'n', 'p'].flatMap(t => Array(Math.max(0, a[side][t] - b[side][t])).fill(t));
  const won = lost(other(color)), paid = lost(color);
  // Like-for-like trades cancel out, and a bishop for a knight counts as even.
  const cancel = (x, y) => {
    const i = won.indexOf(x), j = paid.indexOf(y);
    if (i < 0 || j < 0) return false;
    won.splice(i, 1); paid.splice(j, 1);
    return true;
  };
  for (const t of ['q', 'r', 'b', 'n', 'p']) while (cancel(t, t));
  while (cancel('b', 'n') || cancel('n', 'b'));
  if (!won.length) return 'material';
  if (!paid.length) return listPieces(won);
  if (won.join() === 'r' && paid.length === 1 && 'bn'.includes(paid[0])) return `the exchange (a rook for a ${NAMES[paid[0]]})`;
  return `${listPieces(won)} for ${listPieces(paid)}`;
}

/**
 * Material `color` comes out ahead by along a line of UCI moves. It is counted only once the
 * other side has had its reply, so a capture that gets taken back is not a gain.
 * -> { gain (points), plies (the shortest part of the line that shows it), text }
 */
export function lineGain(fen, pv, color, max = 6) {
  const c = new Chess(fen);
  const start = census(c);
  const res = { gain: 0, plies: 0, text: '' };
  const measure = n => {
    const now = census(c);
    const g = balance(now, color) - balance(start, color);
    if (g !== res.gain) { res.gain = g; res.plies = n; res.text = g > 0 ? swapText(start, now, color) : ''; }
  };
  let last = null, n = 0;
  for (const uci of (pv || []).slice(0, max)) {
    try { last = c.move(uciToMove(uci)); } catch { break; }
    n++;
    if (c.turn() === color) measure(n);
  }
  // A line that ends on a capture nobody can take back still counts.
  if (last && last.color === color && last.captured && !c.moves({ verbose: true }).some(m => m.to === last.to)) measure(n);
  return res;
}

const joinList = a => (a.length > 1 ? `${a.slice(0, -1).join(', ')} and ${a.at(-1)}` : a[0] || '');

const CENTER = ['d4', 'e4', 'd5', 'e5'];
const fromCenter = sq => Math.max(Math.abs(FILES.indexOf(sq[0]) - 3.5), Math.abs(+sq[1] - 4.5));
const sqDist = (a, b) => Math.max(Math.abs(FILES.indexOf(a[0]) - FILES.indexOf(b[0])), Math.abs(+a[1] - +b[1]));

function doubledFiles(ch, color) {
  const n = {};
  for (const p of pieces(ch, color)) if (p.type === 'p') n[p.square[0]] = (n[p.square[0]] || 0) + 1;
  return Object.keys(n).filter(f => n[f] > 1);
}

function developedCount(ch, color) {
  const home = color === 'w' ? '1' : '8';
  return pieces(ch, color).filter(p => (p.type === 'n' || p.type === 'b') && p.square[1] !== home).length;
}

function isPassedPawn(ch, sq, color) {
  const f = sq.charCodeAt(0), r = +sq[1], dir = color === 'w' ? 1 : -1;
  return !pieces(ch, other(color)).some(p => p.type === 'p' && Math.abs(p.square.charCodeAt(0) - f) <= 1 && (+p.square[1] - r) * dir > 0);
}

function isEndgame(ch) {
  const big = [...pieces(ch, 'w'), ...pieces(ch, 'b')].filter(p => 'qrbn'.includes(p.type));
  return big.length <= 4 && !big.some(p => p.type === 'q');
}

function hasCastling(fen, color) {
  const rights = fen.split(' ')[2] || '';
  return color === 'w' ? /[KQ]/.test(rights) : /[kq]/.test(rights);
}

function isCastled(ch, fen, color) {
  if (hasCastling(fen, color)) return false;
  const k = pieces(ch, color).find(p => p.type === 'k');
  const home = color === 'w' ? '1' : '8';
  return !!k && k.square[1] === home && 'bcgh'.includes(k.square[0]);
}

function centerHit(ch, sq, color) {
  return CENTER.filter(t => ch.attackers(t, color).includes(sq));
}

function pawnFiles(ch, color) {
  const s = new Set();
  for (const p of pieces(ch, color)) if (p.type === 'p') s.add(p.square[0]);
  return s;
}

/**
 * What a sacrifice buys, as far as the board shows it. `before` is the position before the
 * sacrifice, `after` the one once `reply` has taken; `their`/`your`/`you`/`they` keep perspective.
 * -> phrases such as "their pawns are doubled on the e-file"
 */
function compensation(before, after, reply, me, their, { m = null, pv = [], your = 'your', you = 'you', they = 'they' } = {}) {
  const opp = other(me);
  const out = [];
  const fresh = doubledFiles(after, opp).filter(f => !doubledFiles(before, opp).includes(f));
  if (fresh.length) out.push(`${their} pawns are doubled on the ${fresh[0]}-file (stacked pawns block each other and are harder to defend)`);

  const king = pieces(after, opp).find(p => p.type === 'k');
  const near = (a, b2) => Math.abs(FILES.indexOf(a[0]) - FILES.indexOf(b2[0])) <= 1 && Math.abs(a[1] - b2[1]) <= 1;
  if (reply.piece === 'k') out.push(`${their} king is drawn out into the open`);
  else if (reply.piece === 'p' && king && near(reply.from, king.square)) out.push(`${their} king has lost part of its pawn cover`);

  // A pawn that took toward the centre can leave the pawn behind it stuck, and a bishop behind that.
  if (reply.piece === 'p') {
    const home = opp === 'w' ? -1 : 1;
    const behind = step(reply.to, [0, home]);
    const stuck = behind && after.get(behind);
    if (stuck && stuck.type === 'p' && stuck.color === opp) {
      const bishop = [[1, home], [-1, home]].map(d => step(behind, d))
        .find(sq => sq && after.get(sq)?.type === 'b' && after.get(sq).color === opp);
      out.push(bishop ? `${their} pawn on ${behind} is stuck, which blocks ${their} bishop on ${bishop}` : `${their} pawn on ${behind} is stuck`);
    }
  }

  // Opening/middlegame initiative: active pieces vs back-rank pieces, uncastled king, open lines, or chasing the taker.
  const fullmove = +before.fen().split(' ')[5] || 1;
  const follow = pv[2] ? tryMove(after.fen(), pv[2]) : null;
  const chasesTaker = follow && reply.piece !== 'p' && new Chess(follow.after).attackers(reply.to, me).includes(follow.to) && val(follow.piece) < val(reply.piece);
  if (!out.length && fullmove <= 16) {
    const myDev = developedCount(after, me), oppDev = developedCount(after, opp);
    const oppHome = opp === 'w' ? '1' : '8';
    const oppKingCenter = king && king.square === 'e' + oppHome;
    if (oppKingCenter && (myDev >= oppDev || (m && 'nb'.includes(m.piece)))) {
      out.push(`${your} pieces get into the attack faster with open lines while ${their} king is still uncastled in the center`);
    } else if (myDev > oppDev) {
      out.push(chasesTaker
        ? `${you} have more active pieces in play while ${they} still have pieces stuck on the back rank`
        : `${you} have more active pieces in play while ${they} still have pieces stuck on the back rank, letting ${you} attack before ${they} can defend`);
    }
  }
  if (!out.length) {
    const f = reply.to[0];
    const myBefore = pawnFiles(before, me), myAfter = pawnFiles(after, me);
    if (myBefore.has(f) && !myAfter.has(f)) out.push(`it opens the ${f}-file for ${your} rooks and pieces to attack`);
  }
  if (chasesTaker) {
    out.push(`<b>${esc(follow.san)}</b> immediately chases ${their} ${NAMES[reply.piece]} away so ${you} keep attacking`);
  } else if (!out.length && follow?.captured && PIECE_VALUE[follow.captured] >= 3) {
    out.push(`${you} hit back right away with <b>${esc(follow.san)}</b>`);
  }
  return out;
}

// ---------- evaluation in words ----------
const BANDS = [
  [700, 'winning', 'a winning position'], [350, 'clearly better', 'a clearly better position'],
  [150, 'better', 'a better position'], [60, 'slightly better', 'a slightly better position'],
  [-60, 'about equal', 'an equal position'], [-150, 'slightly worse', 'a slightly worse position'],
  [-350, 'worse', 'a worse position'], [-700, 'clearly worse', 'a clearly worse position'],
  [-Infinity, 'losing', 'a losing position'],
];
const band = cp => BANDS.findIndex(b => cp > b[0]);
/** A position in two or three words for the side `cp` belongs to: "slightly better", "losing". */
export const bandWord = cp => BANDS[band(cp)][1];

/** How the position stands for `me`, in words. `score` is from White's point of view. */
export function evalWords(score, me) {
  if (!score) return '';
  const sign = me === 'w' ? 1 : -1;
  if (score.mate != null) return Math.sign(score.mate) === sign ? `you mate in ${Math.abs(score.mate)}` : `they mate in ${Math.abs(score.mate)}`;
  const cp = sign * scoreToCp(score);
  const word = BANDS[band(cp)][1];
  return `${word === 'about equal' ? word : `you're ${word}`} (${fmtScore({ cp })})`;
}

/** What a move cost when no single tactic explains it. Both scores are from the mover's side. */
export function shiftWords(cpBefore, cpAfter) {
  const a = band(cpBefore), b = band(cpAfter);
  return b > a ? `It takes you from ${BANDS[a][2]} to ${BANDS[b][2]}.` : '';
}

/**
 * General chess-principle flaw in a weaker move when there is no concrete tactical loss.
 * Checks early king/queen moves, doubled pawns, weakened king shelter, knight on the rim,
 * slow opening moves, locked-in bishops, and passive retreats.
 */
export function positionalFlaw(fen, uci, { bestUci, pvAfter = [], player = null, now = false } = {}) {
  const before = new Chess(fen);
  const m = tryMove(fen, uci);
  if (!m) return '';
  const after = new Chess(m.after);
  const me = m.color, opp = other(me);
  const mine = !player || player === me;
  const your = mine ? 'your' : 'their', their = mine ? 'their' : 'your';
  const you = mine ? 'you' : 'they', they = mine ? 'they' : 'you';
  const backRank = me === 'w' ? '1' : '8';
  const fullmove = +fen.split(' ')[5] || 1;
  const wasCheck = before.inCheck();
  const best = bestUci && bestUci !== uci ? tryMove(fen, bestUci) : null;

  // 1. Moving the king early and losing castling rights.
  if (m.piece === 'k' && !m.flags.includes('k') && !m.flags.includes('q') && !wasCheck && hasCastling(fen, me)) {
    return `It moves ${your} king before castling, giving up the right to castle and leaving it less safe in the center.`;
  }

  // 2. Bringing the queen out too early in the opening.
  if (m.piece === 'q' && !m.captured && !wasCheck && fullmove <= 8 && !inDanger(before, m.from)) {
    const rank = me === 'w' ? +m.to[1] : 9 - +m.to[1];
    if (rank >= 3) {
      return `It brings ${your} queen out too early — ${they} can chase her around while developing ${their} own pieces.`;
    }
  }

  // 3. Creating doubled pawns directly, or allowing an immediate capture that doubles them.
  const directDoubled = doubledFiles(after, me).filter(f => !doubledFiles(before, me).includes(f));
  if (directDoubled.length) {
    return `It doubles ${your} pawns on the ${directDoubled[0]}-file — two pawns stacked on the same file block each other and are harder to defend.`;
  }
  if (pvAfter.length >= 2) {
    const t = new Chess(m.after);
    let r1 = null, r2 = null;
    try { r1 = t.move(uciToMove(pvAfter[0])); r2 = t.move(uciToMove(pvAfter[1])); } catch { }
    if (r1?.captured && r2?.piece === 'p' && r2.captured && r2.to === r1.to) {
      const forcedDoubled = doubledFiles(t, me).filter(f => !doubledFiles(after, me).includes(f));
      if (forcedDoubled.length) {
        return `After <b>${esc(r1.san)}</b>, ${your} pawns get doubled on the ${forcedDoubled[0]}-file (stacked pawns are harder to defend and advance).`;
      }
    }
  }

  // 4. Weakening the pawns in front of the king.
  if (m.piece === 'p' && !m.captured && !wasCheck) {
    const k = pieces(before, me).find(p => p.type === 'k');
    if (m.from[0] === 'f' && fullmove <= 10 && k && k.square === 'e' + backRank) {
      return `Pushing the f-pawn early weakens the diagonal to ${your} king — keep those pawns in place until ${you}'ve castled.`;
    }
    if (isCastled(before, fen, me) && k && Math.abs(FILES.indexOf(m.from[0]) - FILES.indexOf(k.square[0])) <= 1
      && m.from[1] === (me === 'w' ? '2' : '7') && ('fg'.includes(m.from[0]) || Math.abs(+m.to[1] - +m.from[1]) === 2)) {
      return `Pushing a pawn in front of ${your} castled king weakens its pawn shield and opens lines toward it.`;
    }
  }

  // 5. Putting a knight on the rim.
  if (m.piece === 'n' && !m.captured && 'ah'.includes(m.to[0]) && !'ah'.includes(m.from[0]) && !inDanger(before, m.from)) {
    return `It puts ${your} knight on the edge of the board — a knight on the rim controls far fewer squares than one in the center.`;
  }

  // 6. Slow opening moves while pieces still wait on the back rank.
  const undeveloped = pieces(before, me).filter(p => (p.type === 'n' || p.type === 'b') && p.square[1] === backRank).length;
  if (fullmove <= 10 && !m.captured && !wasCheck && !inDanger(before, m.from) && undeveloped >= 2) {
    if (m.piece === 'p' && 'ah'.includes(m.from[0])) {
      return `A wing pawn move in the opening is slow — focus on developing ${your} pieces and controlling the center first.`;
    }
    if ((m.piece === 'n' || m.piece === 'b') && m.from[1] !== backRank) {
      return `It moves the same ${NAMES[m.piece]} again in the opening while other pieces are still waiting on the back rank.`;
    }
    if (m.piece === 'r' && !m.flags.includes('k') && !m.flags.includes('q')) {
      return `It's early to move a rook — develop ${your} knights and bishops and castle first.`;
    }
  }

  // 7. Locking in your own bishop behind pawns in the opening.
  if (m.piece === 'p' && !m.captured && fullmove <= 14) {
    const traps = me === 'w' ? { d3: 'f1', e3: 'c1' } : { d6: 'f8', e6: 'c8' };
    const bSq = traps[m.to];
    if (bSq && after.get(bSq)?.type === 'b' && after.get(bSq).color === me) {
      const beforeMoves = before.moves({ square: bSq }).length;
      const afterMoves = after.moves({ square: bSq }).length;
      if (beforeMoves >= 2 && afterMoves <= 1) {
        return `It hems in ${your} bishop on ${bSq} behind ${your} own pawns — try to get it out first.`;
      }
    }
  }

  // 8. Passing up castling when the king is still in the center.
  if (best && (best.flags.includes('k') || best.flags.includes('q')) && !wasCheck && fullmove >= 5) {
    return `It leaves ${your} king in the center a move longer — getting it safe with <b>${esc(best.san)}</b> is higher priority.`;
  }

  // 9. Pulling an active piece back to a passive square.
  if ('nbrq'.includes(m.piece) && !m.captured && !wasCheck && !inDanger(before, m.from)) {
    const was = reach(before, m.from, me), nowReach = reach(after, m.to, me);
    if (was - nowReach >= 3) {
      return `It pulls ${your} ${NAMES[m.piece]} to a more passive square where it controls fewer squares (${nowReach} instead of ${was}).`;
    }
  }

  return '';
}

/**
 * Why a played move went wrong: one plain sentence (HTML), or '' when no simple reason shows.
 * `replyUci` is the opponent's best answer; `mateAgainst` and `hadMate` come from the engine scores.
 * `pvBest` (the engine line starting with the best move) and `pvAfter` (its line after the played
 * move) let it follow a tactic for a few moves. `now` words it for a move not played yet, and
 * `player` is the side called "you" (the mover unless given).
 */
export function mistakeReason(fen, uci, { bestUci, replyUci, mateAgainst, hadMate, pvBest, pvAfter, now = false, player = null } = {}) {
  const played = tryMove(fen, uci);
  if (!played) return '';
  const me = played.color, opp = other(me);
  const you = player || me;
  const your = you === me ? 'your' : 'their';
  const best = bestUci ? tryMove(fen, bestUci) : null;
  const reply = tryMove(played.after, replyUci ?? pvAfter?.[0]);
  if (mateAgainst) return `It allows a forced checkmate${reply ? `, starting with <b>${esc(reply.san)}</b>` : ''}.`;
  if (hadMate && best) {
    return now ? `It misses the forced checkmate that starts with <b>${esc(best.san)}</b>.`
      : `You had a forced checkmate starting with <b>${esc(best.san)}</b>!`;
  }

  // A piece that can simply be taken. Retaking something at least as valuable makes it a trade, not a loss.
  if (reply && reply.captured && PIECE_VALUE[reply.captured] >= 3) {
    const canRetake = new Chess(reply.after).moves({ verbose: true }).some(m => m.to === reply.to);
    const trade = canRetake && val(reply.piece) >= PIECE_VALUE[reply.captured];
    if (!trade) {
      const piece = `${your} ${NAMES[reply.captured]}`, take = `<b>${esc(reply.san)}</b>`;
      if (reply.to === played.to) return `It puts ${piece} on ${reply.to} where it can be taken with ${take}.`;
      if (inDanger(new Chess(fen), reply.to)) return `It leaves ${piece} on ${reply.to} hanging: it was already under attack, and ${take} takes it.`;
      return `It leaves ${piece} on ${reply.to} unprotected, so ${take} wins it.`;
    }
  }

  // Follow both engine lines for two moves each: what the played move loses, and what the best
  // move wins. Further out the engine's line is too unsure to build a claim on.
  const theirs = pvAfter?.length ? lineGain(fen, [uci, ...pvAfter], opp, 5) : null;
  const mine = pvBest?.length ? lineGain(fen, pvBest, me, 4) : null;
  const lose = theirs ? theirs.gain : 0, win = mine ? mine.gain : 0;
  if (win + lose >= 1) {
    if (lose >= 1 && lose >= win) {
      return `It loses ${theirs.text}: ${movesInWords(played.after, pvAfter, theirs.plies - 1, you)}.`;
    }
    if (win >= 1) {
      if (now) return `It misses the chance to win ${mine.text}.`;
      const first = tryMove(fen, pvBest[0]);
      const how = mine.plies <= 2 && first ? ` with <b>${esc(first.san)}</b>` : ''; // a longer line is told with the better move
      return `You could have won ${lose < 0 ? 'even more, ' : ''}${mine.text}${how}.`;
    }
  }

  // Without engine lines, at least point out a capture that was there.
  if (!pvBest && best && best.captured && PIECE_VALUE[best.captured] >= 3 && played.to !== best.to) {
    return now ? `It passes up the ${NAMES[best.captured]} on ${best.to}.` : `You could have captured the ${NAMES[best.captured]} on ${best.to}.`;
  }
  if (reply && reply.san.includes('+')) return `It allows <b>${esc(reply.san)}</b> with a strong check.`;
  return '';
}

/**
 * explainMove(fen, uci, analysis) -> { san, reasons: string[] (HTML), line, eval, tags, tactical }
 * `analysis` is the engine result for `fen` ({ score, lines: [{ pv }] }); scores are White's POV.
 * `prev` is the verbose move that led to `fen`, used to spot recaptures. `player` is the side
 * called "you"; it defaults to the side that moves.
 */
export function explainMove(fen, uci, analysis = {}, prev = null, player = null, _depth = 0) {
  const b = new Chess(fen); // the position before the move
  const c = new Chess(fen); // and after it
  const me = c.turn(), opp = other(me);
  const mine = !player || player === me;
  const your = mine ? 'your' : 'their', their = mine ? 'their' : 'your';
  const you = mine ? 'you' : 'they', they = mine ? 'they' : 'you';
  const sign = me === 'w' ? 1 : -1;
  const fullmove = +fen.split(' ')[5] || 1;
  const wasCheck = c.inCheck();

  const dangerBefore = pieces(c, me).map(p => p.square).filter(sq => inDanger(c, sq));
  const threatBefore = mateThreat(c);
  const pv = analysis.lines?.[0]?.pv?.[0] === uci ? analysis.lines[0].pv : [uci];
  const score = analysis.score;
  const m = c.move(uciToMove(uci));
  const moved = m.promotion || m.piece;
  const reasons = [], tags = new Set();
  const add = (r, tag) => { if (r && !reasons.includes(r)) { reasons.push(r); if (tag) tags.add(tag); } };
  const done = extra => ({ san: m.san, reasons: reasons.slice(0, 3), line: '', eval: '', tags: [...tags], tactical: true, ...extra });

  // --- Decisive stuff first ---
  if (c.isCheckmate()) { add('It\'s <b>checkmate</b>, the game is over!', 'checkmate'); return done(); }
  let mateIn = 0;
  if (score?.mate != null && Math.sign(score.mate) === sign) {
    mateIn = Math.abs(score.mate);
    add(`It starts a <b>forced checkmate</b> in ${mateIn} move${mateIn > 1 ? 's' : ''}, whatever ${they} reply.`, 'mate');
  }
  if (m.promotion) add(`It <b>promotes</b> ${your} pawn to a ${NAMES[m.promotion]}.`, 'promo');

  // --- Captures ---
  let explainedGain = 0;
  if (m.captured) {
    const cv = PIECE_VALUE[m.captured], mv = PIECE_VALUE[m.piece];
    const canRetake = c.moves({ verbose: true }).some(x => x.to === m.to);
    const sq = m.flags.includes('e') ? m.to[0] + m.from[1] : m.to; // en passant takes the pawn beside the mover
    explainedGain = canRetake ? Math.max(0, cv - mv) : cv;
    if (prev?.captured && prev.to === m.to) {
      const gave = PIECE_VALUE[prev.captured];
      if (cv > gave) add(`It <b>takes back</b> on ${m.to} and comes out ahead: ${you} get a ${NAMES[m.captured]} for a ${NAMES[prev.captured]}.`, 'wins');
      else if (cv === gave) add(`It <b>takes back</b> on ${m.to}, so the trade is even.`, 'recapture');
      else add(`It <b>takes back</b> on ${m.to}, so ${you} at least get a ${NAMES[m.captured]} for ${your} ${NAMES[prev.captured]}.`, 'recapture');
    } else if (!canRetake) add(`It wins the ${NAMES[m.captured]} on ${sq} <b>for free</b>: nothing can take back.`, 'free');
    else if (cv > mv) add(`It wins material: ${your} ${NAMES[m.piece]} takes a more valuable ${NAMES[m.captured]}.`, 'wins');
    else if (m.captured === m.piece) add(`It trades ${NAMES[m.piece]}s on ${sq}.`, 'trade');
    else if (cv === mv) add(`It trades ${your} ${NAMES[m.piece]} for the ${NAMES[m.captured]} on ${sq}.`, 'trade');
  }

  // --- Escaping check ---
  if (wasCheck) {
    tags.add('check');
    if (m.piece === 'k') add(`It moves ${your} king out of check.`);
    else if (m.captured) add('It deals with the check by capturing the attacker.');
    else add('It blocks the check.');
  }

  // --- Forks and threats made by the moved piece (only what it did not already attack) ---
  const safeHere = !inDanger(c, m.to) || m.piece === 'k';
  const targets = pieces(c, opp).filter(p => {
    if (!c.attackers(p.square, me).includes(m.to)) return false;
    if (p.type === 'k') return true;
    const undefended = !c.attackers(p.square, opp).length;
    return p.type !== 'p' && (undefended || val(p.type) > val(moved));
  });
  const fresh = targets.filter(p => m.promotion || !b.attackers(p.square, me).includes(m.from));
  if (targets.length >= 2 && fresh.length && safeHere) {
    const list = targets.map(p => (p.type === 'k' ? 'the king' : `the ${NAMES[p.type]} on ${p.square}`));
    add(`It's a <b>fork</b>: ${your} ${NAMES[moved]} attacks ${list.slice(0, -1).join(', ')} and ${list.at(-1)} at once.`, 'fork');
  } else if (targets.length === 1 && fresh.length && targets[0].type !== 'k' && safeHere) {
    const t = targets[0], what = `${their} ${NAMES[t.type]} on ${t.square}`;
    if (c.attackers(t.square, opp).length) add(`It <b>attacks</b> ${what} with a cheaper piece, so it has to move.`, 'attack');
    else add(`It <b>attacks</b> ${what}, which is undefended.`, 'attack');
  }

  // --- Pins and skewers along the moved piece's lines ---
  if (LINES[moved] && safeHere) {
    const had = new Set(m.promotion ? [] : lineUps(b, m.from, m.piece).map(l => l.front.square + l.back.square));
    for (const { front, back } of lineUps(c, m.to, moved)) {
      if (front.color !== opp || back.color !== opp || had.has(front.square + back.square)) continue;
      // A front piece that can take the newcomer at no loss is a trade offer, not a pin.
      const hitsBack = c.attackers(m.to, opp).includes(front.square) && val(front.type) <= val(moved);
      const backLoose = back.type !== 'p' && (!c.attackers(back.square, opp).length || val(back.type) > val(moved));
      const fn = NAMES[front.type], bn = `the ${NAMES[back.type]} on ${back.square}`;
      if (front.type === 'k') {
        if (backLoose) add(`It's a <b>skewer</b>: the king has to step out of check, and ${you} take ${bn} behind it.`, 'skewer');
      } else if (back.type === 'k') {
        if (front.type !== 'p' && !hitsBack) add(`It <b>pins</b> ${their} ${fn} on ${front.square} to the king, so it cannot move away.`, 'pin');
      } else if (val(front.type) > val(back.type)) {
        if (val(front.type) > val(moved) && backLoose) add(`It's a <b>skewer</b>: when ${their} ${fn} on ${front.square} moves, ${you} take ${bn} behind it.`, 'skewer');
      } else if (val(back.type) > val(front.type)) {
        if (front.type !== 'p' && val(back.type) > val(moved) && !hitsBack) add(`It <b>pins</b> ${their} ${fn} on ${front.square}: if it moves, ${you} take ${bn}.`, 'pin');
      }
    }
  }

  // --- Attacks uncovered by moving out of the way ---
  if (!m.flags.includes('k') && !m.flags.includes('q')) {
    for (const p of pieces(c, opp).sort((x, y) => val(y.type) - val(x.type))) {
      const from = c.attackers(p.square, me).find(s => s !== m.to && !b.attackers(p.square, me).includes(s));
      if (!from) continue;
      const a = c.get(from);
      if (p.type === 'k') add(`It uncovers a <b>discovered check</b> from ${your} ${NAMES[a.type]} on ${from}.`, 'discovered');
      else if (p.type !== 'p' && (!c.attackers(p.square, opp).length || val(p.type) > val(a.type))) {
        add(`It uncovers an attack on ${their} ${NAMES[p.type]} on ${p.square} from ${your} ${NAMES[a.type]}.`, 'discovered');
      } else continue;
      break;
    }
  }
  if (m.san.includes('+') && !['fork', 'skewer', 'discovered'].some(t => tags.has(t))) add(`It gives <b>check</b>, so ${they} have to deal with that first.`);

  // --- Stopping their threats ---
  if (threatBefore && !c.isCheck()) {
    const c2 = new Chess(c.fen());
    let still = false;
    try { c2.move(threatBefore); still = c2.isCheckmate(); } catch { }
    if (!still) add(`It <b>stops the threat</b> of ${esc(threatBefore)}, which would be checkmate.`, 'threat');
  }

  // --- Safety of your own pieces ---
  let danger = null;
  if (dangerBefore.includes(m.from) && !inDanger(c, m.to)) {
    danger = { type: m.piece, square: m.from };
    add(`It moves ${your} ${NAMES[m.piece]} <b>out of danger</b>.`, 'danger');
  }
  const saved = dangerBefore.filter(sq => sq !== m.from && c.get(sq)?.color === me && !inDanger(c, sq));
  if (saved.length) {
    danger = danger || { type: c.get(saved[0]).type, square: saved[0] };
    add(`It protects ${your} ${NAMES[c.get(saved[0]).type]} on ${saved[0]}, which was under attack.`, 'danger');
  }

  // --- Follow-up in the engine line ---
  const who = mine ? me : opp;
  const { gain, plies, text } = lineGain(fen, pv, me, 4);
  const showsLine = !mateIn && gain > explainedGain && gain >= 1 && plies >= 2;
  let toldLine = showsLine;
  if (showsLine) {
    add(`${m.captured ? 'It wins material' : 'It sets up a tactic'}: ${movesInWords(fen, pv, plies, who)}, and ${you}'ve won ${text}.`, 'tactic');
  }

  // --- Material given up on purpose ---
  // The engine expects the reply to take something. Without a word about it, a sacrifice or a
  // gambit looks like a blunder, so say that it is meant and what it buys.
  let reply = null;
  const afterReply = new Chess(c.fen());
  try { if (pv[1]) reply = afterReply.move(uciToMove(pv[1])); } catch { }
  const down = reply?.captured ? balance(census(b), me) - balance(census(afterReply), me) : 0;
  if (down >= 1 && !mateIn && !showsLine) {
    const what = swapText(census(b), census(afterReply), opp);
    const take = `<b>${esc(reply.san)}</b>`;
    if (gain >= 0 && pv.length >= 4) {
      // Taken and taken back at once is a trade, not a sacrifice. Only worth a word when the
      // moved piece itself is what gets traded; otherwise the usual line shows it.
      if (reply.to === m.to) { add(`It offers a trade: ${movesInWords(fen, pv, 3, who)}.`); toldLine = true; }
    } else if (sign * scoreToCp(score) >= -60) {
      const got = compensation(b, afterReply, reply, me, their, { m, pv, your, you, they });
      // Further out the engine's line is less sure, so a later recovery is only mentioned.
      const getsBack = lineGain(fen, pv, me, 6).gain >= 0;
      const back = getsBack ? ` ${you === 'you' ? 'You' : 'They'} can expect to win the material back within a few moves.` : '';
      const fallback = getsBack
        ? `It <b>gives up ${what}</b> for now: after ${take}, ${you} get active play and can win the material back within a few moves.`
        : fullmove <= 15
          ? `It <b>gives up ${what}</b> as a gambit: after ${take}, ${you} trade material to get ${your} pieces out faster and open lines for an attack.`
          : `It <b>gives up ${what}</b> on purpose: after ${take}, ${your} pieces get open lines and active squares to attack, which is worth more than the ${what}.`;
      add(got.length ? `It <b>gives up ${what}</b> on purpose. After ${take}, ${joinList(got)}.${back}` : fallback, 'sacrifice');
    } else add(`It lets ${what} go after ${take}, but holding on to it would cost more.`);
  }

  // --- Positional ideas ---
  const backRank = me === 'w' ? '1' : '8';
  if (m.flags.includes('k') || m.flags.includes('q')) add(`<b>Castling</b> tucks ${your} king into safety behind pawns and brings a rook toward the center.`, 'castle');
  if ((m.piece === 'n' || m.piece === 'b') && m.from[1] === backRank && fullmove <= 15) {
    // Does it clear the last piece standing between king and rook?
    const rights = fen.split(' ')[2];
    const between = [[me === 'w' ? 'K' : 'k', ['f', 'g']], [me === 'w' ? 'Q' : 'q', ['b', 'c', 'd']]]
      .filter(([flag]) => rights.includes(flag)).map(([, files]) => files.map(f => f + backRank));
    const clears = between.some(sqs => sqs.includes(m.from) && sqs.every(sq => !c.get(sq)));
    const ctrl = centerHit(c, m.to, me);
    const tail = clears ? ' and clears the way to castle'
      : ctrl.length ? ` toward the <b>center</b> (controlling ${joinList(ctrl)})`
        : ', bringing another piece into the game';
    add(`It <b>develops</b> ${your} ${NAMES[m.piece]}${tail}.`, 'develop');
  }
  if (m.piece === 'p' && !m.captured && CENTER.includes(m.to) && fullmove <= 15) {
    add(`It grabs space in the <b>center</b>, giving ${your} pieces more room to move.`, 'center');
    tags.add('develop');
  }
  if (m.piece === 'p' && !m.captured && !CENTER.includes(m.to) && fullmove <= 15) {
    const oppCenter = CENTER.find(sq => c.attackers(sq, me).includes(m.to) && c.get(sq)?.type === 'p' && c.get(sq).color === opp);
    const ownCenter = CENTER.find(sq => c.attackers(sq, me).includes(m.to) && c.get(sq)?.type === 'p' && c.get(sq).color === me);
    if (oppCenter) add(`It challenges ${their} <b>center</b> pawn on ${oppCenter} from the side.`, 'center');
    else if (ownCenter && !reasons.length) add(`It strengthens ${your} <b>center</b> by backing up the pawn on ${ownCenter}.`, 'center');
  }
  if (fullmove <= 15) {
    const opened = unblocked(b, m, me).map(t => NAMES[t]);
    if (opened.length) add(`It opens a line for ${your} ${opened.join(' and ')}.`, 'develop');
  }
  // Connecting the rooks by moving the queen off the back rank once the way between them is clear.
  if (m.piece === 'q' && m.from[1] === backRank && m.to[1] !== backRank && fullmove <= 20) {
    const rooks = pieces(c, me).filter(p => p.type === 'r' && p.square[1] === backRank).sort((x, y) => FILES.indexOf(x.square[0]) - FILES.indexOf(y.square[0]));
    if (rooks.length === 2) {
      const f1 = FILES.indexOf(rooks[0].square[0]), f2 = FILES.indexOf(rooks[1].square[0]), qf = FILES.indexOf(m.from[0]);
      if (qf > f1 && qf < f2) {
        let clear = true;
        for (let fi = f1 + 1; fi < f2; fi++) if (c.get(FILES[fi] + backRank)) { clear = false; break; }
        if (clear) add(`It <b>connects ${your} rooks</b> on the back rank so they protect each other and can share open files.`, 'connectRooks');
      }
    }
  }
  // A quiet move that backs up the pawn push the engine wants next.
  if (pv.length >= 3) {
    const t = new Chess(c.fen());
    let next = null;
    try { t.move(uciToMove(pv[1])); next = t.move(uciToMove(pv[2])); } catch { }
    if (next && next.piece === 'p' && !next.captured && next.from !== m.to && CENTER_PUSHES.includes(next.to)
      && c.attackers(next.to, me).includes(m.to) && !b.attackers(next.to, me).includes(m.from)) {
      add(`It prepares the pawn push <b>${esc(next.san)}</b>, which ${your} ${NAMES[moved]} now backs up.`, 'plan');
    }
  }
  if (m.piece === 'r') {
    const file = m.to[0];
    const pawnsOnFile = [...pieces(c, 'w'), ...pieces(c, 'b')].filter(p => p.type === 'p' && p.square[0] === file);
    const myPawns = pawnsOnFile.filter(p => p.color === me);
    const oppPawns = pawnsOnFile.filter(p => p.color === opp);
    // Rook behind a passed pawn (own or opponent's).
    const passedOnFile = pawnsOnFile.find(p => isPassedPawn(c, p.square, p.color)
      && ((p.color === 'w' && +m.to[1] < +p.square[1]) || (p.color === 'b' && +m.to[1] > +p.square[1])));
    if (passedOnFile && m.from[0] !== file) {
      add(passedOnFile.color === me
        ? `Rooks belong <b>behind passed pawns</b>: it supports ${your} passed pawn on ${passedOnFile.square} from behind.`
        : `Rooks belong <b>behind passed pawns</b>: it pressures ${their} passed pawn on ${passedOnFile.square} from behind.`, 'rookFile');
    } else if (!pawnsOnFile.length && m.from[0] !== file) {
      add(`It puts ${your} rook on an <b>open file</b> with no pawns in the way.`, 'rookFile');
    } else if (!myPawns.length && oppPawns.length && m.from[0] !== file) {
      add(`It puts ${your} rook on a <b>half-open file</b>, pressuring ${their} pawn on ${oppPawns[0].square}.`, 'rookFile');
    } else if (m.to[1] === (me === 'w' ? '7' : '2') && m.from[1] !== m.to[1]) {
      add('A rook on the <b>7th rank</b> attacks pawns and hems in the king.', 'rookFile');
    }
  }
  if (m.piece === 'p' && !m.captured && !m.promotion) {
    const r = +m.to[1];
    const pushedFar = isEndgame(c) ? (me === 'w' ? r >= 4 : r <= 5) : (me === 'w' ? r >= 5 : r <= 4);
    if (pushedFar && isPassedPawn(c, m.to, me)) {
      add('It pushes a <b>passed pawn</b>: no enemy pawn can stop it, so it heads toward promotion.', 'passed');
    }
  }
  // Blockading an enemy passed pawn directly in front of it.
  if (m.piece !== 'p' && !m.captured && safeHere) {
    const behindOpp = step(m.to, [0, me === 'w' ? 1 : -1]);
    const bp = behindOpp && c.get(behindOpp);
    if (bp && bp.type === 'p' && bp.color === opp && isPassedPawn(c, behindOpp, opp)) {
      add(`It <b>blockades</b> ${their} passed pawn on ${behindOpp} so it cannot advance.`, 'passed');
    }
  }
  if (m.piece === 'k' && !wasCheck && !m.captured) {
    const hasQueens = [...pieces(c, 'w'), ...pieces(c, 'b')].some(p => p.type === 'q');
    if (isEndgame(c)) {
      const myPassed = pieces(c, me).find(p => p.type === 'p' && isPassedPawn(c, p.square, me));
      const oppKing = pieces(c, opp).find(p => p.type === 'k');
      const oppPawns = pieces(c, opp).filter(p => p.type === 'p');
      const inOpposition = oppKing && ((m.to[0] === oppKing.square[0] && Math.abs(+m.to[1] - +oppKing.square[1]) === 2)
        || (m.to[1] === oppKing.square[1] && Math.abs(FILES.indexOf(m.to[0]) - FILES.indexOf(oppKing.square[0])) === 2));
      if (fromCenter(m.to) < fromCenter(m.from)) {
        add(`In the endgame the king is a strong piece: it brings ${your} king closer to the center.`, 'endgameKing');
      } else if (inOpposition) {
        add(`It takes the <b>opposition</b>, keeping ${your} king active and forcing ${their} king to give way.`, 'endgameKing');
      } else if (myPassed && sqDist(m.to, myPassed.square) <= 2) {
        add(`In the endgame, keep ${your} <b>king close to the passed pawn</b> on ${myPassed.square} to escort it forward.`, 'endgameKing');
      } else if (oppPawns.length && Math.min(...oppPawns.map(p => sqDist(m.to, p.square))) < Math.min(...oppPawns.map(p => sqDist(m.from, p.square)))) {
        add(`In the endgame, bring ${your} <b>king</b> toward ${their} pawns to attack or stop them.`, 'endgameKing');
      }
    } else if (!hasQueens && !m.flags.includes('k') && !m.flags.includes('q') && m.from[1] === backRank && m.to[1] !== backRank) {
      add(`With queens off the board, ${your} king is safe to step up — it moves toward the center and helps connect ${your} rooks.`, 'endgameKing');
    }
  }
  if (!reasons.length && 'nbrq'.includes(moved) && safeHere && c.attackers(m.to, me).length) {
    const rival = pieces(c, opp).find(p => p.type !== 'p' && p.type !== 'k' && val(p.type) === val(moved)
      && c.attackers(p.square, me).includes(m.to) && !b.attackers(p.square, me).includes(m.from));
    if (rival) add(`It challenges ${their} ${NAMES[rival.type]} on ${rival.square} and offers a trade.`);
  }
  if (m.piece === 'n' && 'ah'.includes(m.from[0]) && !'ah'.includes(m.to[0]) && !m.captured) {
    add(`It brings ${your} knight off the edge toward the <b>center</b> — knights on the rim control far fewer squares.`, 'centralize');
  } else {
    const central = ['c3', 'd4', 'e4', 'f3', 'c6', 'd5', 'e5', 'f6'];
    if (!reasons.length && m.piece === 'n' && central.includes(m.to) && !central.includes(m.from)) {
      add(`It brings ${your} knight toward the <b>center</b>, where it reaches the most squares.`, 'centralize');
    }
  }

  // --- Better squares for pieces and king ---
  if ((m.piece === 'n' || m.piece === 'b') && !m.captured && isOutpost(c, m.to, me)) {
    add(`It puts ${your} ${NAMES[m.piece]} on an <b>outpost</b> on ${m.to}: a pawn guards it, and no pawn of ${their}s can chase it away.`, 'outpost');
  }
  const longDiag = me === 'w' ? { b2: 'c1', g2: 'f1' } : { b7: 'c8', g7: 'f8' };
  if (m.piece === 'b' && longDiag[m.to] === m.from) add(`It puts ${your} bishop on the <b>long diagonal</b>, aiming through the center.`, 'develop');
  if ('rq'.includes(m.piece) && !m.captured) {
    // Two heavy pieces on one file, nothing between them.
    const dir = +m.to[1] < 5 ? 1 : -1;
    for (const d of [dir, -dir]) {
      let sq = step(m.to, [0, d]);
      while (sq && !c.get(sq)) sq = step(sq, [0, d]);
      const p = sq && c.get(sq);
      if (p && p.color === me && 'rq'.includes(p.type) && sq !== m.from && m.from[0] !== m.to[0]) {
        add(p.type === 'r' && m.piece === 'r' ? `It <b>doubles</b> ${your} rooks on the ${m.to[0]}-file, so they back each other up.`
          : `It lines up ${your} queen and rook on the ${m.to[0]}-file.`, 'rookFile');
        break;
      }
    }
  }
  // Luft: a pawn step in front of the castled king gives it a square off the back rank.
  const king = pieces(c, me).find(p => p.type === 'k');
  if (m.piece === 'p' && !m.captured && king && king.square[1] === backRank && fullmove >= 10
    && Math.abs(FILES.indexOf(m.from[0]) - FILES.indexOf(king.square[0])) <= 1 && m.from[1] === (me === 'w' ? '2' : '7')
    && 'abcfgh'.includes(king.square[0])) {
    add(`It gives ${your} king an escape square (<b>luft</b>), so a check on the back rank cannot be mate.`, 'safety');
  }
  // Prophylaxis: a pawn move taking away invasion squares in your camp from enemy knights/bishops (e.g. c6 stopping Nb5, h3 stopping Bg4).
  if (!reasons.length && m.piece === 'p' && !m.captured && !m.promotion) {
    const dir = me === 'w' ? 1 : -1;
    const guarded = [step(m.to, [-1, dir]), step(m.to, [1, dir])].filter(Boolean);
    const blockedSqs = [];
    const threatTypes = new Set();
    for (const sq of guarded) {
      const ownHalf = me === 'w' ? +sq[1] <= 4 : +sq[1] >= 5;
      if (!ownHalf || b.get(sq)?.color === opp) continue;
      if (b.attackers(sq, me).some(s => b.get(s)?.type === 'p')) continue;
      const attackers = b.attackers(sq, opp).map(s => b.get(s)).filter(p => p && (p.type === 'n' || p.type === 'b'));
      if (attackers.length) {
        blockedSqs.push(sq);
        for (const a of attackers) threatTypes.add(a.type);
      }
    }
    if (blockedSqs.length) {
      const whoPieces = joinList([...threatTypes].map(t => NAMES[t]));
      const pronoun = threatTypes.size > 1 ? 'them' : 'it';
      add(`It keeps ${their} ${whoPieces} out of <b>${joinList(blockedSqs)}</b>, stopping ${pronoun} from invading ${your} side of the board.`, 'prophylaxis');
    }
  }
  if ('nbrq'.includes(m.piece) && !m.captured && reasons.length < 2) {
    const was = reach(b, m.from, me), now = reach(c, m.to, me);
    if (now - was >= 4 && now >= 7) add(`It makes ${your} ${NAMES[m.piece]} much more active: it reaches ${now} squares instead of ${was}.`, 'activity');
  }
  // Trading down when ahead in material.
  if (m.captured && (tags.has('trade') || tags.has('recapture'))) {
    const ahead = balance(census(c), me);
    if (ahead >= 2) add(`Trading pieces when ${you}'re ahead in material brings ${you} closer to a won endgame.`, 'tradeAhead');
  }
  // Improving a piece still on the back rank later in the game, or reinforcing a loose piece.
  if (!reasons.length && !m.captured && 'nbr'.includes(m.piece) && m.from[1] === backRank && m.to[1] !== backRank) {
    add(`It brings ${your} ${NAMES[m.piece]} off the back rank so all ${your} pieces work together.`, 'activity');
  }
  if (!reasons.length && !m.captured && safeHere) {
    const loose = pieces(b, me).find(p => p.type !== 'p' && p.type !== 'k' && p.square !== m.from
      && !b.attackers(p.square, me).length && c.attackers(p.square, me).includes(m.to));
    if (loose) add(`It reinforces ${your} undefended ${NAMES[loose.type]} on ${loose.square} so it isn't left loose.`, 'safety');
  }

  // --- Fallback ---
  const cp = sign * scoreToCp(score);
  const generic = !reasons.length;
  if (generic) {
    // Only mention a follow-up move when we can explain WHY it helps (or when this move directly prepares it).
    let next = null, fenBeforeNext = null, oppReply = null;
    if (pv.length >= 3) {
      const t = new Chess(c.fen());
      try { oppReply = t.move(uciToMove(pv[1])); fenBeforeNext = t.fen(); next = t.move(uciToMove(pv[2])); } catch { }
    }
    const realNext = next && next.to !== m.from ? next : null;
    let nextVerb = '', nextClause = '', reactive = false;
    if (realNext && _depth === 0 && fenBeforeNext) {
      try {
        const nex = explainMove(fenBeforeNext, pv[2], { score, lines: [{ pv: pv.slice(2) }] }, oppReply, player, 1);
        if (nex && !nex.generic && nex.reasons[0]) {
          const nt = new Set(nex.tags);
          reactive = ['danger', 'check', 'threat', 'recapture'].some(k => nt.has(k))
            || (!!realNext.captured && realNext.to === oppReply?.to);
          let r = nex.reasons[0];
          if (reactive) r = r.replace(/, which was under attack\b/, '');
          if (r.startsWith('It ')) nextVerb = r.slice(3);
          else if (r.startsWith('<b>Castling</b> ')) nextVerb = `castles and ${r.slice(16)}`;
          else nextClause = r[0].toLowerCase() + r.slice(1);
        }
      } catch { }
    }
    const directlyPrepares = realNext && (
      realNext.from === m.to
      || realNext.to === m.from
      || c.attackers(realNext.to, me).includes(m.to)
    );
    const replySan = oppReply ? `<b>${esc(oppReply.san)}</b>` : '';
    const nextSent = realNext && reactive && replySan && nextVerb
      ? (directlyPrepares ? `It's ready to meet ${replySan} with <b>${esc(realNext.san)}</b>, which ${nextVerb}`
        : `If ${they} play ${replySan}, <b>${esc(realNext.san)}</b> ${nextVerb}`)
      : realNext && reactive && replySan && nextClause
        ? (directlyPrepares ? `It's ready to meet ${replySan} with <b>${esc(realNext.san)}</b> — ${nextClause}`
          : `If ${they} play ${replySan}, <b>${esc(realNext.san)}</b>: ${nextClause}`)
        : realNext && nextVerb ? `Next, <b>${esc(realNext.san)}</b> ${nextVerb}`
          : realNext && nextClause ? `Next, <b>${esc(realNext.san)}</b>: ${nextClause}` : '';
    const plan = nextSent ? ` ${nextSent}`
      : realNext && directlyPrepares ? ` The plan is <b>${esc(realNext.san)}</b> next.` : '';
    if (cp > 150) add(`A patient move that keeps ${your} advantage without taking risks.${plan}`);
    else if (cp < -150) add(`The toughest defense in a difficult position: other moves lose faster.${plan}`);
    else if (realNext && reactive && nextSent) add(`A quiet move. ${nextSent}`);
    else if (realNext && nextVerb) {
      add(directlyPrepares
        ? `A quiet move preparing <b>${esc(realNext.san)}</b>, which ${nextVerb}`
        : `A solid, quiet move. ${nextSent}`);
    } else if (realNext && nextClause) {
      add(directlyPrepares
        ? `A quiet move preparing <b>${esc(realNext.san)}</b> — ${nextClause}`
        : `A solid, quiet move. ${nextSent}`);
    } else if (m.piece === 'p' && 'ah'.includes(m.to[0])) add(`A useful pawn move that claims space on the wing and keeps ${their} pieces out.${plan}`);
    else if (realNext && realNext.from === m.to) add(`A quiet move that repositions ${your} ${NAMES[m.piece]}, aiming for <b>${esc(realNext.san)}</b> next.`);
    else if (realNext && directlyPrepares) add(`A quiet move that gets ready for <b>${esc(realNext.san)}</b>.`);
    else add(`A quiet move that keeps ${your} position solid and flexible.`);
  }

  const tactical = ['mate', 'promo', 'free', 'wins', 'fork', 'skewer', 'pin', 'discovered', 'tactic', 'threat', 'sacrifice'].some(t => tags.has(t));
  // No line when a reason already spells it out.
  return done({ line: pv.length > 1 && !toldLine ? movesInWords(fen, pv, 4, who) : '', eval: evalWords(score, who), tactical, generic, mateIn, danger });
}

/** The first nudge of a hint: what kind of move to look for, without giving the move away. */
export function hintIdea(fen, uci, analysis = {}, prev = null) {
  const ex = explainMove(fen, uci, analysis, prev);
  const t = new Set(ex.tags);
  if (t.has('checkmate')) return 'You can give <b>checkmate</b> right now. Look at every check!';
  if (t.has('mate')) return `There is a forced <b>checkmate in ${ex.mateIn}</b>. Look at your checks first.`;
  if (t.has('check')) return 'You are in <b>check</b>. Find the safest way out.';
  if (t.has('threat')) return 'Careful: your opponent <b>threatens checkmate</b>. Find the move that stops it.';
  if (t.has('fork')) return 'A <b>double attack</b> is possible: one move that hits two things at once.';
  if (t.has('skewer') || t.has('pin')) return 'Two of their pieces stand on the same line. Can you <b>line up</b> against them?';
  if (t.has('discovered')) return 'One of your pieces is hiding an attack. Moving it out of the way <b>uncovers</b> something.';
  if (t.has('promo')) return 'One of your pawns can <b>promote</b>.';
  if (t.has('free')) return 'One of their pieces is <b>not defended</b>. Can you take it?';
  if (t.has('wins') || t.has('tactic')) return 'You can <b>win material</b> here. Look at every check and every capture.';
  if (t.has('sacrifice')) return 'The best move <b>gives something up</b> to get faster development, open lines or weaken their position. What could you offer?';
  if (t.has('danger') && ex.danger) return `Your <b>${NAMES[ex.danger.type]}</b> on ${ex.danger.square} is under attack. Deal with that first.`;
  if (t.has('recapture')) return 'They just captured something. Can you <b>take back</b>?';
  if (t.has('tradeAhead')) return 'You are ahead in material — look to <b>trade pieces</b> and simplify toward a won endgame.';
  if (t.has('trade')) return 'There is a fair <b>trade</b> on offer. Count what you give and what you get.';
  if (t.has('castle')) return 'Nothing to win right now. Think <b>king safety</b> — can you castle?';
  if (t.has('center')) return 'Think <b>center control</b>: fight for the middle squares (d4, e4, d5, e5).';
  if (t.has('develop')) return 'No tactics yet. Think <b>development</b>: bring out a new piece and fight for the center.';
  if (t.has('connectRooks')) return 'Finish your opening setup: bring your queen out to <b>connect your rooks</b>.';
  if (t.has('passed')) return 'Think about <b>passed pawns</b> — push yours forward or blockade theirs.';
  if (t.has('endgameKing')) return 'In the endgame (or with queens off) your <b>king</b> is a strong fighter. Bring it toward the center or the pawns.';
  if (t.has('rookFile')) return 'Rooks belong on <b>open files</b>, the 7th rank, or behind passed pawns. Can you activate a rook?';
  if (t.has('outpost')) return 'Look for an <b>outpost</b>: a strong square where no enemy pawn can chase your piece away.';
  if (t.has('centralize')) return 'A piece on the edge does little. Bring it <b>toward the center</b> where it reaches more squares.';
  if (t.has('prophylaxis')) return 'Think <b>prevention</b>: stop their pieces from jumping into active squares on your side of the board.';
  if (t.has('safety')) return 'Think <b>safety</b>: strengthen your king or protect a loose piece.';
  if (t.has('plan')) return 'No tactic yet. Look for a quiet move that prepares a <b>pawn break</b> in the center.';
  if (t.has('attack')) return 'You can <b>attack</b> one of their pieces and make it move.';
  return 'There is no tactic to find. Look for your least active piece and <b>improve</b> it.';
}

/** How the engine's second choice compares with its first, for the end of a hint. */
export function runnerUp(fen, analysis) {
  const c = new Chess(fen);
  if (c.moves().length === 1) return 'It is the only legal move.';
  const [top, second] = analysis.lines || [];
  const m2 = second && tryMove(fen, second.move);
  if (!top || !m2) return '';
  const sign = c.turn() === 'w' ? 1 : -1;
  const pct = l => winPct(sign * scoreToCp(l.score));
  const mates = l => l.score?.mate != null && Math.sign(l.score.mate) === sign;
  const san = `<b>${esc(m2.san)}</b>`;
  if (mates(top) && !mates(second)) return pct(second) > 90 ? `${san} also wins, but more slowly.` : 'It is the only move that wins.';
  const gap = pct(top) - pct(second);
  if (gap >= 14) return 'It is the only good move here.';
  if (gap < 2) return `${san} is just as good.`;
  if (gap < 7) return `${san} is nearly as good.`;
  return '';
}

export const reasonList = reasons => (reasons.length ? `<ul class="why">${reasons.map(r => `<li>${r}</li>`).join('')}</ul>` : '');
export const footnote = (line, ev) => (line || ev ? `<div class="small muted">${line ? `Likely next: ${line}` : ''}${line && ev ? ' · ' : ''}${ev ? `${line ? 'Then' : 'Overall'} ${ev}` : ''}</div>` : '');

/** The end of the game in words, or '' while it goes on. `c` has just had move `m` played. */
function endInWords(c, m, me) {
  if (c.isCheckmate()) return `<b>${esc(m.san)}</b> is checkmate, so ${m.color === me ? 'you win' : 'you would lose'}.`;
  if (c.isStalemate()) return `<b>${esc(m.san)}</b> is stalemate, so the game is a draw.`;
  if (c.isDraw()) return `<b>${esc(m.san)}</b> ends the game in a draw.`;
  return '';
}

/**
 * What a move tried out on the analysis board leads to.
 * `before` and `after` are engine results for the positions either side of the move; neither is
 * needed when the move ends the game. `me` is the player's colour, whichever side moved.
 * -> { html, arrows: [{from, to, color}] }
 */
export function whatIfMove(fen, uci, before, after, me) {
  const c = new Chess(fen);
  const m = c.move(uciToMove(uci));
  const end = endInWords(c, m, me);
  if (end) return { html: end, arrows: [] };

  const fenAfter = c.fen();
  const mine = m.color === me;
  const sign = m.color === 'w' ? 1 : -1;
  const pct = s => winPct(sign * scoreToCp(s));
  const ranked = before.lines?.find(l => l.move === uci);
  let drop = pct(before.score) - pct(after.score);
  if (ranked) drop = Math.min(drop, pct(before.lines[0].score) - pct(ranked.score));
  const cls = classify(drop, before.bestmove === uci);
  const best = tryMove(fen, before.bestmove);
  const san = `<b>${esc(m.san)}</b>`;
  const bestSan = best ? `<b>${esc(best.san)}</b>` : 'another move';
  const reply = after.bestmove && tryMove(fenAfter, after.bestmove);
  const pv = after.lines?.[0]?.pv || [];
  const arrows = reply ? [{ from: reply.from, to: reply.to, color: mine ? 'red' : 'green' }] : [];

  if (mine) {
    let text = `<span class="tag ${cls}">${CLASS_LABEL[cls]}</span> `;
    if (cls === 'best') text += `${san} is as good as anything here.`;
    else if (cls === 'good') text += `${san} is fine, but ${bestSan} is slightly better.`;
    else {
      text += `${san} is weaker than ${bestSan}. ` + (mistakeReason(fen, uci, {
        bestUci: before.bestmove, replyUci: after.bestmove, pvBest: before.lines?.[0]?.pv, pvAfter: pv,
        mateAgainst: after.score?.mate != null && Math.sign(after.score.mate) === -sign,
        hadMate: before.score?.mate != null && Math.sign(before.score.mate) === sign,
      }) || positionalFlaw(fen, uci, {
        bestUci: before.bestmove, pvAfter: pv, player: me, now: true,
      }) || shiftWords(sign * scoreToCp(before.score), sign * scoreToCp(after.score)));
    }
    if (reply) text += ` Their best reply is <b>${esc(reply.san)}</b>.`;
    return { html: text + footnote(pv.length > 1 ? movesInWords(fenAfter, pv, 4, me) : '', evalWords(after.score, me)), arrows };
  }

  const verdict = cls === 'best' ? `${san} is their best move here.`
    : cls === 'good' ? `${san} is a reasonable try for them.`
      : `${san} would be a mistake by them: ${bestSan} is stronger.`;
  if (!reply) return { html: verdict, arrows };
  const ex = explainMove(fenAfter, after.bestmove, after, m);
  return { html: `${verdict} Your best answer is <b>${esc(ex.san)}</b>.${reasonList(ex.reasons)}${footnote(ex.line, ex.eval)}`, arrows };
}

/**
 * The engine's top moves side by side: what each one does and how far it falls short of the first.
 * `analysis` needs several lines (multipv). `prev` is the move that led to `fen`.
 * -> { html, arrows: [{from, to, color}] }
 */
export function compareMoves(fen, analysis, me, prev = null) {
  const c = new Chess(fen);
  const mine = c.turn() === me;
  const sign = c.turn() === 'w' ? 1 : -1;
  const lines = (analysis.lines || []).map(l => ({ ...l, m: tryMove(fen, l.move) })).filter(l => l.m).slice(0, 3);
  if (!lines.length) return { html: 'No moves to compare here.', arrows: [] };

  const pct = l => winPct(sign * scoreToCp(l.score));
  const mates = l => (l.score?.mate != null && Math.sign(l.score.mate) === sign ? Math.abs(l.score.mate) : 0);
  const top = lines[0];
  // A slower or missed mate is a step down even when the winning chances look the same.
  const gapOf = l => Math.max(pct(top) - pct(l), mates(top) && !mates(l) ? 2 : 0);
  const b = s => `<b>${esc(s)}</b>`;
  const topSan = b(top.m.san);
  const gap = lines[1] ? gapOf(lines[1]) : 0;
  const whose = mine ? '' : ' for them';
  const level = lines.filter(l => gapOf(l) < 2);
  const summary = c.moves().length === 1 ? `${topSan} is the only legal move.`
    : lines.length === 1 ? `${topSan} is the top engine move${whose}.`
      : mates(top) && !mates(lines[1]) ? `${topSan} forces checkmate${whose}. Nothing else does.`
        : gap >= 14 ? `${topSan} is the only good move${whose}: everything else is clearly worse.`
          : gap >= 7 ? `${topSan} clearly stands out${whose}.`
            : gap >= 2 ? `${topSan} is a little better than the alternatives${whose}.`
              : level.length > 2 ? `These moves are all about equally good${whose}, so pick the plan you like best.`
                : `${topSan} and ${b(lines[1].m.san)} are about equally good${whose}.`;

  // Pre-explain each line so we can tell apart moves that share the same first reason (e.g. "It blocks the check.").
  const explained = lines.map(l => {
    try { return explainMove(fen, l.move, { score: l.score, lines: [l] }, prev, me); } catch { return null; }
  });
  const reasonCounts = {};
  for (const ex of explained) for (const r of ex?.reasons || []) reasonCounts[r] = (reasonCounts[r] || 0) + 1;

  const rows = lines.map((l, i) => {
    const cls = classify(gapOf(l), i === 0);
    const label = i === 0 ? 'Best' : cls === 'best' ? 'As good' : CLASS_LABEL[cls];
    const weak = i > 0 && cls !== 'best' && cls !== 'good';
    let note = '';
    if (i > 0 && (weak || (mates(top) && !mates(l)))) {
      note = mistakeReason(fen, l.move, {
        bestUci: top.move, replyUci: l.pv[1], pvBest: top.pv, pvAfter: l.pv.slice(1), now: true, player: me,
        mateAgainst: l.score?.mate != null && Math.sign(l.score.mate) === -sign,
        hadMate: !!mates(top) && !mates(l),
      }) || positionalFlaw(fen, l.move, {
        bestUci: top.move, pvAfter: l.pv.slice(1), player: me, now: true,
      });
    }
    if (!note) {
      const ex = explained[i];
      if (ex && !(weak && ex.generic)) {
        const r0 = ex.reasons[0] || '';
        const shared = r0 && reasonCounts[r0] > 1;
        const extra = shared
          ? (ex.reasons.slice(1).find(r => reasonCounts[r] === 1) || ex.reasons.slice(1).find(r => r !== r0) || '')
          : '';
        note = extra ? `${r0} ${extra}` : r0;
        // Mention a clear structural trade-off on secondary moves (e.g. allowing doubled pawns).
        if (i > 0 && !weak) {
          const flaw = positionalFlaw(fen, l.move, { bestUci: top.move, pvAfter: l.pv.slice(1), player: me, now: true });
          if (flaw && /doubled|queen out too early|before castling|edge of the board|hems in/.test(flaw)) {
            note = note ? `${note} Trade-off: ${flaw[0].toLowerCase() + flaw.slice(1)}` : flaw;
          }
        }
      } else if (mine) {
        const topEx = explained[0];
        if (weak && topEx && !topEx.generic && topEx.reasons[0]) {
          const first = topEx.reasons[0].split('. ')[0].replace(/\.$/, '') + '.';
          note = `Slower than ${topSan}, which ${first.replace(/^It /, '').replace(/^<b>Castling<\/b> /, 'castles and ')}`;
        } else {
          note = shiftWords(sign * scoreToCp(top.score), sign * scoreToCp(l.score)).replace('It takes you', 'It would take you');
        }
      }
    }
    const next = l.pv.length > 1 ? movesInWords(l.m.after, l.pv.slice(1), 3, me) : '';
    return `<li><b>${esc(l.m.san)}</b> <span class="tag ${cls}">${label}</span> <span class="small muted">${evalWords(l.score, me)}</span>
      ${note ? `<div>${note}</div>` : ''}${next ? `<div class="small muted">Then ${next}</div>` : ''}</li>`;
  });
  const colors = ['green', 'blue', 'grey'];
  return { html: `${summary}<ol class="compare">${rows.join('')}</ol>`, arrows: lines.map((l, i) => ({ from: l.m.from, to: l.m.to, color: colors[i] })) };
}
