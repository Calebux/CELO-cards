import type { Metadata } from "next";
import { headers } from "next/headers";
import { GLOBAL_CSS } from "./lib/globalCss";
import { GameAudio } from "./components/GameAudio";
// Material Icons moved to globals.css as self-hosted @font-face with font-display:swap
// (was: package import that loaded all 5 variants with font-display:block — render-blocking)

export const metadata: Metadata = {
  title: {
    default: "Action Order — On-Chain Card Fighting Game on Celo",
    template: "%s | Action Order",
  },
  description: "Action Order is an on-chain card fighting game built on Celo. Pick your fighter, arrange your cards, and battle for real rewards in ranked matches and tournaments.",
  keywords: ["action order", "celo", "card game", "fighting game", "web3", "blockchain", "gooddollar", "on-chain game"],
  manifest: "/manifest.json",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Action Order",
  },
  openGraph: {
    title: "Action Order — On-Chain Card Fighting Game",
    description: "Pick your fighter, arrange your cards, and battle for real rewards on Celo.",
    type: "website",
  },
};

export const viewport = {
  width: "device-width",
  initialScale: 1,
  // Prevent browser UI from shrinking the viewport when keyboard opens
  interactiveWidget: "resizes-content",
};

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const requestHeaders = await headers();
  const ua = requestHeaders.get("user-agent") ?? "";
  const isMiniPayUA = /MiniPay/i.test(ua);

  return (
    <html lang="en" suppressHydrationWarning data-minipay={isMiniPayUA ? "1" : undefined}>
      <head>
        {/* Intercept window.electronAPI so wallet extensions that look for
            Electron APIs don't throw and crash the React tree.
            We use defineProperty so the setter fires even after the
            extension overwrites window.electronAPI post-load. */}
        <script dangerouslySetInnerHTML={{ __html: `(function(){
  var _noop=function(){return Promise.resolve('0.0.0');};
  var _val=window.electronAPI||{};
  if(!_val.getAppVersion)_val.getAppVersion=_noop;
  Object.defineProperty(window,'electronAPI',{
    configurable:true,
    get:function(){return _val;},
    set:function(v){if(v&&!v.getAppVersion)v.getAppVersion=_noop;_val=v||{};}
  });
})();` }} />
        {/* Phones on the web get the upright mobile version at /portrait instead
            of the rotated desktop game. Only from the landing page, before
            first paint so the sideways game never flashes. Query string and
            hash are kept (referral links). Never in MiniPay. ?full=1 opts a
            browser out for good. */}
        {!isMiniPayUA && <script dangerouslySetInnerHTML={{ __html: `(function(){
  try{
    if(location.pathname!=='/')return;
    if(/[?&]full=1/.test(location.search)){localStorage.setItem('ao:full-site','1');return;}
    if(localStorage.getItem('ao:full-site')==='1')return;
    if(localStorage.getItem('ao:minipay')==='1'||sessionStorage.getItem('ao:minipay')==='1')return;
    if(window.ethereum&&window.ethereum.isMiniPay)return;
    var phone=window.matchMedia('(pointer: coarse)').matches&&Math.min(screen.width,screen.height)<600;
    if(phone)location.replace('/portrait'+location.search+location.hash);
  }catch(e){}
})();` }} />}
        {/* Compute viewport scale before first paint so the 1440×823 design
            is visually in position immediately — eliminates the LCP delay
            caused by the React useEffect running after JS parses (~3s mobile) */}
        <script dangerouslySetInnerHTML={{ __html: `(function(){
  try{
    var w=window.innerWidth,h=window.innerHeight,dw=1440,dh=823;
    var s,tx,ty,tr;
    if(h>w){
      s=Math.min(w/dh,h/dw);tx=w/2+(dh*s)/2;ty=h/2-(dw*s)/2;
      tr='translate('+tx+'px,'+ty+'px) rotate(90deg) scale('+s+')';
    }else{
      s=Math.min(w/dw,h/dh);tx=(w-dw*s)/2;ty=(h-dh*s)/2;
      tr='translate('+tx+'px,'+ty+'px) scale('+s+')';
    }
    document.documentElement.style.setProperty('--ao-tr',tr);
  }catch(e){}
})();` }} />
        {/* Service Worker — cache static assets for fast repeat visits */}
        <script dangerouslySetInnerHTML={{ __html: `if('serviceWorker' in navigator){if(/^(localhost|127\\.0\\.0\\.1|\\[::1\\])$/.test(location.hostname)){navigator.serviceWorker.getRegistrations().then(function(r){r.forEach(function(x){x.unregister();});});if(window.caches){caches.keys().then(function(k){k.forEach(function(n){caches.delete(n);});});}}else{navigator.serviceWorker.register('/sw.js',{scope:'/'}).catch(function(){});}}` }} />
        {/* LCP hero — tell the browser to fetch it before layout parses */}
        <link rel="preload" href="/new-assets/landing-hero.webp" as="image" type="image/webp" fetchPriority="high" />
        {/* Material Icons font — preload so it starts alongside HTML, not after CSS parses */}
        <link rel="preload" href="/material-icons.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
        <style dangerouslySetInnerHTML={{ __html: GLOBAL_CSS }} />
        {/* Warm up Alchemy RPC connection before wagmi makes its first call */}
        <link rel="dns-prefetch" href="https://celo-mainnet.g.alchemy.com" />
        {/* Returning from a mobile OAuth redirect, the page is rebuilt from
            nothing and the app cannot know who the user is until the Web3Auth
            SDK has loaded AND talked to these hosts. Opening the connections in
            the head means the DNS + TLS handshakes are already done by the time
            init() fires, instead of being serialised in front of it. Costs
            nothing for visitors who never sign in. */}
        <link rel="preconnect" href="https://auth.web3auth.io" crossOrigin="anonymous" />
        <link rel="preconnect" href="https://session.web3auth.io" crossOrigin="anonymous" />
        <link rel="dns-prefetch" href="https://api.web3auth.io" />
        <meta name="talentapp:project_verification" content="c7c221089ad6010ee547afb4beee250212ece55e86edb87f06f96fe73b256fa266df345aaee0c47506d8113e41f681c48f3c3603e08952907365b0a3cacf85f1" />
      </head>
      <body style={{ fontFamily: "var(--font-space-grotesk), sans-serif" }}>
        <GameAudio />
        {children}
      </body>
    </html>
  );
}
