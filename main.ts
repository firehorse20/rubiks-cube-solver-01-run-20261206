// Rubik's Cube solver — hand-written Kociemba two-phase search (from scratch).
// Node 22, pure JS/TS in one file, no dependencies. Deterministic: every budget
// is a node count, never the wall clock, so two runs write identical bytes.
//
// Input: /input/<id>/cube.txt — 54-letter Kociemba facelet string (faces U,R,F,D,L,B).
// Output: /output/<id>/solution.txt — space-separated moves, half-turn metric.
//
// Method: phase 1 drives the cube into the subgroup G1 (all edges and corners
// oriented, UD-slice edges in the UD slice) with IDA* over twist/flip/slice
// coordinates, using BFS pruning tables built at startup. Phase 2 finishes
// inside G1 with IDA* over corner/edge/slice permutations. Several phase-1
// solutions are tried and the shortest total wins; the inverse cube is tried
// too when the node budget allows. Solutions are verified by replay.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cubie model. A quarter turn of face f is stored as the permutation it
// applies: newCp[i] = cp[m.cp[i]], newCo[i] = (co[m.cp[i]] + m.co[i]) % 3,
// same for edges mod 2. Faces: 0=U 1=R 2=F 3=D 4=L 5=B. Move m = face*3+pow,
// pow 0 = quarter, 1 = half, 2 = counter-quarter.
// ---------------------------------------------------------------------------
const QUARTER = [
  // U
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // R
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // F
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  // D
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // L
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // B
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

const FACE_LETTER = ['U', 'R', 'F', 'D', 'L', 'B'];

// Apply quarter turn of face f (0..5) to a cubie state in place.
function applyQuarter(cp, co, ep, eo, f) {
  const m = QUARTER[f];
  const ncp = new Array(8); const nco = new Array(8);
  for (let i = 0; i < 8; i++) { ncp[i] = cp[m.cp[i]]; nco[i] = (co[m.cp[i]] + m.co[i]) % 3; }
  const nep = new Array(12); const neo = new Array(12);
  for (let i = 0; i < 12; i++) { nep[i] = ep[m.ep[i]]; neo[i] = (eo[m.ep[i]] + m.eo[i]) % 2; }
  for (let i = 0; i < 8; i++) { cp[i] = ncp[i]; co[i] = nco[i]; }
  for (let i = 0; i < 12; i++) { ep[i] = nep[i]; eo[i] = neo[i]; }
}

// Apply move m (0..17) to a cubie state in place.
function applyMove(cp, co, ep, eo, m) {
  const f = (m / 3) | 0; const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) applyQuarter(cp, co, ep, eo, f);
}

function isSolved(cp, co, ep, eo) {
  for (let i = 0; i < 8; i++) if (cp[i] !== i || co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (ep[i] !== i || eo[i] !== 0) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Facelet parsing. Facelet indices follow Kociemba's order: faces U,R,F,D,L,B,
// nine facelets each, row by row. CORNER_FACELET[i] lists the three facelets
// of corner position i, U/D facelet first; EDGE_FACELET likewise.
// ---------------------------------------------------------------------------
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function parseFacelets(s) {
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const f0 = s[CORNER_FACELET[i][0]], f1 = s[CORNER_FACELET[i][1]], f2 = s[CORNER_FACELET[i][2]];
    let cubie = -1;
    for (let c = 0; c < 8; c++) {
      const col = CORNER_COLOR[c];
      const set = new Set([col[0], col[1], col[2]]);
      if (set.has(f0) && set.has(f1) && set.has(f2)) { cubie = c; break; }
    }
    if (cubie < 0) return null;
    cp[i] = cubie;
    const primary = CORNER_COLOR[cubie][0]; // the cubie's U/D colour
    co[i] = f0 === primary ? 0 : f1 === primary ? 1 : 2;
  }
  for (let i = 0; i < 12; i++) {
    const f0 = s[EDGE_FACELET[i][0]], f1 = s[EDGE_FACELET[i][1]];
    let edge = -1;
    for (let e = 0; e < 12; e++) {
      const col = EDGE_COLOR[e];
      if ((col[0] === f0 && col[1] === f1) || (col[0] === f1 && col[1] === f0)) { edge = e; break; }
    }
    if (edge < 0) return null;
    ep[i] = edge;
    eo[i] = f0 === EDGE_COLOR[edge][0] ? 0 : 1;
  }
  return { cp, co, ep, eo };
}

// Inverse of a cubie state.
function invertState(st) {
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[st.cp[i]] = i; co[st.cp[i]] = (3 - st.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[st.ep[i]] = i; eo[st.ep[i]] = st.eo[i]; }
  return { cp, co, ep, eo };
}

function invertMoves(moves) {
  const out = [];
  for (let i = moves.length - 1; i >= 0; i--) {
    const m = moves[i]; const pow = m % 3;
    out.push(pow === 1 ? m : m + (pow === 0 ? 2 : -2));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Coordinates and move tables (built once at startup).
// twist: base-3 number of co[0..6] (co[7] fixed by the orientation sum).
// flip:  base-2 number of eo[0..10] (eo[11] fixed by parity).
// slice: combination index of the 4 UD-slice edge positions among 12.
// cornerPerm / edgePerm: Lehmer codes (8! each). slicePerm: Lehmer code (4!)
// of the order of the slice edges FR,FL,BL,BR at positions 8..11.
// ---------------------------------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const POW3 = [1, 3, 9, 27, 81, 243, 729, 2187];
const POW2 = [1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024, 2048];
const BINOM = [];
for (let n = 0; n <= 12; n++) {
  BINOM[n] = [];
  for (let k = 0; k <= 4; k++) {
    if (k === 0) BINOM[n][k] = 1;
    else if (k > n) BINOM[n][k] = 0;
    else BINOM[n][k] = BINOM[n - 1][k - 1] + BINOM[n - 1][k];
  }
}

function twistOf(co) { let t = 0; for (let i = 0; i < 7; i++) t += co[i] * POW3[i]; return t; }
function flipOf(eo) { let f = 0; for (let i = 0; i < 11; i++) f += eo[i] * POW2[i]; return f; }

function sliceRank(pos) { // pos: sorted ascending positions of the 4 slice edges
  return BINOM[pos[3]][4] + BINOM[pos[2]][3] + BINOM[pos[1]][2] + BINOM[pos[0]][1];
}
function sliceUnrank(idx) {
  const pos = [0, 0, 0, 0]; let rem = 494 - idx;
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (BINOM[p + 1][k] <= rem) p++;
    pos[k - 1] = p; rem -= BINOM[p][k];
  }
  return pos;
}

function lehmerEncode8(a) {
  let idx = 0;
  for (let i = 0; i < 8; i++) {
    let smaller = 0;
    for (let j = i + 1; j < 8; j++) if (a[j] < a[i]) smaller++;
    idx += smaller * FACT[7 - i];
  }
  return idx;
}
function lehmerDecode8(idx) {
  const avail = [0, 1, 2, 3, 4, 5, 6, 7]; const a = new Array(8);
  for (let i = 0; i < 8; i++) { const f = FACT[7 - i]; const q = (idx / f) | 0; idx -= q * f; a[i] = avail.splice(q, 1)[0]; }
  return a;
}
function lehmerEncode4(a) {
  let idx = 0;
  for (let i = 0; i < 4; i++) {
    let smaller = 0;
    for (let j = i + 1; j < 4; j++) if (a[j] < a[i]) smaller++;
    idx += smaller * FACT[3 - i];
  }
  return idx;
}
function lehmerDecode4(idx) {
  const avail = [0, 1, 2, 3]; const a = new Array(4);
  for (let i = 0; i < 4; i++) { const f = FACT[3 - i]; const q = (idx / f) | 0; idx -= q * f; a[i] = avail.splice(q, 1)[0]; }
  return a;
}

function sliceOf(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  // 0 when the slice edges sit in the UD slice (positions 8..11).
  return 494 - sliceRank(pos);
}
function cornerPermOf(cp) { return lehmerEncode8(cp); }
function edgePermOf(ep) { return lehmerEncode8(ep.slice(0, 8)); }
function slicePermOf(ep) {
  return lehmerEncode4([ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8]);
}

// Move tables. twistMove[t][m], flipMove[f][m], sliceMove[s][m] for 18 moves;
// cpMove[c][j], epMove[e][j], spMove[s][j] for the 10 phase-2 moves.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16]; // U U2 U' D D2 D' R2 F2 L2 B2
let twistMove, flipMove, sliceMove, cpMove, epMove, spMove;

function buildMoveTables() {
  twistMove = new Int16Array(2187 * 18);
  flipMove = new Int16Array(2048 * 18);
  sliceMove = new Int16Array(495 * 18);
  cpMove = new Uint16Array(40320 * 10);
  epMove = new Uint16Array(40320 * 10);
  spMove = new Int16Array(24 * 10);
  const idCp = [0, 1, 2, 3, 4, 5, 6, 7];
  const idEp = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const z8 = [0, 0, 0, 0, 0, 0, 0, 0];
  const z12 = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let t = 0; t < 2187; t++) {
    const co = new Array(8); let sum = 0;
    for (let i = 0; i < 7; i++) { co[i] = ((t / POW3[i]) | 0) % 3; sum += co[i]; }
    co[7] = (3 - (sum % 3)) % 3;
    for (let m = 0; m < 18; m++) {
      const cp = idCp.slice(); const cc = co.slice(); const ep = idEp.slice(); const eo = z12.slice();
      applyMove(cp, cc, ep, eo, m);
      twistMove[t * 18 + m] = twistOf(cc);
    }
  }
  for (let f = 0; f < 2048; f++) {
    const eo = new Array(12); let sum = 0;
    for (let i = 0; i < 11; i++) { eo[i] = ((f / POW2[i]) | 0) % 2; sum += eo[i]; }
    eo[11] = sum % 2;
    for (let m = 0; m < 18; m++) {
      const cp = idCp.slice(); const co = z8.slice(); const ep = idEp.slice(); const ee = eo.slice();
      applyMove(cp, co, ep, ee, m);
      flipMove[f * 18 + m] = flipOf(ee);
    }
  }
  for (let s = 0; s < 495; s++) {
    const pos = sliceUnrank(s);
    const ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    // place slice edges (8..11) at pos, UD edges (0..7) elsewhere in order
    const used = new Array(12).fill(false);
    for (let k = 0; k < 4; k++) { ep[pos[k]] = 8 + k; used[pos[k]] = true; }
    let u = 0;
    for (let i = 0; i < 12; i++) if (!used[i]) ep[i] = u++;
    for (let m = 0; m < 18; m++) {
      const cp = idCp.slice(); const co = z8.slice(); const ee = ep.slice(); const eo = z12.slice();
      applyMove(cp, co, ee, eo, m);
      sliceMove[s * 18 + m] = sliceOf(ee);
    }
  }
  for (let c = 0; c < 40320; c++) {
    const cp = lehmerDecode8(c);
    for (let j = 0; j < 10; j++) {
      const cc = cp.slice(); const co = z8.slice(); const ep = idEp.slice(); const eo = z12.slice();
      applyMove(cc, co, ep, eo, P2_MOVES[j]);
      cpMove[c * 10 + j] = cornerPermOf(cc);
    }
  }
  for (let e = 0; e < 40320; e++) {
    const ep8 = lehmerDecode8(e);
    const ep = ep8.concat([8, 9, 10, 11]);
    for (let j = 0; j < 10; j++) {
      const cp = idCp.slice(); const co = z8.slice(); const ee = ep.slice(); const eo = z12.slice();
      applyMove(cp, co, ee, eo, P2_MOVES[j]);
      epMove[e * 10 + j] = edgePermOf(ee);
    }
  }
  for (let s = 0; s < 24; s++) {
    const sp = lehmerDecode4(s);
    const ep = [0, 1, 2, 3, 4, 5, 6, 7, sp[0] + 8, sp[1] + 8, sp[2] + 8, sp[3] + 8];
    for (let j = 0; j < 10; j++) {
      const cp = idCp.slice(); const co = z8.slice(); const ee = ep.slice(); const eo = z12.slice();
      applyMove(cp, co, ee, eo, P2_MOVES[j]);
      spMove[s * 10 + j] = slicePermOf(ee);
    }
  }
}

// ---------------------------------------------------------------------------
// Pruning tables by BFS from the solved coordinate.
// ---------------------------------------------------------------------------
function bfsPrune(size, moveTable, nMoves) {
  const depth = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  depth[0] = 0; queue[tail++] = 0;
  while (head < tail) {
    const s = queue[head++]; const d = depth[s] + 1;
    const base = s * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const ns = moveTable[base + m];
      if (depth[ns] < 0) { depth[ns] = d; queue[tail++] = ns; }
    }
  }
  return depth;
}

// Combined (flip, slice) pruning table, index flip*495+slice.
function bfsFlipSlice() {
  const size = 2048 * 495;
  const depth = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  depth[0] = 0; queue[tail++] = 0;
  while (head < tail) {
    const s = queue[head++]; const d = depth[s] + 1;
    const flip = (s / 495) | 0; const slice = s % 495;
    for (let m = 0; m < 18; m++) {
      const ns = flipMove[flip * 18 + m] * 495 + sliceMove[slice * 18 + m];
      if (depth[ns] < 0) { depth[ns] = d; queue[tail++] = ns; }
    }
  }
  return depth;
}

// Combined (perm, slicePerm) pruning table, index perm*24+sp, 10 moves.
function bfsPermSlice(moveTable) {
  const size = 40320 * 24;
  const depth = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  depth[0] = 0; queue[tail++] = 0;
  while (head < tail) {
    const s = queue[head++]; const d = depth[s] + 1;
    const perm = (s / 24) | 0; const sp = s % 24;
    for (let j = 0; j < 10; j++) {
      const ns = moveTable[perm * 10 + j] * 24 + spMove[sp * 10 + j];
      if (depth[ns] < 0) { depth[ns] = d; queue[tail++] = ns; }
    }
  }
  return depth;
}

let twistPrune, flipSlicePrune, cpPrune, epPrune, spPrune, cpSlicePrune, epSlicePrune;

function buildPruneTables() {
  twistPrune = bfsPrune(2187, twistMove, 18);
  flipSlicePrune = bfsFlipSlice();
  cpPrune = bfsPrune(40320, cpMove, 10);
  epPrune = bfsPrune(40320, epMove, 10);
  spPrune = bfsPrune(24, spMove, 10);
  cpSlicePrune = bfsPermSlice(cpMove);
  epSlicePrune = bfsPermSlice(epMove);
}

function h1(twist, flip, slice) {
  const a = twistPrune[twist];
  const b = flipSlicePrune[flip * 495 + slice];
  return a > b ? a : b;
}
function h2(cp, ep, sp) {
  let h = cpPrune[cp];
  const e = epPrune[ep]; if (e > h) h = e;
  const s = spPrune[sp]; if (s > h) h = s;
  const cs = cpSlicePrune[cp * 24 + sp]; if (cs > h) h = cs;
  const es = epSlicePrune[ep * 24 + sp]; if (es > h) h = es;
  return h;
}

// ---------------------------------------------------------------------------
// IDA* search. Budgets are node counts (deterministic). Phase 1 collects
// solutions at increasing depths; phase 2 finds the shortest finish.
// ---------------------------------------------------------------------------
const P1_MAX_DEPTH = 13;
const P1_SOLUTIONS_PER_DEPTH = 2700;
const P1_NODE_CAP = 16000000;
const P2_NODE_CAP = 1000000;
const CUBE_NODE_CAP = 32000000;

let nodes; // nodes spent on the current cube

function searchP1(twist0, flip0, slice0, targetDepth, nodeCap, maxSolutions) {
  const solutions = [];
  const seq = new Array(targetDepth);
  // Cap solutions per first move so the collected set is diverse instead of
  // near-identical sequences sharing one long prefix.
  const perFirstCap = 150;
  const firstCount = new Array(18).fill(0);
  let aborted = false;
  function dfs(twist, flip, slice, depth, bound, prevFace) {
    if (aborted) return;
    nodes++;
    if (nodes > nodeCap) { aborted = true; return; }
    const h = h1(twist, flip, slice);
    if (depth + h > bound) return;
    if (h === 0) {
      if (firstCount[seq[0]] < perFirstCap) {
        firstCount[seq[0]]++;
        solutions.push(seq.slice(0, depth));
        if (solutions.length >= maxSolutions) aborted = true;
      }
      return;
    }
    if (depth >= bound) return;
    for (let m = 0; m < 18; m++) {
      const face = (m / 3) | 0;
      if (face === prevFace) continue;
      seq[depth] = m;
      dfs(twistMove[twist * 18 + m], flipMove[flip * 18 + m], sliceMove[slice * 18 + m],
        depth + 1, bound, face);
      if (aborted) return;
    }
  }
  // One IDA* pass at exactly targetDepth: the caller walks depths upward from
  // the minimum, so every solution found here has length targetDepth.
  dfs(twist0, flip0, slice0, 0, targetDepth, -1);
  return { solutions, aborted };
}

function searchP2(cp0, ep0, sp0, maxDepth, nodeCap) {
  const seq = new Array(maxDepth);
  let found = null;
  let aborted = false;
  function dfs(cp, ep, sp, depth, bound, prevFace) {
    if (found || aborted) return;
    nodes++;
    if (nodes > nodeCap) { aborted = true; return; }
    const h = h2(cp, ep, sp);
    if (depth + h > bound) return;
    if (h === 0) { found = seq.slice(0, depth); return; }
    if (depth >= bound) return;
    for (let j = 0; j < 10; j++) {
      const m = P2_MOVES[j]; const face = (m / 3) | 0;
      if (face === prevFace) continue;
      seq[depth] = m;
      dfs(cpMove[cp * 10 + j], epMove[ep * 10 + j], spMove[sp * 10 + j], depth + 1, bound, face);
      if (found || aborted) return;
    }
  }
  const startBound = h2(cp0, ep0, sp0);
  for (let bound = startBound; bound <= maxDepth; bound++) {
    dfs(cp0, ep0, sp0, 0, bound, -1);
    if (found || aborted) break;
  }
  return found;
}

// Merge consecutive same-face moves; returns a shortened move list.
function simplify(moves) {
  let changed = true;
  let cur = moves.slice();
  while (changed) {
    changed = false;
    const out = [];
    for (const m of cur) {
      const last = out[out.length - 1];
      if (last !== undefined && ((last / 3) | 0) === ((m / 3) | 0)) {
        out.pop();
        const sum = (last % 3) + (m % 3) + 2; // quarter-turns total
        const turns = sum % 4;
        if (turns === 1) out.push(((m / 3) | 0) * 3 + 0);
        else if (turns === 2) out.push(((m / 3) | 0) * 3 + 1);
        else if (turns === 3) out.push(((m / 3) | 0) * 3 + 2);
        changed = true;
      } else out.push(m);
    }
    cur = out;
  }
  return cur;
}

function verifySolution(st, moves) {
  const cp = st.cp.slice(); const co = st.co.slice();
  const ep = st.ep.slice(); const eo = st.eo.slice();
  for (const m of moves) applyMove(cp, co, ep, eo, m);
  return isSolved(cp, co, ep, eo);
}

function stateAfter(st, moves) {
  const cp = st.cp.slice(); const co = st.co.slice();
  const ep = st.ep.slice(); const eo = st.eo.slice();
  for (const m of moves) applyMove(cp, co, ep, eo, m);
  return { cp, co, ep, eo };
}

function solveCube(st) {
  let best = null;
  let bestLen = Infinity;
  const variants = [st, invertState(st)];
  for (let v = 0; v < variants.length; v++) {
    const variant = variants[v];
    nodes = 0;
    const twist0 = twistOf(variant.co);
    const flip0 = flipOf(variant.eo);
    const slice0 = sliceOf(variant.ep);
    // Phase 1: increasing depths while a shorter total is still possible.
    let depth = h1(twist0, flip0, slice0);
    while (depth <= P1_MAX_DEPTH && depth < bestLen && nodes < CUBE_NODE_CAP) {
      const capLeft = CUBE_NODE_CAP - nodes;
      const { solutions, aborted } = searchP1(twist0, flip0, slice0, depth,
        Math.min(nodes + P1_NODE_CAP, CUBE_NODE_CAP), P1_SOLUTIONS_PER_DEPTH);
      if (solutions.length === 0) {
        if (aborted && nodes >= CUBE_NODE_CAP) break;
        depth++;
        continue;
      }
      for (const p1 of solutions) {
        if (p1.length >= bestLen) continue;
        if (nodes >= CUBE_NODE_CAP) break;
        const mid = stateAfter(variant, p1);
        const p2Cap = Math.min(nodes + P2_NODE_CAP, CUBE_NODE_CAP);
        const maxD2 = Math.min(18, bestLen === Infinity ? 18 : bestLen - p1.length - 1);
        if (maxD2 < 0) continue;
        const p2 = searchP2(cornerPermOf(mid.cp), edgePermOf(mid.ep), slicePermOf(mid.ep), maxD2, p2Cap);
        if (p2 === null) continue;
        let total = simplify(p1.concat(p2));
        if (v === 1) total = invertMoves(total);
        if (total.length < bestLen && verifySolution(st, total)) {
          best = total; bestLen = total.length;
        }
      }
      depth++;
    }
  }
  return best;
}

function moveName(m) {
  const f = FACE_LETTER[(m / 3) | 0]; const p = m % 3;
  return p === 0 ? f : p === 1 ? f + '2' : f + "'";
}

// ---------------------------------------------------------------------------
// Entry point.
// ---------------------------------------------------------------------------
buildMoveTables();
buildPruneTables();

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const text = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const st = parseFacelets(text);
  let moves = [];
  if (st !== null) {
    const solved = solveCube(st);
    if (solved !== null) moves = solved;
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
