// The tournament: four teams, three rounds, a table with handball points.
import { newCup, recordRound, table, isDone, opponentNow, ROUNDS } from '../js/cup.js';

let failed = false;
const check = (ok, name, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info !== '' ? `  (${info})` : ''}`); if (!ok) failed = true; };

const pool = ['a', 'b', 'c', 'd', 'e', 'mine'];
const cup = newCup('mine', pool);
check(cup.teams.length === 4 && cup.teams[0] === 'mine' && new Set(cup.teams).size === 4, 'four different teams, yours first', cup.teams.join(','));
check(table(cup).every((r) => r.played === 0 && r.pts === 0), 'a new table is empty');

// everyone meets everyone exactly once, and you play in every round
const pairs = ROUNDS.flat().map(([a, b]) => [a, b].sort().join('-'));
check(new Set(pairs).size === 6 && ROUNDS.every((r) => r[0][0] === 0), 'everyone plays everyone once, you in every round');

const opps = [];
for (const [mine, theirs] of [[5, 2], [3, 3], [1, 4]]) { opps.push(opponentNow(cup)); recordRound(cup, mine, theirs); }
check(new Set(opps).size === 3 && !opps.includes('mine'), 'you meet each other team once', opps.join(','));
check(isDone(cup) && opponentNow(cup) === null && cup.results.length === 6, 'after three rounds the tournament is over');

const t = table(cup), me = t.find((r) => r.id === 'mine');
check(me.played === 3 && me.won === 1 && me.drawn === 1 && me.lost === 1 && me.pts === 3, 'your row: a win, a draw and a loss = 3 points', JSON.stringify(me));
check(me.gf === 9 && me.ga === 9, 'your goals: 9 for, 9 against');
check(t.every((r) => r.played === 3), 'every team played three matches');
check(t.reduce((s, r) => s + r.gf, 0) === t.reduce((s, r) => s + r.ga, 0), 'goals for and against add up');
for (let i = 1; i < t.length; i++) {
  const a = t[i - 1], b = t[i];
  if (a.pts < b.pts || (a.pts === b.pts && a.gf - a.ga < b.gf - b.ga)) check(false, 'the table is sorted', JSON.stringify(t));
}
check(true, 'the table is sorted by points, then goal difference');

// recording after the end does nothing
recordRound(cup, 9, 0);
check(cup.results.length === 6, 'no rounds after the end');
process.exit(failed ? 1 : 0);
