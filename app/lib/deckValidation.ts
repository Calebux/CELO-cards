import { CARDS, type Character } from "./gameData";
import { calcEnergyPool } from "./combatEngine";

export function deckViolation(ids: unknown, character: Character): string | null {
  if (!Array.isArray(ids) || ids.length !== 5 || ids.some(id => typeof id !== "string")) {
    return "Choose exactly five cards";
  }
  if (new Set(ids).size !== 5) return "Choose five different cards";
  const cards = ids.map(id => CARDS.find(card => card.id === id));
  if (cards.some(card => !card)) return "Unknown card";
  if (cards.reduce((sum, card) => sum + card!.energyCost, 0) > calcEnergyPool(character)) {
    return "Deck exceeds this character's energy budget";
  }
  return null;
}
