export interface TournamentPair {
  roundIndex: number;
  leftId: string;
  rightId: string;
}

export interface TournamentVote {
  leftId: string;
  rightId: string;
  winnerId: string;
}

export interface TournamentStanding {
  id: string;
  wins: number;
  losses: number;
  matches: number;
  winRate: number;
}

function deterministicShuffle<T>(items: T[], seed: number): T[] {
  const arr = [...items];
  let state = seed >>> 0 || 1337;
  const nextRand = () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(nextRand() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

/**
 * Generates blind pairwise tournament matchups covering all distinct pairs
 * (capped at 15 matches for <=6 candidates, shuffled deterministically with left/right flip).
 */
export function generateTournamentPairs(
  ids: readonly string[],
  seed = 1
): TournamentPair[] {
  const unique = Array.from(new Set(ids.filter(Boolean)));
  if (unique.length < 2) return [];

  const raw: Array<[string, string]> = [];
  for (let i = 0; i < unique.length; i++) {
    for (let j = i + 1; j < unique.length; j++) {
      raw.push([unique[i], unique[j]]);
    }
  }

  const shuffled = deterministicShuffle(raw, seed);
  let state = (seed ^ 0x5bf03635) >>> 0 || 7;
  return shuffled.slice(0, 15).map(([a, b], idx) => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    const flip = (state & 1) === 1;
    return {
      roundIndex: idx,
      leftId: flip ? b : a,
      rightId: flip ? a : b,
    };
  });
}

/**
 * Tallies blind tournament votes into sorted standings (wins desc, winRate desc, head-to-head tiebreak).
 */
export function tallyTournamentResults(
  ids: readonly string[],
  votes: readonly TournamentVote[]
): TournamentStanding[] {
  const unique = Array.from(new Set(ids.filter(Boolean)));
  const stats = new Map<string, { wins: number; losses: number }>();
  for (const id of unique) {
    stats.set(id, { wins: 0, losses: 0 });
  }

  const headToHead = new Map<string, string>();

  for (const v of votes) {
    if (!stats.has(v.leftId) || !stats.has(v.rightId)) continue;
    if (v.winnerId !== v.leftId && v.winnerId !== v.rightId) continue;
    const loserId = v.winnerId === v.leftId ? v.rightId : v.leftId;
    stats.get(v.winnerId)!.wins += 1;
    stats.get(loserId)!.losses += 1;
    const pairKey = [v.leftId, v.rightId].sort().join('|');
    headToHead.set(pairKey, v.winnerId);
  }

  const standings: TournamentStanding[] = unique.map((id) => {
    const s = stats.get(id)!;
    const matches = s.wins + s.losses;
    return {
      id,
      wins: s.wins,
      losses: s.losses,
      matches,
      winRate: matches > 0 ? Math.round((s.wins / matches) * 100) : 0,
    };
  });

  standings.sort((a, b) => {
    if (b.wins !== a.wins) return b.wins - a.wins;
    if (b.winRate !== a.winRate) return b.winRate - a.winRate;
    const pairKey = [a.id, b.id].sort().join('|');
    const h2h = headToHead.get(pairKey);
    if (h2h === a.id) return -1;
    if (h2h === b.id) return 1;
    return a.id.localeCompare(b.id);
  });

  return standings;
}
