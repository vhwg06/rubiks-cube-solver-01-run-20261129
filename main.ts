// Rubik's Cube solver — Kociemba's two-phase algorithm, written from scratch.
//
// Reads /input/<id>/cube.txt (54-letter facelet strings, Kociemba order U,R,F,D,L,B)
// for i001..i010 and writes /output/<id>/solution.txt with a short move sequence
// (half-turn metric). MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR override the dirs.
//
// Method: cubie model + coordinate move tables + pruning tables, all computed at
// startup (nothing shipped as data). Phase 1 drives the cube into subgroup H
// (all edges oriented, all corners oriented, UD-slice edges in their slice);
// phase 2 solves inside H. Both phases are IDA* over exact pruning tables, so
// the search is exhaustive at each total length: total lengths are tried in
// increasing order, which is what makes the answers short.
//
// Determinism: the search is budgeted by NODE COUNT (a fixed number of search
// nodes per cube), never by the wall clock. No clock, no randomness, no network,
// no file reads outside /input and this program's own code. Two runs therefore
// produce byte-identical outputs.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Move definitions (the problem's own notation: 6 face turns, quarter turns).
// cp/co/ep/eo of one clockwise quarter turn of each face, faces U R F D L B.
// ---------------------------------------------------------------------------
const FACES = 'URFDLB';
const B_CP = [
  [3, 0, 1, 2, 4, 5, 6, 7],
  [4, 1, 2, 0, 7, 5, 6, 3],
  [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4],
  [0, 2, 6, 3, 4, 1, 5, 7],
  [0, 1, 3, 7, 4, 5, 2, 6],
];
const B_CO = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const B_EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const B_EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];
// Move m = face*3 + power (power 0 quarter, 1 half, 2 counter-quarter).
const MOVE_NAMES = [];
for (let f = 0; f < 6; f++) for (let p = 0; p < 3; p++) MOVE_NAMES.push(FACES[f] + ['', '2', "'"][p]);
const OPP = [3, 4, 5, 0, 1, 2]; // opposite face of each face
// Phase-2 moves: quarter/half turns of U and D, half turns of R, L, F, B.
const P2MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];
const P2FACE = [0, 0, 0, 3, 3, 3, 1, 2, 4, 5];

// Facelet positions (0-based) of each cubie, Kociemba order U,R,F,D,L,B.
const C_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const E_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const C_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const E_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// ---------------------------------------------------------------------------
// Combinatorics
// ---------------------------------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const CNK = [];
for (let n = 0; n <= 12; n++) {
  CNK.push(new Array(13).fill(0));
  CNK[n][0] = 1;
  for (let k = 1; k <= n; k++) CNK[n][k] = CNK[n - 1][k - 1] + CNK[n - 1][k];
}
const C = (n, k) => (n < 0 || k < 0 || k > n ? 0 : CNK[n][k]);

// ---------------------------------------------------------------------------
// Cubie model: cp/co (8 corners), ep/eo (12 edges)
// ---------------------------------------------------------------------------
function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  const seenC = new Set(), seenE = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[C_FACELET[i][ori]] !== 'U' && s[C_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const a = s[C_FACELET[i][ori]];
    const b = s[C_FACELET[i][(ori + 1) % 3]];
    const c = s[C_FACELET[i][(ori + 2) % 3]];
    const j = C_COLOR.findIndex((cc) => cc[0] === a && cc[1] === b && cc[2] === c);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[E_FACELET[i][0]], b = s[E_FACELET[i][1]];
    let j = E_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = E_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j; eo[i] = o;
  }
  const cube = { cp, co, ep, eo };
  if (toFacelets(cube) !== s) return null;
  return cube;
}
function toFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[C_FACELET[i][(n + c.co[i]) % 3]] = C_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[E_FACELET[i][(n + c.eo[i]) % 2]] = E_COLOR[c.ep[i]][n];
  return out.join('');
}
function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}
// Apply one quarter turn of face f to a cubie cube (in place).
function quarterTurn(c, f) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = c.cp[B_CP[f][i]]; co[i] = (c.co[B_CP[f][i]] + B_CO[f][i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = c.ep[B_EP[f][i]]; eo[i] = (c.eo[B_EP[f][i]] + B_EO[f][i]) % 2; }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
}
function applyMove(c, m) {
  const f = (m / 3) | 0;
  const n = (m % 3) + 1;
  for (let k = 0; k < n; k++) quarterTurn(c, f);
}
function verifyMoves(facelets, moves) {
  const c = fromFacelets(facelets);
  if (!c) return false;
  for (const m of moves) applyMove(c, m);
  return isSolved(c);
}

// ---------------------------------------------------------------------------
// Coordinates
// ---------------------------------------------------------------------------
function twistOf(co) { let x = 0; for (let i = 0; i < 7; i++) x = x * 3 + co[i]; return x; }
function coFromTwist(x, out) {
  let s = 0;
  for (let i = 6; i >= 0; i--) { out[i] = x % 3; s += out[i]; x = (x / 3) | 0; }
  out[7] = (3 - (s % 3)) % 3;
}
function flipOf(eo) { let x = 0; for (let i = 0; i < 11; i++) x = x * 2 + eo[i]; return x; }
function eoFromFlip(x, out) {
  let s = 0;
  for (let i = 10; i >= 0; i--) { out[i] = x & 1; s += out[i]; x >>= 1; }
  out[11] = s % 2;
}
// Slice coordinate: which 4 of the 12 edge slots hold the slice edges (FR,FL,BL,BR).
function sliceOf(ep) {
  const p = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) p.push(i);
  let x = 0;
  for (let i = 0; i < 4; i++) x += C(11 - p[3 - i], i + 1);
  return x;
}
function epFromSlice(x, out) {
  const q = [0, 0, 0, 0];
  let rem = x;
  for (let i = 3; i >= 0; i--) {
    let n = i;
    while (C(n + 1, i + 1) <= rem) n++;
    q[i] = n; rem -= C(n, i + 1);
  }
  const p = [11 - q[3], 11 - q[2], 11 - q[1], 11 - q[0]];
  let s = 0, o = 0;
  for (let i = 0; i < 12; i++) {
    if (s < 4 && p[s] === i) { out[i] = 8 + s; s++; }
    else { out[i] = o; o++; }
  }
}
function rankPerm(arr, n) {
  let x = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (arr[j] < arr[i]) c++;
    x = x * (n - i) + c;
  }
  return x;
}
function permFromRank(x, n, out) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const d = (x / f) | 0;
    x %= f;
    out[i] = avail.splice(d, 1)[0];
  }
}
// Edge permutation of move m as "new ep[i] = old ep[pe[i]]".
function edgePermOfMove(m) {
  const f = (m / 3) | 0, n = (m % 3) + 1;
  let pe = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  for (let k = 0; k < n; k++) {
    const np = new Array(12);
    for (let i = 0; i < 12; i++) np[i] = pe[B_EP[f][i]];
    pe = np;
  }
  return pe;
}

// ---------------------------------------------------------------------------
// Move tables (computed at startup)
// ---------------------------------------------------------------------------
let twMove, flMove, slMove, cpMove18, cpMove2, epMove2, spMove2;
let twFlPrun, slTwPrun, slFlPrun, csPrun, esPrun;
let EP_CHG = []; // per move: [D, S] with newEp[D[k]] = oldEp[S[k]] for phase-1 edges

function buildMoveTables() {
  twMove = new Int16Array(2187 * 18);
  flMove = new Int16Array(2048 * 18);
  slMove = new Int16Array(495 * 18);
  cpMove18 = new Uint16Array(40320 * 18);
  cpMove2 = new Uint16Array(40320 * 10);
  epMove2 = new Uint16Array(40320 * 10);
  spMove2 = new Uint8Array(24 * 10);
  const co = new Array(8), co2 = new Array(8), eo = new Array(12), eo2 = new Array(12);
  const ep = new Array(12), ep2 = new Array(12), cp = new Array(8), cp2 = new Array(8);
  for (let t = 0; t < 2187; t++) {
    coFromTwist(t, co);
    for (let m = 0; m < 18; m++) {
      const f = (m / 3) | 0, n = (m % 3) + 1;
      for (let i = 0; i < 8; i++) co2[i] = co[i];
      for (let k = 0; k < n; k++) {
        const tmp = co2.slice();
        for (let i = 0; i < 8; i++) co2[i] = (tmp[B_CP[f][i]] + B_CO[f][i]) % 3;
      }
      twMove[t * 18 + m] = twistOf(co2);
    }
  }
  for (let t = 0; t < 2048; t++) {
    eoFromFlip(t, eo);
    for (let m = 0; m < 18; m++) {
      const f = (m / 3) | 0, n = (m % 3) + 1;
      for (let i = 0; i < 12; i++) eo2[i] = eo[i];
      for (let k = 0; k < n; k++) {
        const tmp = eo2.slice();
        for (let i = 0; i < 12; i++) eo2[i] = (tmp[B_EP[f][i]] + B_EO[f][i]) % 2;
      }
      flMove[t * 18 + m] = flipOf(eo2);
    }
  }
  for (let s = 0; s < 495; s++) {
    epFromSlice(s, ep);
    for (let m = 0; m < 18; m++) {
      const pe = edgePermOfMove(m);
      for (let i = 0; i < 12; i++) ep2[i] = ep[pe[i]];
      slMove[s * 18 + m] = sliceOf(ep2);
    }
  }
  for (let t = 0; t < 40320; t++) {
    permFromRank(t, 8, cp);
    for (let m = 0; m < 18; m++) {
      const f = (m / 3) | 0, n = (m % 3) + 1;
      for (let i = 0; i < 8; i++) cp2[i] = cp[i];
      for (let k = 0; k < n; k++) {
        const tmp = cp2.slice();
        for (let i = 0; i < 8; i++) cp2[i] = tmp[B_CP[f][i]];
      }
      cpMove18[t * 18 + m] = rankPerm(cp2, 8);
    }
    for (let mi = 0; mi < 10; mi++) {
      const f = P2FACE[mi], n = (P2MOVES[mi] % 3) + 1;
      for (let i = 0; i < 8; i++) cp2[i] = cp[i];
      for (let k = 0; k < n; k++) {
        const tmp = cp2.slice();
        for (let i = 0; i < 8; i++) cp2[i] = tmp[B_CP[f][i]];
      }
      cpMove2[t * 10 + mi] = rankPerm(cp2, 8);
    }
  }
  for (let t = 0; t < 40320; t++) {
    permFromRank(t, 8, ep);
    for (let mi = 0; mi < 10; mi++) {
      // Work on the full 12-edge array: a half turn's edge permutation does not
      // stay inside positions 0..7 at the intermediate quarter turn.
      const full = [ep[0], ep[1], ep[2], ep[3], ep[4], ep[5], ep[6], ep[7], 8, 9, 10, 11];
      const f = P2FACE[mi], n = (P2MOVES[mi] % 3) + 1;
      for (let k = 0; k < n; k++) {
        const tmp = full.slice();
        for (let i = 0; i < 12; i++) full[i] = tmp[B_EP[f][i]];
      }
      epMove2[t * 10 + mi] = rankPerm(full.slice(0, 8), 8);
    }
  }
  for (let t = 0; t < 24; t++) {
    permFromRank(t, 4, ep);
    for (let mi = 0; mi < 10; mi++) {
      const full = [0, 1, 2, 3, 4, 5, 6, 7, ep[0] + 8, ep[1] + 8, ep[2] + 8, ep[3] + 8];
      const f = P2FACE[mi], n = (P2MOVES[mi] % 3) + 1;
      for (let k = 0; k < n; k++) {
        const tmp = full.slice();
        for (let i = 0; i < 12; i++) full[i] = tmp[B_EP[f][i]];
      }
      spMove2[t * 10 + mi] = rankPerm([full[8] - 8, full[9] - 8, full[10] - 8, full[11] - 8], 4);
    }
  }
  // Per move, the edge positions it moves: newEp[D[k]] = oldEp[S[k]].
  // (A quarter turn is one 4-cycle; a half turn is two 2-cycles.)
  for (let m = 0; m < 18; m++) {
    const pe = edgePermOfMove(m);
    const D = [], S = [];
    for (let i = 0; i < 12; i++) if (pe[i] !== i) { D.push(i); S.push(pe[i]); }
    EP_CHG.push([D, S]);
  }
}

// ---------------------------------------------------------------------------
// Pruning tables: exact BFS distances in coordinate product spaces.
// ---------------------------------------------------------------------------
function buildPruningTables() {
  // twist x flip: 2187 * 2048 states, 18 moves.
  {
    const N = 2187 * 2048;
    const dist = new Uint8Array(N).fill(255);
    const q = new Int32Array(N);
    dist[0] = 0; q[0] = 0;
    let head = 0, tail = 1;
    while (head < tail) {
      const s = q[head++];
      const tw = (s / 2048) | 0, fl = s % 2048, d = dist[s] + 1;
      for (let m = 0; m < 18; m++) {
        const ns = twMove[tw * 18 + m] * 2048 + flMove[fl * 18 + m];
        if (dist[ns] === 255) { dist[ns] = d; q[tail++] = ns; }
      }
    }
    twFlPrun = dist;
  }
  // slice x twist: 495 * 2187 states.
  {
    const N = 495 * 2187;
    const dist = new Uint8Array(N).fill(255);
    const q = new Int32Array(N);
    dist[0] = 0; q[0] = 0;
    let head = 0, tail = 1;
    while (head < tail) {
      const s = q[head++];
      const sl = (s / 2187) | 0, tw = s % 2187, d = dist[s] + 1;
      for (let m = 0; m < 18; m++) {
        const ns = slMove[sl * 18 + m] * 2187 + twMove[tw * 18 + m];
        if (dist[ns] === 255) { dist[ns] = d; q[tail++] = ns; }
      }
    }
    slTwPrun = dist;
  }
  // slice x flip: 495 * 2048 states.
  {
    const N = 495 * 2048;
    const dist = new Uint8Array(N).fill(255);
    const q = new Int32Array(N);
    dist[0] = 0; q[0] = 0;
    let head = 0, tail = 1;
    while (head < tail) {
      const s = q[head++];
      const sl = (s / 2048) | 0, fl = s % 2048, d = dist[s] + 1;
      for (let m = 0; m < 18; m++) {
        const ns = slMove[sl * 18 + m] * 2048 + flMove[fl * 18 + m];
        if (dist[ns] === 255) { dist[ns] = d; q[tail++] = ns; }
      }
    }
    slFlPrun = dist;
  }
  // corner-perm x slice-perm: 40320 * 24 states, 10 phase-2 moves.
  {
    const N = 40320 * 24;
    const dist = new Uint8Array(N).fill(255);
    const q = new Int32Array(N);
    dist[0] = 0; q[0] = 0;
    let head = 0, tail = 1;
    while (head < tail) {
      const s = q[head++];
      const cp = (s / 24) | 0, sp = s % 24, d = dist[s] + 1;
      for (let mi = 0; mi < 10; mi++) {
        const ns = cpMove2[cp * 10 + mi] * 24 + spMove2[sp * 10 + mi];
        if (dist[ns] === 255) { dist[ns] = d; q[tail++] = ns; }
      }
    }
    csPrun = dist;
  }
  // edge-perm x slice-perm: 40320 * 24 states, 10 phase-2 moves.
  {
    const N = 40320 * 24;
    const dist = new Uint8Array(N).fill(255);
    const q = new Int32Array(N);
    dist[0] = 0; q[0] = 0;
    let head = 0, tail = 1;
    while (head < tail) {
      const s = q[head++];
      const ep = (s / 24) | 0, sp = s % 24, d = dist[s] + 1;
      for (let mi = 0; mi < 10; mi++) {
        const ns = epMove2[ep * 10 + mi] * 24 + spMove2[sp * 10 + mi];
        if (dist[ns] === 255) { dist[ns] = d; q[tail++] = ns; }
      }
    }
    esPrun = dist;
  }
}

// ---------------------------------------------------------------------------
// Search. Budgeted by node count only — never by the clock.
// ---------------------------------------------------------------------------
const BUDGET = Symbol('budget');
const PER_CUBE_NODES = 50000000; // total search nodes allowed per cube
const QUICK_CAP = 3000000; // nodes allowed for the first (fallback) solution
const TOTAL_NODE_BUDGET = 180000000; // global cap across all cubes (improvement only)
let nodes = 0; // per-cube node count
let gnodes = 0; // global node count across the whole run
let limit = 0;
let improving = false; // true only while shortening an already-found solution
let gT = 0; // total-length target of the current search
let gEp = new Uint8Array(12); // phase-1 edge permutation, mutated in place
let gEp0 = new Uint8Array(12); // the cube's starting edge permutation (reset point)
let p1path = [];
let p2path = [];
let solution = null;

function p1Heuristic(tw, fl, sl) {
  const a = twFlPrun[tw * 2048 + fl];
  const b = slTwPrun[sl * 2187 + tw];
  const c = slFlPrun[sl * 2048 + fl];
  return a > b ? (a > c ? a : c) : (b > c ? b : c);
}
function applyEpChg(chg) {
  const D = chg[0], S = chg[1];
  const v0 = gEp[S[0]], v1 = gEp[S[1]], v2 = gEp[S[2]], v3 = gEp[S[3]];
  gEp[D[0]] = v0; gEp[D[1]] = v1; gEp[D[2]] = v2; gEp[D[3]] = v3;
}
function undoEpChg(chg) {
  const D = chg[0], S = chg[1];
  const v0 = gEp[D[0]], v1 = gEp[D[1]], v2 = gEp[D[2]], v3 = gEp[D[3]];
  gEp[S[0]] = v0; gEp[S[1]] = v1; gEp[S[2]] = v2; gEp[S[3]] = v3;
}
function rankEp8() {
  let x = 0;
  for (let i = 0; i < 8; i++) {
    let c = 0;
    for (let j = i + 1; j < 8; j++) if (gEp[j] < gEp[i]) c++;
    x = x * (8 - i) + c;
  }
  return x;
}
function rankSp4() {
  let x = 0;
  for (let i = 0; i < 4; i++) {
    let c = 0;
    for (let j = i + 1; j < 4; j++) if (gEp[8 + j] < gEp[8 + i]) c++;
    x = x * (4 - i) + c;
  }
  return x;
}

// Phase 2: IDA* inside H from (cp, ep8, sp). Appends to p2path on success.
function dfs2(cp, ep, sp, depth, maxDepth, prevFace) {
  if (++nodes > limit || (improving && ++gnodes > TOTAL_NODE_BUDGET)) throw BUDGET;
  const h1 = csPrun[cp * 24 + sp];
  const h2 = esPrun[ep * 24 + sp];
  const h = h1 > h2 ? h1 : h2;
  if (depth + h > maxDepth) return false;
  if (h === 0) return true;
  if (depth === maxDepth) return false;
  for (let mi = 0; mi < 10; mi++) {
    const face = P2FACE[mi];
    if (face === prevFace) continue;
    if (prevFace >= 0 && OPP[face] === prevFace && face < prevFace) continue;
    p2path.push(P2MOVES[mi]);
    if (dfs2(cpMove2[cp * 10 + mi], epMove2[ep * 10 + mi], spMove2[sp * 10 + mi], depth + 1, maxDepth, face)) return true;
    p2path.pop();
  }
  return false;
}

// Phase 1: IDA* over (twist, flip, slice, corner perm, edge perm). At every node
// inside H, phase 2 is tried with the remaining length budget.
function dfs1(tw, fl, sl, cp, depth, maxD1, prevFace) {
  if (++nodes > limit || (improving && ++gnodes > TOTAL_NODE_BUDGET)) throw BUDGET;
  if (depth + p1Heuristic(tw, fl, sl) > maxD1) return false;
  if (tw === 0 && fl === 0 && sl === 0) {
    p2path.length = 0;
    if (dfs2(cp, rankEp8(), rankSp4(), 0, gT - depth, prevFace)) {
      solution = p1path.concat(p2path);
      return true;
    }
  }
  if (depth === maxD1) return false;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (prevFace >= 0 && OPP[face] === prevFace && face < prevFace) continue;
    const ntw = twMove[tw * 18 + m];
    const nfl = flMove[fl * 18 + m];
    const nsl = slMove[sl * 18 + m];
    const ncp = cpMove18[cp * 18 + m];
    const chg = EP_CHG[m];
    applyEpChg(chg);
    p1path.push(m);
    if (dfs1(ntw, nfl, nsl, ncp, depth + 1, maxD1, face)) return true;
    p1path.pop();
    undoEpChg(chg);
  }
  return false;
}

// Find any solution of total length <= T (exhaustive at that length).
// Returns 'found' | 'none' | 'budget'.
function searchTotal(T, tw0, fl0, sl0, cp0) {
  gT = T;
  solution = null;
  p1path = [];
  // The previous search may have left gEp mid-path (a found solution returns
  // without undoing its moves; a budget-out unwinds past the undos). The
  // coordinate arguments are fresh, but the edge array must be reset too.
  gEp.set(gEp0);
  try {
    const found = dfs1(tw0, fl0, sl0, cp0, 0, Math.min(12, T), -1);
    return found ? 'found' : 'none';
  } catch (e) {
    if (e === BUDGET) return 'budget';
    throw e;
  }
}

function solveCube(facelets) {
  const cube = fromFacelets(facelets);
  if (!cube) throw new Error('cube.txt names no cube');
  if (isSolved(cube)) return [];
  const tw0 = twistOf(cube.co);
  const fl0 = flipOf(cube.eo);
  const sl0 = sliceOf(cube.ep);
  const cp0 = rankPerm(cube.cp, 8);
  gEp = Uint8Array.from(cube.ep);
  gEp0 = Uint8Array.from(cube.ep);
  const p1lb = p1Heuristic(tw0, fl0, sl0);
  nodes = 0;
  let best = null;
  // Quick pass: a first solution (<=22 moves, then longer if that provably fails).
  improving = false;
  limit = QUICK_CAP;
  for (const T of [22, 24, 26, 28, 30]) {
    const st = searchTotal(T, tw0, fl0, sl0, cp0);
    if (st === 'found') { best = solution.slice(); break; }
    if (st === 'budget') break;
  }
  if (best === null) {
    // Emergency: spend the full per-cube budget on a <=30-move solution.
    improving = false;
    limit = PER_CUBE_NODES;
    const st = searchTotal(30, tw0, fl0, sl0, cp0);
    if (st === 'found') best = solution.slice();
    else return []; // nothing verified: answer empty rather than a wrong move string
  }
  // Improvement: try shorter totals with the remaining node budget. A T-search
  // that completes without finding anything proves best is optimal: stop.
  improving = true;
  limit = PER_CUBE_NODES;
  let T = best.length - 1;
  while (T >= p1lb) {
    const st = searchTotal(T, tw0, fl0, sl0, cp0);
    if (st === 'found') { best = solution.slice(); T = best.length - 1; }
    else break;
  }
  if (!verifyMoves(facelets, best)) throw new Error('internal error: solution does not solve the cube');
  return best;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
buildMoveTables();
buildPruningTables();
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const moves = solveCube(facelets);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n');
}
