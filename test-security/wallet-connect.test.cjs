const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript');
const core=require('@wagmi/core');
const {celo}=require('viem/chains');
const A='0x1111111111111111111111111111111111111111';
const output={};
vm.runInNewContext(ts.transpileModule(fs.readFileSync('app/lib/connectWallet.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports:output,require,Error,setTimeout,clearTimeout});
const {connectWallet}=output;
function fixture(){
 let calls=0,fail=false,gate=Promise.resolve(),accounts=[A],logouts=0;
 const factory=id=>core.createConnector(()=>({id,name:id,type:'mock',
   async connect(){calls++;await gate;if(fail)throw Object.assign(new Error('User rejected'),{code:4001});return {accounts,chainId:celo.id};},
   async getAccounts(){return accounts;},async getChainId(){return celo.id;},async getProvider(){return {};},async isAuthorized(){return true;},async disconnect(){logouts++;},onAccountsChanged(){},onChainChanged(){},onDisconnect(){}
 }));
 const config=core.createConfig({chains:[celo],connectors:[factory('social'),factory('injected')],storage:null,ssr:true,multiInjectedProviderDiscovery:false,transports:{[celo.id]:core.http('http://unused.invalid')}});
 return {config,connector:config.connectors[0],other:config.connectors[1],calls:()=>calls,logouts:()=>logouts,setAccounts:v=>{accounts=v;},setFail:v=>{fail=v;},hold:()=>{let release;gate=new Promise(r=>{release=r;});return release;}};
}
test('already-connected wagmi connector is reused without reconnecting or logging out',async()=>{
 const f=fixture();await core.connect(f.config,{connector:f.connector});
 await assert.rejects(core.connect(f.config,{connector:f.connector}),{name:'ConnectorAlreadyConnectedError'});
 await connectWallet(f.config,f.connector,celo.id);assert.equal(f.calls(),1);assert.equal(core.getAccount(f.config).address,A);
});
test('simultaneous session recovery and taps share one connection',async()=>{
 const f=fixture(),release=f.hold();
 const first=connectWallet(f.config,f.connector,celo.id,{resume:true});
 const second=connectWallet(f.config,f.connector,celo.id);assert.equal(first,second);
 await Promise.resolve();assert.equal(f.calls(),1);release();await Promise.all([first,second]);assert.equal(f.calls(),1);
});
test('waits for wagmi reconnect before reusing the restored wallet',async()=>{
 const f=fixture(),release=f.hold();
 const restoring=core.reconnect(f.config,{connectors:[f.connector]});
 const tap=connectWallet(f.config,f.connector,celo.id);release();await Promise.all([restoring,tap]);assert.equal(f.calls(),1);assert.equal(core.getAccount(f.config).status,'connected');
});
test('background recovery does not replace another wallet selected during restore',async()=>{
 const f=fixture(),release=f.hold();
 const selected=core.connect(f.config,{connector:f.other});
 const resume=connectWallet(f.config,f.connector,celo.id,{resume:true});release();await Promise.all([selected,resume]);assert.equal(f.calls(),1);assert.equal(core.getAccount(f.config).connector.uid,f.other.uid);
});
test('cancellation remains an error and a later deliberate retry can connect',async()=>{
 const f=fixture();f.setFail(true);await assert.rejects(connectWallet(f.config,f.connector,celo.id),{code:4001});assert.equal(core.getAccount(f.config).status,'disconnected');
 f.setFail(false);await connectWallet(f.config,f.connector,celo.id);assert.equal(f.calls(),2);assert.equal(core.getAccount(f.config).status,'connected');
});
test('stale current connector is repaired without logout or another page refresh',async()=>{
 const f=fixture();f.config.setState(s=>({...s,current:f.connector.uid,status:'disconnected'}));
 await connectWallet(f.config,f.connector,celo.id);assert.equal(f.calls(),1);assert.equal(core.getAccount(f.config).address,A);assert.equal(f.logouts(),0);
});
test('a connected marker without accounts recovers from the provider, preserving other connections',async()=>{
 const f=fixture();await core.connect(f.config,{connector:f.other});const other=f.config.state.connections.get(f.other.uid);
 f.config.setState(s=>({...s,current:f.connector.uid,status:'connected',connections:new Map(s.connections).set(f.connector.uid,{connector:f.connector,accounts:[],chainId:celo.id})}));
 await connectWallet(f.config,f.connector,celo.id,{resume:true});assert.equal(core.getAccount(f.config).address,A);assert.equal(f.calls(),2);assert.equal(f.config.state.connections.get(f.other.uid),other);assert.equal(f.logouts(),0);
});
test('empty account response cannot poison the next sign-in with a connected marker',async()=>{
 const f=fixture();f.setAccounts([]);
 await assert.rejects(connectWallet(f.config,f.connector,celo.id),/did not return an account/);
 assert.equal(f.config.state.current,null);assert.equal(core.getAccount(f.config).status,'disconnected');
 f.setAccounts([A]);await connectWallet(f.config,f.connector,celo.id);assert.equal(core.getAccount(f.config).address,A);assert.equal(f.calls(),2);assert.equal(f.logouts(),0);
});

const resume={};
vm.runInNewContext(ts.transpileModule(fs.readFileSync('app/lib/web3authResume.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports:resume,require,Error,setTimeout,clearTimeout});
test('Web3Auth waits for accounts after the restored provider becomes available',async()=>{
 let reads=0,sleeps=0;
 const accounts=await resume.waitForWeb3AuthAccounts(async()=>++reads<3?[]:[A],{attempts:4,sleep:async()=>{sleeps++;}});
 assert.equal(accounts[0],A);assert.equal(reads,3);assert.equal(sleeps,2);
});
test('Web3Auth cannot report success for permanently empty or invalid accounts',async()=>{
 for(const value of [[],null,['invalid-address']]){
  let reads=0;await assert.rejects(resume.waitForWeb3AuthAccounts(async()=>{reads++;return value;},{attempts:3,sleep:async()=>{}}),/did not return an account/);assert.equal(reads,3);
 }
});
test('Web3Auth provider errors remain visible and do not cause another login request',async()=>{
 let reads=0;const failure=new Error('Provider unavailable');
 await assert.rejects(resume.waitForWeb3AuthAccounts(async()=>{reads++;throw failure;},{sleep:async()=>{}}),error=>error===failure);assert.equal(reads,1);
});
