import type { SlotResult } from "../lib/combatEngine";

export type FighterSide = "player" | "opponent";
export type ExchangePhase = "idle" | "windup" | "attack" | "impact" | "reaction" | "recover" | "knockout" | "settled";
export const EXCHANGE_IMPACT = 880;
export const EXCHANGE_DURATION = 2300;
export const KNOCKOUT_DURATION = 3300;

// Presentation consumes resolved results. It never rolls damage or changes a
// winner, and the final match verdict is separate from the last card's winner.
export function describeExchange(result: SlotResult) {
  const winner: FighterSide = result.winner === "opponent" ? "opponent" : "player";
  const loser: FighterSide = winner === "player" ? "opponent" : "player";
  const card = winner === "player" ? result.playerCard : result.opponentCard;
  const draw = result.winner === "draw";
  const blocked = !draw && card.type === "defense";
  const knock = Math.max(result.playerKnock, result.opponentKnock);
  const margin = Math.abs(result.playerKnock - result.opponentKnock);
  const heavy = !draw && !blocked && (!!result.isCrit || !!result.isOpponentCrit || knock >= 12);
  const decisive = heavy && knock >= 18 && margin >= 12;
  return { winner, loser, draw, blocked, heavy, decisive, type: card.type, attacker: blocked ? loser : winner };
}
