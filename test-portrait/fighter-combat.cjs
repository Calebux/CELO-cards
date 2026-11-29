// Local-only visual and lifecycle regression. No account, wallet or API writes.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const base = 'http://localhost:3001';
(async()=>{
 const browser = await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
 try {
  const context = await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,reducedMotion:'no-preference',serviceWorkers:'block'});
  const writes=[], errors=[];
  await context.addInitScript(()=>{
   localStorage.setItem('ao-sound',JSON.stringify({muted:true,volume:1}));
   window.clashAudio=[];
   HTMLMediaElement.prototype.play=function(){window.clashAudio.push(this.src);return Promise.resolve();};
  });
  await context.route('**/*',route=>{
   const r=route.request(),u=new URL(r.url());
   if(u.origin!==base)return route.abort();
   if(u.pathname.startsWith('/api/')){if(r.method()!=='GET')writes.push(u.pathname);return route.fulfill({status:503,json:{error:'Offline combat check'}});}
   return route.continue();
  });
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  const scene=page.locator('[data-fighter-exchange]');
  const phase=(index,name)=>page.waitForFunction(({index,name})=>{const el=document.querySelector('[data-fighter-exchange]');return Number(el?.dataset.exchangeIndex)===index&&el?.dataset.phase===name;},{index,name});
  const button=name=>page.getByRole('button',{name,exact:true});
  fs.mkdirSync('/tmp/ao-fighter-combat',{recursive:true});
  await page.goto(base+'/portrait/combat-preview');
  await button('PLAY EXHIBITION →').waitFor();
  for(const [width,height] of [[320,568],[390,844],[430,932]]){
   await page.setViewportSize({width,height});
   assert(await page.evaluate(()=>document.querySelector('main').scrollWidth<=innerWidth));
   const box=await button('PLAY EXHIBITION →').boundingBox();
   assert(box&&box.y>=0&&box.y+box.height<=height,`Play fits at ${width}`);
   await page.screenshot({path:`/tmp/ao-fighter-combat/ready-${width}.png`});
  }
  await page.setViewportSize({width:390,height:844});
  await button('PLAY EXHIBITION →').click();
  const seen=[];
  for(let i=1;i<=5;i++){
   await phase(i,'windup');
   await phase(i,'attack');
   await phase(i,'impact');
   const info=await scene.evaluate(el=>({type:el.querySelector('[data-effect]').dataset.effect,camera:el.dataset.camera,heavy:el.dataset.heavy,
    transform:getComputedStyle(el.querySelector('[data-camera-layer]')).transform,
    transitions:[...el.querySelectorAll('[data-fighter-motion]')].map(m=>getComputedStyle(m).transitionDuration)}));
   seen.push(info);
   assert(info.transitions.every(t=>t==='0s'),'Impact freezes actor transitions');
   if(info.camera==='steady')assert.equal(info.transform,'none','Ordinary cards never zoom');
   await page.waitForTimeout(100);
   await page.screenshot({path:`/tmp/ao-fighter-combat/exchange-${i}.png`});
   await phase(i,'recover');
   if(i<5){await phase(i,'settled');assert(await scene.locator('[data-fighter-motion]').evaluateAll(nodes=>nodes.every(n=>getComputedStyle(n).transform==='none')),'Both fighters return to stance');}
  }
  assert.deepEqual(seen.slice(0,3).map(i=>i.type),['strike','defense','control']);
  assert.equal(seen[4].heavy,'true','Ultimate ending has a heavy hit');
  assert.equal(seen[4].camera,'decisive');
  await phase(5,'knockout');await page.waitForTimeout(730);
  await page.screenshot({path:'/tmp/ao-fighter-combat/knockout-reviewed.png'});
  await button('REPLAY MATCH →').waitFor();
  assert.equal(await scene.locator('[data-action="knockout"]').count(),1);
  assert.equal(await scene.locator('[data-action="victory"]').count(),1);
  assert.deepEqual(await page.evaluate(()=>window.clashAudio),[],'Saved mute suppresses taps and impacts');
  await page.setViewportSize({width:320,height:568});
  await page.screenshot({path:'/tmp/ao-fighter-combat/final-320.png'});
  await page.getByLabel('Reduced motion',{exact:true}).check();
  await button('REPLAY MATCH →').click();
  await button('REPLAY MATCH →').waitFor();
  assert.equal(await scene.getAttribute('data-reduced-motion'),'true');
  assert(await scene.locator('*').evaluateAll(nodes=>nodes.every(n=>getComputedStyle(n).animationName==='none')),'Reduced motion has no animations');
  await page.getByLabel('Reduced motion',{exact:true}).uncheck();
  await button('REPLAY MATCH →').click();await phase(1,'attack');await button('Skip exchange').click();await phase(1,'settled');
  // The fighter experiment is paused and is no longer connected to normal practice.
  assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);
  console.log('PASS: 5-exchange match, three effect styles, impact stop, restrained camera, recovery, knockout, 320/390/430 layout, mute, reduced motion, skip (standalone preview only). No account writes.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
