// The tournament: your team and three others, everyone plays everyone once (3 rounds, you play 3
// matches). Like in handball a win is worth 2 points and a draw 1. You play your match of each round;
// the other match of the round gets a quick score. Plain data, saved with the settings.

// Rounds: pairs of team indexes. Index 0 is your team.
export const ROUNDS = [[[0, 1], [2, 3]], [[0, 2], [1, 3]], [[0, 3], [1, 2]]];

const shuffle = (a, rnd) => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

// team: your team's id; pool: the ids it can meet (three of them are drawn).
export function newCup(team, pool, rnd = Math.random) {
  return { team, teams: [team, ...shuffle(pool.filter((t) => t !== team), rnd).slice(0, 3)], round: 0, results: [] };
}

export const isDone = (cup) => cup.round >= ROUNDS.length;
export const opponentNow = (cup) => (isDone(cup) ? null : cup.teams[ROUNDS[cup.round][0][1]]);

// About the scores our matches end with (0 to 7 goals).
const quickScore = (rnd) => Math.floor(rnd() * 5) + Math.floor(rnd() * 4);

// Your match of this round ended mine : theirs. The other match of the round is played out too.
export function recordRound(cup, mine, theirs, rnd = Math.random) {
  if (isDone(cup)) return;
  const [[, opp], [a, b]] = ROUNDS[cup.round];
  cup.results.push([0, opp, mine, theirs]);
  cup.results.push([a, b, quickScore(rnd), quickScore(rnd)]);
  cup.round++;
}

// The table: one row per team, best first (points, then goal difference, then goals scored).
export function table(cup) {
  const rows = cup.teams.map((id, i) => ({ i, id, played: 0, won: 0, drawn: 0, lost: 0, gf: 0, ga: 0, pts: 0 }));
  for (const [a, b, ga, gb] of cup.results) {
    for (const [r, f, g] of [[rows[a], ga, gb], [rows[b], gb, ga]]) {
      r.played++; r.gf += f; r.ga += g;
      if (f > g) { r.won++; r.pts += 2; } else if (f === g) { r.drawn++; r.pts += 1; } else r.lost++;
    }
  }
  return rows.sort((x, y) => y.pts - x.pts || (y.gf - y.ga) - (x.gf - x.ga) || y.gf - x.gf || x.i - y.i);
}
