const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript');
const api={};vm.runInNewContext(ts.transpileModule(fs.readFileSync('app/portrait/fighterExchange.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{exports:api});
const result={playerCard:{type:'strike'},opponentCard:{type:'control'},winner:'player',playerKnock:7,opponentKnock:1};
test('ordinary and tied moves keep a steady camera even if a tied slot reports critical flags',()=>{
 assert.equal(api.describeExchange(result).decisive,false);
 assert.equal(api.describeExchange(result).heavy,false);
 const tie=api.describeExchange({...result,winner:'draw',playerKnock:24,opponentKnock:24,isCrit:true});
 assert.equal(tie.draw,true);assert.equal(tie.heavy,false);assert.equal(tie.decisive,false);
});
test('defense wins brace the actual defender and repel the attacking opponent',()=>{
 const block=api.describeExchange({...result,playerCard:{type:'defense'},opponentCard:{type:'strike'}});
 assert.equal(block.blocked,true);assert.equal(block.attacker,'opponent');assert.equal(block.winner,'player');assert.equal(block.decisive,false);
 const reverse=api.describeExchange({...result,winner:'opponent',opponentCard:{type:'defense'}});
 assert.equal(reverse.attacker,'player');assert.equal(reverse.winner,'opponent');
});
test('heavy reactions are separate from decisive zooms and do not alter score data',()=>{
 const critical={...result,isCrit:true}, before=JSON.stringify(critical);
 assert.equal(api.describeExchange(critical).heavy,true);assert.equal(api.describeExchange(critical).decisive,false);
 assert.equal(api.describeExchange({...result,playerKnock:24,opponentKnock:0}).decisive,true);
 assert.equal(JSON.stringify(critical),before);
});
