// All external RPC, identity, voting and wallet operations are fixtures. No live votes.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { encodeFunctionResult, decodeFunctionData, multicall3Abi, toFunctionSelector } = require('viem');
const fs = require('node:fs'), vm = require('node:vm'), ts = require('typescript'), assert = require('node:assert/strict');
const flow = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync('app/lib/flowstate.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports:flow,require});
const { FLOW_ABI, FLOW_COUNCIL, ACTION_ORDER_RECIPIENT: TARGET } = flow;
const A='0x1111111111111111111111111111111111111111', B='0x2222222222222222222222222222222222222222', OTHER='0x3333333333333333333333333333333333333333';
const HASH='0x'+'a'.repeat(64), ZERO='0x'+'0'.repeat(40), BASE='http://localhost:3001';
const word=v=>'0x'+BigInt(v).toString(16).padStart(64,'0');
(async()=>{
 const browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
 try {
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  const state={verified:false,power:0n,other:4n,own:0n,balance:10n**18n,receipt:'success',metadata:true,posts:[],sent:[],requests:[],tx:null};
  const errors=[];
  await context.exposeBinding('recordVote',(_,tx)=>{state.sent.push(tx);state.tx=tx;});
  await context.addInitScript(({A,HASH})=>{
   localStorage.setItem('ao-sound',JSON.stringify({muted:true,volume:.5}));
   const listeners={};
   const wallet=window.testWallet={address:A,connected:sessionStorage.getItem('flow-connected')==='1',chain:sessionStorage.getItem('flow-chain')||'0x1',empty:false,reject:false,calls:[]};
   const emit=(event,payload)=>(listeners[event]||[]).forEach(fn=>fn(payload));
   window.changeFlowAccount=address=>{wallet.address=address;emit('accountsChanged',[address]);};
   window.ethereum={isMetaMask:true,on:(event,fn)=>{(listeners[event]||=[]).push(fn);},removeListener:(event,fn)=>{listeners[event]=(listeners[event]||[]).filter(x=>x!==fn);},request:async({method,params})=>{
    wallet.calls.push({method,params});
    if(method==='eth_requestAccounts'){wallet.connected=true;sessionStorage.setItem('flow-connected','1');return wallet.empty?[]:[wallet.address];}
    if(method==='eth_accounts')return wallet.connected?[wallet.address]:[];
    if(method==='eth_chainId')return wallet.chain;
    if(method==='wallet_switchEthereumChain'){wallet.chain=params[0].chainId;sessionStorage.setItem('flow-chain',wallet.chain);emit('chainChanged',wallet.chain);return null;}
    if(method==='personal_sign'){if(wallet.reject)throw Object.assign(new Error('User rejected the request'),{code:4001});return '0x'+'1'.repeat(130);}
    if(method==='eth_sendTransaction'){if(wallet.reject)throw Object.assign(new Error('User rejected the request'),{code:4001});await window.recordVote(params[0]);return HASH;}
    if(method==='wallet_getCapabilities')return{};
    if(method==='wallet_requestPermissions')return[{parentCapability:'eth_accounts'}];
    if(method==='wallet_revokePermissions')return null;
    if(method==='eth_estimateGas')return '0x186a0';
    if(method==='eth_getBalance')return '0xde0b6b3a7640000';
    if(method==='eth_gasPrice')return '0x3b9aca00';
    if(method==='eth_getTransactionCount')return '0x0';
    throw Error('Unexpected wallet method '+method);
   }};
  },{A,HASH});
  const read=(data,target)=>{
   if(target?.toLowerCase()===FLOW_COUNCIL){
    const decoded=decodeFunctionData({abi:FLOW_ABI,data});let result;
    if(decoded.functionName==='getVoter')result={account:state.power?A:ZERO,votingPower:state.power,votes:[]};
    if(decoded.functionName==='getVotes')result=[{recipient:OTHER,amount:state.other},...(state.own?[{recipient:TARGET,amount:state.own}]:[])];
    if(decoded.functionName==='getRecipient')result={account:TARGET,votes:100n};
    if(decoded.functionName==='maxVotingSpread')result=0;
    if(decoded.functionName==='vote')return '0x';
    return encodeFunctionResult({abi:FLOW_ABI,functionName:decoded.functionName,result});
   }
   if(data.startsWith(toFunctionSelector('getWhitelistedRoot(address)')))return word(state.verified?A:0);
   if(data.startsWith(toFunctionSelector('getEthBalance(address)')))return word(state.balance);
   return word(0);
  };
  const rpc=request=>{
   const {method,params=[]}=request;
   if(method==='eth_chainId')return '0xa4ec';
   if(method==='eth_blockNumber')return '0x100';
   if(method==='eth_getBalance')return word(state.balance);
   if(method==='eth_estimateGas')return '0x186a0';
   if(method==='eth_gasPrice')return '0x3b9aca00';
   if(method==='eth_getCode')return '0x';
   if(method==='eth_getTransactionByHash')return {hash:HASH,blockHash:'0x'+'b'.repeat(64),blockNumber:'0x100',transactionIndex:'0x0',from:state.tx?.from||A,to:FLOW_COUNCIL,nonce:'0x0',gas:'0x186a0',gasPrice:'0x3b9aca00',value:'0x0',input:state.tx?.data||'0x',chainId:'0xa4ec',type:'0x0',v:'0x1',r:'0x1',s:'0x1'};
   if(method==='eth_getTransactionReceipt'){
    if(state.receipt==='pending')return null;
    if(state.receipt==='success'&&state.tx)state.own=decodeFunctionData({abi:FLOW_ABI,data:state.tx.data}).args[0][0].amount;
    return {transactionHash:HASH,transactionIndex:'0x0',blockHash:'0x'+'b'.repeat(64),blockNumber:'0x100',from:A,to:FLOW_COUNCIL,cumulativeGasUsed:'0x186a0',gasUsed:'0x186a0',effectiveGasPrice:'0x3b9aca00',logs:[],logsBloom:'0x'+'0'.repeat(512),status:state.receipt==='success'?'0x1':'0x0',type:'0x2'};
   }
   if(method==='eth_call'){
    try{const decoded=decodeFunctionData({abi:multicall3Abi,data:params[0].data});return encodeFunctionResult({abi:multicall3Abi,functionName:'aggregate3',result:decoded.args[0].map(call=>({success:true,returnData:read(call.callData,call.target)}))});}
    catch{return read(params[0].data,params[0].to);}
   }
   throw Error('Unexpected RPC '+method);
  };
  await context.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url());
   if(url.origin!==BASE){let data;try{data=req.postDataJSON();}catch{}if(data&&(data.method||Array.isArray(data))){const result=item=>({id:item.id,jsonrpc:'2.0',result:rpc(item)});return route.fulfill({json:Array.isArray(data)?data.map(result):result(data)});}return route.abort();}
   if(!url.pathname.startsWith('/api/'))return route.continue();
   state.requests.push(url.pathname);
   if(url.pathname==='/api/username'&&req.method()==='GET')return route.fulfill({json:{username:'FlowTester'}});
   if(url.pathname==='/api/flowstate'){
    if(req.method()==='POST'){state.posts.push(req.postDataJSON());state.power=10n;return route.fulfill({json:{ok:true}});}
    return state.metadata?route.fulfill({json:{communityVotes:10,recipients:[{address:TARGET,name:'ACTION-ORDER'},{address:OTHER,name:'Another project'}]}}):route.fulfill({status:503,json:{error:'Flowstate unavailable. Retry.'}});
   }
   if(url.pathname==='/api/black-market/purchase')return route.fulfill({json:{ready:false,owned:[]}});
   if(url.pathname==='/api/card-progress')return route.fulfill({json:{snapshot:{attunedCardIds:[],cardPerformance:{}}}});
   return route.fulfill({status:503,json:{error:'Offline test'}});
  });
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  const button=name=>page.getByRole('button',{name,exact:true});
  const input=()=>page.getByLabel('VOTES FOR ACTION ORDER',{exact:true});
  fs.mkdirSync('/tmp/ao-flowstate',{recursive:true});
  await page.goto(BASE+'/support');
  await page.evaluate(()=>{window.testWallet.empty=true;});await button('Connect a browser wallet').click();
  await page.getByRole('alert').filter({hasText:'did not return an account'}).waitFor();
  assert.equal(state.posts.length,0);assert.equal(state.sent.length,0);
  await page.evaluate(()=>{window.testWallet.empty=false;});await button('Connect a browser wallet').click();
  await page.getByRole('heading',{name:'VERIFY YOUR GOODDOLLAR IDENTITY'}).waitFor();
  assert.equal(state.posts.length,0);assert.equal(state.sent.length,0);
  state.verified=true;await button('Refresh status').click();await button('Activate voting rights').waitFor();
  await page.evaluate(()=>{window.testWallet.reject=true;});await button('Activate voting rights').click();await page.getByRole('status').filter({hasText:'Cancelled.'}).waitFor();assert.equal(state.posts.length,0);
  await page.evaluate(()=>{window.testWallet.reject=false;});await button('Activate voting rights').click();await input().waitFor();
  assert.equal(state.posts.length,1);assert.equal(state.posts[0].address.toLowerCase(),A);assert.equal(state.sent.length,0);
  const signed=await page.evaluate(()=>window.testWallet.calls.filter(x=>x.method==='personal_sign').at(-1));
  const message=Buffer.from(signed.params[0].slice(2),'hex').toString();assert(message.includes(FLOW_COUNCIL));assert(message.includes(A));assert(message.includes('Chain: 42220'));
  await input().fill('7');await button('Review my vote').click();await page.getByRole('alert').filter({hasText:'between 1 and 6'}).waitFor();
  await input().fill('03');state.balance=0n;await button('Review my vote').click();await page.getByRole('alert').filter({hasText:'little CELO'}).waitFor();assert.equal(state.sent.length,0);
  state.balance=10n**18n;await button('Review my vote').click();await button('Confirm 3 votes').waitFor();
  await page.screenshot({path:'/tmp/ao-flowstate/review-mobile.png',fullPage:true});
  await page.evaluate(()=>{window.testWallet.reject=true;});await button('Confirm 3 votes').click();await page.getByRole('status').filter({hasText:'Cancelled.'}).waitFor();assert.equal(state.sent.length,0);
  await page.evaluate(()=>{window.testWallet.reject=false;});await button('Confirm 3 votes').click();await page.getByRole('heading',{name:'YOUR SUPPORT IS ONCHAIN.'}).waitFor();
  assert.equal(state.sent.length,1);const cast=decodeFunctionData({abi:FLOW_ABI,data:state.sent[0].data});assert.equal(cast.functionName,'vote');assert.equal(cast.args[0].length,1);assert.equal(cast.args[0][0].recipient.toLowerCase(),TARGET);assert.equal(cast.args[0][0].amount,3n);assert.equal(state.other,4n);
  await page.screenshot({path:'/tmp/ao-flowstate/confirmed.png',fullPage:true});
  await page.reload();await page.getByRole('heading',{name:'You’ve already voted for Action Order'}).waitFor();
  await page.getByText('3 votes currently allocated from this wallet.',{exact:false}).waitFor();
  assert.equal(await input().count(),0,'Existing voters see acknowledgement before an optional update');assert.equal(state.sent.length,1);
  await page.screenshot({path:'/tmp/ao-flowstate/already-voted-mobile.png',fullPage:true});
  await button('Update my vote').click();await input().fill('4');await button('Review my vote').click();await button('Confirm 4 votes').waitFor();
  state.other=5n;await button('Confirm 4 votes').click();await page.getByRole('alert').filter({hasText:'changed'}).waitFor();assert.equal(state.sent.length,1,'Stale ballot is never submitted');
  await input().fill('4');await button('Review my vote').click();await button('Confirm 4 votes').waitFor();
  state.receipt='pending';await button('Confirm 4 votes').click();await page.getByRole('heading',{name:'YOUR VOTE IS ON ITS WAY.'}).waitFor();
  await page.reload();await button('Check submitted vote').waitFor();assert.equal(state.sent.length,2);
  state.receipt='success';await button('Check submitted vote').click();await page.getByRole('heading',{name:'YOUR SUPPORT IS ONCHAIN.'}).waitFor();assert.equal(state.sent.length,2,'Receipt recovery never resends');
  await page.reload();await button('Update my vote').click();await input().fill('5');await button('Review my vote').click();await button('Confirm 5 votes').waitFor();
  await page.evaluate(B=>window.changeFlowAccount(B),B);await page.locator('p').filter({hasText:B}).first().waitFor();assert.equal(await button('Confirm 5 votes').count(),0);assert.equal(state.sent.length,2);
  // A mined revert never becomes a successful vote.
  await button('Update my vote').click();await input().fill('5');await button('Review my vote').click();await button('Confirm 5 votes').waitFor();
  state.receipt='reverted';await button('Confirm 5 votes').click();await page.getByRole('alert').filter({hasText:'reverted'}).waitFor();assert.equal(await page.getByRole('heading',{name:'YOUR SUPPORT IS ONCHAIN.'}).count(),0);
  state.receipt='success';
  for(const [width,height] of [[320,568],[390,844],[1440,900]]){
   await page.setViewportSize({width,height});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'No horizontal overflow');await page.screenshot({path:`/tmp/ao-flowstate/support-${width}.png`,fullPage:true});
  }
  assert.deepEqual(errors,[]);
  await page.setViewportSize({width:1440,height:900});await page.goto(BASE+'/');
  const desktopLink=page.getByRole('link',{name:'SUPPORT / VOTE',exact:true});await desktopLink.waitFor();
  const supportBox=await desktopLink.boundingBox();const profileBox=await page.getByRole('link',{name:'PROFILE',exact:true}).boundingBox();assert(supportBox&&profileBox&&supportBox.y>=profileBox.y+profileBox.height,'Desktop support link does not overlap Profile');
  await page.screenshot({path:'/tmp/ao-flowstate/home-desktop.png'});
  await desktopLink.click();await page.getByRole('heading',{name:'YOUR VOTE. YOUR WALLET.'}).waitFor();
  await page.goto(BASE+'/portrait');await page.getByRole('link',{name:/SUPPORT ACTION ORDER/}).waitFor();
  const mp=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,userAgent:'MiniPay test',serviceWorkers:'block'});let mpFlow=0,mpExternal=0;
  await mp.addInitScript(()=>{window.ethereum={isMiniPay:true,request:async()=>[],on:()=>{},removeListener:()=>{}};});
  await mp.route('**/*',route=>{const url=new URL(route.request().url());if(url.origin!==BASE){mpExternal++;return route.abort();}if(url.pathname==='/api/flowstate')mpFlow++;if(url.pathname.startsWith('/api/'))return route.fulfill({status:503,json:{error:'Offline'}});return route.continue();});
  const m=await mp.newPage();await m.goto(BASE+'/support');await m.getByRole('heading',{name:'RETURN TO YOUR ARENA'}).waitFor();assert.equal(mpFlow,0);assert.equal(mpExternal,0,'MiniPay does not load a web wallet');
  await m.goto(BASE+'/portrait');await m.getByRole('heading',{name:'ENTER THE ARENA'}).waitFor();assert.equal(await m.getByRole('link',{name:/SUPPORT ACTION ORDER/}).count(),0);assert.equal(mpFlow,0);
  console.log('PASS: empty-account retry without refresh, verification gate, claim signature/cancel, budget/fee checks, review/cancel/confirm, pinned recipient, preserved votes, stale review, pending reload/recovery, existing-vote acknowledgement and optional update, wallet change, 320/390/1440 layouts, portrait entry, MiniPay exclusion. All transactions mocked.');
 } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
