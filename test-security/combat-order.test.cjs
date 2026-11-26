// Pure combat tests: no environment files, Redis or blockchain connections.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
let seed = 1;
const seededMath = Object.create(Math);
seededMath.random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
const cache = new Map();
function load(name) {
  assert(['gameData', 'combatEngine'].includes(name));
  if (cache.has(name)) return cache.get(name);
  const exports = {}; cache.set(name, exports);
  const source = fs.readFileSync(path.join(__dirname, '../app/lib/', name + '.ts'), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInNewContext(code, { exports, require: id => load(id.replace('./', '')), Math: seededMath });
  return exports;
}
const { CARDS, CHARACTERS } = load('gameData');
const { generateAIOrder, resolveRound, calcEnergyPool } = load('combatEngine');
const playerOrder = CARDS.filter(c => !c.isWild && !c.isPremium).sort((a,b) => a.energyCost - b.energyCost).slice(0,5);

test('Easy always fields five distinct affordable cards across every fighter and 250 random draws', () => {
  for (const fighter of CHARACTERS) {
    for (let initial = 1; initial <= 250; initial++) {
      seed = initial;
      const order = generateAIOrder(fighter, CHARACTERS[0], 0);
      assert.equal(order.length, 5, `${fighter.id}, seed ${initial}: incomplete House order`);
      assert.equal(new Set(order.map(c => c.id)).size, 5);
      assert(order.every(c => !c.isWild));
      assert(order.reduce((sum,c) => sum + c.energyCost, 0) <= calcEnergyPool(fighter));
      assert.equal(resolveRound(playerOrder, order, CHARACTERS[0], fighter).slots.length, 5);
    }
  }
});

test('every fighter pairing resolves five clashes at all four House difficulties', () => {
  for (const player of CHARACTERS) for (const opponent of CHARACTERS) for (const difficulty of [0,1,2,3]) {
    seed = 7;
    const order = generateAIOrder(opponent, player, difficulty, { playerOrder, playerRoundsWon: 1, opponentRoundsWon: 0, roundNumber: 2, previousAiOrderIds: [] });
    assert.equal(order.length, 5, `${player.id} vs ${opponent.id}, difficulty ${difficulty}`);
    const result = resolveRound(playerOrder, order, player, opponent);
    assert.equal(result.slots.length, 5);
    assert(Number.isFinite(result.totalPlayerKnock));
    assert(Number.isFinite(result.totalOpponentKnock));
  }
});
