import { CEIL_LIMIT, FIXED_DT, FLOOR_Y, BALL_R } from "../constants.ts";
import type { DifficultyKey } from "../constants.ts";
import type { Side, SimEvent, SimState } from "../types.ts";
import { opposite } from "./helpers.ts";

/** Lifetime gameplay stats tracked per player (online or solo). */
export interface PlayerStats {
  matchesPlayed: number;
  wins: number;
  losses: number;
  currentStreak: number;
  bestStreak: number;
  shutouts: number;
  deuceWins: number;
  biggestComeback: number;
  pointsWon: number;
  pointsLost: number;
  rallySeconds: number;
  longestRally: number;
  normalHits: number;
  powerHits: number;
  powerDashes: number;
  fastestShot: number;
  hardestNormalHit: number;
  totalTouches: number;
  possessions: number;
  maxJuggles: number;
  floorDigs: number;
  aces: number;
  powerAces: number;
  ceilingHits: number;
  wallPoints: number;
  netTapePoints: number;
  untouchedDrops: number;
  shankedSaves: number;
  selfOwns: number;
  stallsCommitted: number;
  stallsForced: number;
}

/** Single-match summary record for match history. */
export interface MatchHistoryEntry {
  readonly id?: number;
  readonly playedAt: number;
  readonly opponentName: string;
  readonly myScore: number;
  readonly opponentScore: number;
  readonly won: boolean;
  readonly longestRally: number;
  readonly durationSeconds: number;
  readonly mode: "online" | "solo";
  readonly difficulty?: string;
}

export function createEmptyStats(): PlayerStats {
  return {
    matchesPlayed: 0,
    wins: 0,
    losses: 0,
    currentStreak: 0,
    bestStreak: 0,
    shutouts: 0,
    deuceWins: 0,
    biggestComeback: 0,
    pointsWon: 0,
    pointsLost: 0,
    rallySeconds: 0,
    longestRally: 0,
    normalHits: 0,
    powerHits: 0,
    powerDashes: 0,
    fastestShot: 0,
    hardestNormalHit: 0,
    totalTouches: 0,
    possessions: 0,
    maxJuggles: 0,
    floorDigs: 0,
    aces: 0,
    powerAces: 0,
    ceilingHits: 0,
    wallPoints: 0,
    netTapePoints: 0,
    untouchedDrops: 0,
    shankedSaves: 0,
    selfOwns: 0,
    stallsCommitted: 0,
    stallsForced: 0,
  };
}

/** Solo lifetime gameplay stats split by bot difficulty. */
export type SoloStatsByDifficulty = Record<DifficultyKey, PlayerStats>;

export function createEmptySoloStatsByDifficulty(): SoloStatsByDifficulty {
  return {
    easy: createEmptyStats(),
    normal: createEmptyStats(),
    hard: createEmptyStats(),
  };
}

/** Merge a completed single-match delta into lifetime aggregate stats. */
export function mergePlayerStats(
  total: PlayerStats,
  delta: Readonly<PlayerStats>,
): PlayerStats {
  const won = delta.wins > 0;
  const lost = delta.losses > 0;
  const nextStreak = won
    ? total.currentStreak + 1
    : lost
      ? 0
      : total.currentStreak;
  return {
    matchesPlayed: total.matchesPlayed + delta.matchesPlayed,
    wins: total.wins + delta.wins,
    losses: total.losses + delta.losses,
    currentStreak: nextStreak,
    bestStreak: Math.max(total.bestStreak, nextStreak, delta.bestStreak),
    shutouts: total.shutouts + delta.shutouts,
    deuceWins: total.deuceWins + delta.deuceWins,
    biggestComeback: Math.max(total.biggestComeback, delta.biggestComeback),
    pointsWon: total.pointsWon + delta.pointsWon,
    pointsLost: total.pointsLost + delta.pointsLost,
    rallySeconds:
      Math.round((total.rallySeconds + delta.rallySeconds) * 10) / 10,
    longestRally: Math.max(total.longestRally, delta.longestRally),
    normalHits: total.normalHits + delta.normalHits,
    powerHits: total.powerHits + delta.powerHits,
    powerDashes: total.powerDashes + delta.powerDashes,
    fastestShot: Math.max(total.fastestShot, delta.fastestShot),
    hardestNormalHit: Math.max(total.hardestNormalHit, delta.hardestNormalHit),
    totalTouches: total.totalTouches + delta.totalTouches,
    possessions: total.possessions + delta.possessions,
    maxJuggles: Math.max(total.maxJuggles, delta.maxJuggles),
    floorDigs: total.floorDigs + delta.floorDigs,
    aces: total.aces + delta.aces,
    powerAces: total.powerAces + delta.powerAces,
    ceilingHits: total.ceilingHits + delta.ceilingHits,
    wallPoints: total.wallPoints + delta.wallPoints,
    netTapePoints: total.netTapePoints + delta.netTapePoints,
    untouchedDrops: total.untouchedDrops + delta.untouchedDrops,
    shankedSaves: total.shankedSaves + delta.shankedSaves,
    selfOwns: total.selfOwns + delta.selfOwns,
    stallsCommitted: total.stallsCommitted + delta.stallsCommitted,
    stallsForced: total.stallsForced + delta.stallsForced,
  };
}

/**
 * Tracks rich per-side statistics across a single match from `SimEvent`s and
 * per-tick `SimState` observations. Used authoritatively on the server for
 * online matches and locally in the browser for solo-vs-bot matches.
 */
export class MatchStatsTracker {
  private left: PlayerStats = createEmptyStats();
  private right: PlayerStats = createEmptyStats();
  private pointServer: Side = "left";
  private serveHitSeen = false;
  private serveWasPower = false;
  private receiverTouched = false;
  private hitOppWall = false;
  private clippedNet = false;
  private lastNetTick = -1000;
  private lastCeilingHitTick = -1000;
  private rallyTicks = 0;
  private maxDeficitLeft = 0;
  private maxDeficitRight = 0;
  private longestMatchRally = 0;
  private finished = false;

  reset(): void {
    this.left = createEmptyStats();
    this.right = createEmptyStats();
    this.pointServer = "left";
    this.serveHitSeen = false;
    this.serveWasPower = false;
    this.receiverTouched = false;
    this.hitOppWall = false;
    this.clippedNet = false;
    this.lastNetTick = -1000;
    this.lastCeilingHitTick = -1000;
    this.rallyTicks = 0;
    this.maxDeficitLeft = 0;
    this.maxDeficitRight = 0;
    this.longestMatchRally = 0;
    this.finished = false;
  }

  get longestRally(): number {
    return this.longestMatchRally;
  }

  get durationSeconds(): number {
    return Math.round(this.rallyTicks * FIXED_DT);
  }

  sideStats(side: Side): PlayerStats {
    return side === "left" ? this.left : this.right;
  }

  /** Observe per-tick continuous state (rally time & ceiling bounces). */
  onTick(state: SimState): void {
    if (this.finished) return;
    if (state.phase !== "rally") return;
    this.rallyTicks += 1;
    // Detect ceiling hit (`collideWalls` clamps to CEIL_LIMIT + BALL_R and flips vy > 0).
    if (
      state.ball.y <= CEIL_LIMIT + BALL_R + 3 &&
      state.ball.vy > 0 &&
      state.tick - this.lastCeilingHitTick > 20 &&
      state.lastSideHit !== null
    ) {
      this.lastCeilingHitTick = state.tick;
      this.sideStats(state.lastSideHit).ceilingHits += 1;
    }
  }

  /** Observe discrete simulation events as they fire during `stepPhysics`. */
  onEvent(event: SimEvent, state: SimState): void {
    if (this.finished) return;
    switch (event.kind) {
      case "serve":
        this.pointServer = event.server;
        this.serveHitSeen = false;
        this.serveWasPower = false;
        this.receiverTouched = false;
        this.hitOppWall = false;
        this.clippedNet = false;
        this.lastNetTick = -1000;
        return;

      case "dash":
        this.sideStats(event.side).powerDashes += 1;
        return;

      case "hit": {
        const st = this.sideStats(event.side);
        const spd = Math.round(Math.hypot(state.ball.vx, state.ball.vy));
        if (event.power) {
          st.powerHits += 1;
        } else {
          st.normalHits += 1;
          if (spd > st.hardestNormalHit) st.hardestNormalHit = spd;
        }
        if (spd > st.fastestShot) st.fastestShot = spd;

        st.totalTouches += 1;
        if (event.touches === 1) st.possessions += 1;
        if (event.touches > st.maxJuggles) st.maxJuggles = event.touches;

        if (!this.serveHitSeen && event.side === this.pointServer) {
          this.serveHitSeen = true;
          this.serveWasPower = event.power;
        } else if (event.side !== this.pointServer) {
          this.receiverTouched = true;
        }

        // Miracle floor dig: struck when the ball was almost on the floor.
        if (this.serveHitSeen && event.y >= FLOOR_Y - 72) {
          st.floorDigs += 1;
        }
        return;
      }

      case "wall":
        if (state.lastSideHit !== null && event.side !== state.lastSideHit) {
          this.hitOppWall = true;
        }
        return;

      case "net":
        this.clippedNet = true;
        this.lastNetTick = state.tick;
        return;

      case "score": {
        const scorer = this.sideStats(event.scorer);
        const loserSide = opposite(event.scorer);
        const loser = this.sideStats(loserSide);

        scorer.pointsWon += 1;
        loser.pointsLost += 1;

        const crossings = state.rallyCrossings;
        if (crossings > this.longestMatchRally) {
          this.longestMatchRally = crossings;
        }
        if (crossings > scorer.longestRally) scorer.longestRally = crossings;
        if (crossings > loser.longestRally) loser.longestRally = crossings;

        const diffL = state.scores.right - state.scores.left;
        if (diffL > this.maxDeficitLeft) this.maxDeficitLeft = diffL;
        const diffR = state.scores.left - state.scores.right;
        if (diffR > this.maxDeficitRight) this.maxDeficitRight = diffR;

        if (event.reason === "stall") {
          scorer.stallsForced += 1;
          loser.stallsCommitted += 1;
        } else {
          // Floor point.
          if (
            this.serveHitSeen &&
            !this.receiverTouched &&
            event.scorer === this.pointServer
          ) {
            scorer.aces += 1;
            if (this.serveWasPower) scorer.powerAces += 1;
          }
          if (this.hitOppWall) scorer.wallPoints += 1;
          if (this.clippedNet && state.tick - this.lastNetTick <= 95) {
            scorer.netTapePoints += 1;
          }
          if (state.lastSideHit === loserSide) {
            loser.selfOwns += 1;
            if (this.receiverTouched || loserSide !== this.pointServer) {
              loser.shankedSaves += 1;
            }
          } else {
            loser.untouchedDrops += 1;
          }
        }
        return;
      }

      case "matchOver": {
        this.finished = true;
        const rallySec = Math.round(this.rallyTicks * FIXED_DT * 10) / 10;
        this.left.matchesPlayed = 1;
        this.right.matchesPlayed = 1;
        this.left.rallySeconds = rallySec;
        this.right.rallySeconds = rallySec;

        const winSide = event.winner;
        const loseSide = opposite(winSide);
        const winner = this.sideStats(winSide);
        const loser = this.sideStats(loseSide);
        const winScore =
          winSide === "left" ? state.scores.left : state.scores.right;
        const loseScore =
          loseSide === "left" ? state.scores.left : state.scores.right;

        winner.wins = 1;
        winner.currentStreak = 1;
        winner.bestStreak = 1;
        loser.losses = 1;

        if (loseScore === 0) winner.shutouts = 1;
        if (state.winScore > 0 && winScore > state.winScore) {
          winner.deuceWins = 1;
        }
        winner.biggestComeback =
          winSide === "left" ? this.maxDeficitLeft : this.maxDeficitRight;
        return;
      }

      case "floor":
        return;
    }
  }
}
