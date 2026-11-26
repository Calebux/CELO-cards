# Mobile web portrait study

Run `npm run dev:portrait` and open `http://localhost:3001/portrait`. On desktop, the study appears in a phone-sized frame; on mobile, it fills the viewport upright.

Portrait now connects the existing wallet, game, reward, progression and trading services. It starts at Home and retains the existing illustrated style, centered turning card popups and cinematic clashes. Practice remains a separate offline first-to-two mode. Live House and multiplayer matches are first to three and animate server results. Every new round begins with five empty slots.

The hub includes Profile, Cards, Black Market, saved history, leaderboards, settings, real room discovery/joining, a five-opponent House Event, trading, Season Pass, Rewards, Arena Progress and web referrals. Local and hosted review environments deliberately disable backend writes; the full integrations are exercised with mocked services in browser tests and isolated Redis in API tests.

## Account and commerce integration

- Shared web wallet configuration with the existing landing and app providers: Web3Auth, injected wallet, Celo chain and RPC fallback. Browser storage is explicitly connected (the previous config used Wagmi’s no-op default), with SSR hydration and session restoration.
- WalletSync retains account-session authentication, restores username/card progress, and ignores stale username responses after an account switch.
- Portrait account panels display G$/CELO balances, GoodDollar identity status and the existing redirect-based VerifyButton. Linked-wallet verification reads the whitelisted root, matching the live app.
- Web Home and Profile expose daily G$ entitlement and claiming using the existing UBIScheme contract/ABI and verification flow. States cover sign-in, verification/linking, read failure/retry, available amount, submitted/confirmed/reverted claims and already claimed. Requests stay with the account provider across tab navigation, and transaction state is scoped to its submitting wallet. The claim action stays disabled on isolated previews; mocked browser tests exercise submission without moving funds. MiniPay performs no UBI reads and renders no claim panel. This is the player's UBI claim, not an automatic treasury login reward.
- Names save through the authenticated username API, with validation, server errors and no optimistic success.
- Premium ownership is queried per wallet; collection and practice loadout only expose premium cards returned by the server. Account switches and ownership changes remove unavailable cards from the sequence.
- History and leaderboard use the existing server APIs. Recent history summaries describe the API’s 50-record limit rather than claiming lifetime totals.
- G$ uses the existing ERC-20 transfer; CELO uses native value transfer. Both use the existing treasury and shared catalogue price conversions. Desktop/MiniPay checkout and server validation now import the same conversion helpers.
- A purchase unlocks only after server verification. Pending hashes are saved per wallet/card, so confirmation retries and reload recovery do not send another payment. Concurrent taps and reopening a checkout during payment cannot submit another transfer.
- Checkout checks backend availability before opening the wallet; fulfillment fails closed without configured persistence. Service failures invalidate cached readiness. The existing receipt ledger still rejects reuse across products.

## Local environment

`npm run dev:portrait` loads public configuration (including the Web3Auth client ID) and blanks private environment values before starting Next. Production Redis, treasury keys and sponsorship are disabled. Therefore actual purchases, profile saves and online records are unavailable on this isolated server; the UI explains this. Sign-in and read-only chain queries use the real public services. Do not run the general environment-loaded unit suite against production credentials.

The browser integration tests mock wallet, RPC and API traffic and never move funds. There is no test wallet or bypass connector shipped in the application. To exercise real backend writes, use a separately configured staging backend, not the isolated preview launcher.

## Design decisions

- Reuse Action Order's actual illustrated landing and arena backgrounds, glowing blue borders, angular translucent controls, uppercase typography, fighter art, and full card faces. No new visual identity.
- Kenji, Riven and Zane use transparent WebP cutouts in the portrait roster, so selection and opponent art show the arena through their silhouettes. Original shared-game assets remain intact. Asset paths and built-in imagegen extraction prompts are recorded in `docs/portrait-fighter-assets.json`.
- Give each screen one primary action in a persistent bottom bar.
- Keep the five-card sequence and remaining energy visible while browsing the card library.
- Make reordering explicit through Earlier/Later buttons. Dragging is not required.
- Card details open in a centered native dialog that expands from the tapped card, with larger artwork and a sticky close control. Respect reduced-motion preferences; keep checkout scrollable on short screens. Order confirmation and help retain their sheets. All dialogs contain keyboard focus and support Escape dismissal.
- Stack opponent, clash, and player vertically. Show knock dealt rather than implying an HP mechanic the game does not have.
- Each clash runs a 2.4-second entrance, collision, impact and resolution. The engine's winning card stays and grows to 1.25×; the losing card falls away. Draws retain both cards. Scores update after resolution, not before impact.
- Auto-play holds the resolved card for 1.6 seconds before the next clash. Pause stops advancement; Skip Animation resolves the current clash immediately. The existing clash sound is optional. Respect both OS reduced-motion preferences and the local Reduced Effects setting.
- Retain normal text sizing and scrolling; do not rotate or scale a desktop canvas.

## Boundaries

- The route is available in development, isolated review deployments (`VERCEL_ENV=preview`, `PORTRAIT_REVIEW_ONLY=1`), or through the separate opt-in rollout flag `PORTRAIT_ENABLED=1`. The review flag cannot enable production.
- The portrait route supports MiniPay through a separate connector provider with automatic connection. It does not mount web sign-in controls or perform GoodDollar/native-balance reads in MiniPay.
- The preview uses a dedicated portrait provider wrapper with shared web connectors and WalletSync, excluding landscape-only overlays. Account/commerce actions use existing security checks; the practice engine never writes rewards or live match results.
- Existing landing, desktop, MiniPay, and live game routes retain their layouts apart from removing the retired agent links and campaign wording. The production site keeps its current layout while `PORTRAIT_ENABLED` is unset. Enabling it redirects phone/MiniPay hub entry points to portrait and preserves referral, OAuth and room query parameters. Desktop and ongoing legacy gameplay routes stay on their current paths. Review isolation always overrides the rollout flag. The isolated review deployment redirects its homepage and other game entry points to /portrait.
- The development indicator is disabled in `next.config.ts` so it cannot cover the preview's bottom controls.

## Review

Start at the homepage, choose Create Match → VS House → Select Fighter. Try switching fighters, editing and removing cards, filling the sequence within the energy budget, using the once-per-match ultimate, watching/pausing/skipping clashes, and adapting the sequence between rounds. Finish a match, return home, and inspect Profile → Match History. Sign-in uses an outlined, 44px-tall header button; the duplicate homepage panel is removed. Once connected, the header shows the player name and selected fighter avatar, opening Profile. Guest checkout prompts for sign-in where needed; profile exposes verification and account controls; premium-card details expose currency selection and checkout. Hub navigation uses hash URLs with browser Back support.

Check 320×568, 360×640, 390×844, and 430×932 portrait sizes, plus a desktop preview. Pay particular attention to card readability, access to the library on short screens, the clarity of round scores, and thumb reach. Physical iOS Safari and Android Chrome testing is still needed before integration.

## Verification

- `npx tsc --noEmit --incremental false` and `git diff --check` pass.
- `npm run test:security`: 24 offline tests pass, including temporary Redis/Lua, account-bound auth, receipt replay protection and unavailable-storage checkout rejection. No `.env.local` is loaded.
- `test-portrait/browser.cjs` (`npm run test:portrait`) tests the real portrait UI with an injected mock wallet and intercepted RPC/API traffic. It covers sign-in/restoration/sign-out, authenticated name submission, identity status and verification cancellation, both payment currencies, cancellation, duplicate taps, delayed receipt/reload recovery, receipt conflicts, inventory refresh, wallet separation, backend failure and responsive layouts. Set `PLAYWRIGHT_MODULE` to an installed Playwright module and optionally `CHROME_PATH` to Chrome. Local artifacts: `/tmp/knock-portrait-integration`.
- `npm run test:portrait -- --claims` checks daily claim discovery on Home/Profile, guest sign-in, verification/linking, on-chain entitlement, 320/390 layouts, cancellation, repeated taps, navigation during the wallet request, receipt success/revert, claimed-state reload, RPC failure/recovery, isolated-preview disabling and wallet changes. All wallet/RPC/API calls are mocked.
- Existing full gameplay/browser regression passes: homepage, all hub screens, card selection, full match/history, clash winner/loser animation, score settlement, catalogue, lobby validation, Back navigation, viewport overflow. The old temporary script’s MiniPay-exclusion expectation is superseded by the repository MiniPay test. Guest practice only makes the checkout-readiness query; it does not mutate player data. Scripts and artifacts: `/tmp/knock-portrait-v2`.
- The real Web3Auth SDK opens its Google/social/email/wallet login screen on localhost. No personal sign-in or face verification was completed by automation. Actual OAuth return on physical iOS/Android and real payment settlement still require device/staging acceptance testing.

The phone preview was verified at `http://192.168.0.101:3001/portrait` on the current Wi-Fi network. If the computer’s LAN address changes, restart `npm run dev:portrait` so Next.js refreshes its allowed development origin. The LAN HTTP check covers layout and combat; external OAuth and face verification need separate device testing on a suitable secure origin.

Card-popup checks passed at 320×568, 390×844 and 1440×1000: source-position animation, viewport centering, keyboard focus/restoration, Escape and backdrop dismissal, reduced motion, and scrollable premium checkout. Screenshots: `/tmp/knock-portrait-v2/popup-*.png`.


## Season Pass and agent retirement

Season Pass replaces My Agents in the portrait home menu with a gold-accented arena ticket. Profile and match selection also expose pass access. The pass screen uses existing fighter art and explains the shared two-match live allowance across Ranked and VS House; practice is free. Status comes from the wallet-specific season-pass API and is refreshed every 30 seconds. Guests and unavailable services never display a fabricated balance of free matches. Expiry, exhausted allowance, load errors, account switches and sign-out are handled explicitly.

The existing pass checkout supports an opt-in upright portrait layout, stacked plans, keyboard focus containment/restoration and reduced motion. It reuses the existing G$/CELO purchase routes and live G$ price reads. Portrait purchases recheck storage readiness before opening the wallet. Isolated localhost has no purchase backend: actual purchases stay unavailable. Mocked browser coverage includes pass discovery, free allowance/exhaustion, active status, CELO activation, cancellation, account separation, unavailable status and 320/390-pixel checkout layouts. Real payment acceptance still needs staging/device testing.

Players with confirmed inactive passes now enter checkout immediately when opening Season Pass. Guests see sign-in above the artwork; active pass holders retain the overview. Compact plan rows and a payment footer outside the scrolling content keep payment visible at 320×568 and larger phone sizes, including MiniPay. Closing checkout preserves the overview and restores focus; reopening or reloading can resume an existing receipt without another payment. Error messages remain beside the payment action. Opening checkout alone does not initiate a transaction.

The game no longer links to or renders agent deployment screens; `/agents` redirects home. Agent play, leaderboard, list, status and control endpoints return HTTP 410. The House start/resolve APIs reject legacy agent-key requests and registered agent wallets; human session authentication, premium gating and pass admission apply to every remaining player. Historical agent registries, reward exclusions and related server helpers remain so old automated wallets cannot become eligible for human prizes. No external hosting account or production deployment was changed.

The offline security suite now has 24 passing tests, including retired endpoints, rejected agent keys/wallets and successful human admission. Browser tests use intercepted API/RPC responses and a mock wallet; no funds move.


## Opponent reveal and manual loadouts

Create Match → select fighter → Meet your opponent → Build your order now introduces the actual House rival before card selection. The versus screen uses the existing arena/character art, shows the rival’s passive and taunt, and waits for the player to continue. Its brief entrance animation respects OS and in-game reduced effects. A compact rival/passive reminder remains on the loadout screen.

Every new match and round starts with five empty slots. Reviewing the rival preserves cards the player has already chosen for the current round; changing fighter clears the old sequence. The review/lock action requires five legal cards within the fighter’s energy budget.

`PLAYWRIGHT_MODULE=<installed-playwright-path> npm run test:portrait -- --gameplay` passes: reveal/passive content, 320/390/430/1440 layouts, reachable continuation, focus, both reduced-motion settings, empty initial hand, manual card selection, Back navigation, fighter changes, combat resolution, empty next-round hands and new-match reset. Practice makes no API writes. Screenshots: `/tmp/knock-portrait-gameplay`.


## Homepage wallet HUD and MiniPay portrait integration

Connected web players see compact G$ and CELO balances beneath the header. MiniPay players see their highest-balance supported stablecoin; Profile shows USDT, USDC and USDm separately. Tapping a balance opens Profile. Guests see no fabricated balances. Amounts use integer formatting, truncate instead of rounding up, distinguish tiny nonzero amounts, and refresh every 30 seconds. Failed reads display a dash instead of cached funds.

The portrait provider selects Web3Auth/browser wallet or MiniPay before mounting the account controller. MiniPay connects automatically, omits sign-in/sign-out and GoodDollar verification, and uses stablecoin prices in market and pass screens. Card payments reuse the existing treasury, price conversion and legacy transaction overrides; USDC/USDT use six decimals and USDm uses eighteen. The live landing/app MiniPay layouts remain unchanged.

Season Pass now saves the submitted hash, wallet, plan and currency before server confirmation. Reopening or reloading exposes confirmation of that receipt; selectors are locked and retries do not transfer again. An in-memory guard also blocks reopening checkout while a wallet prompt is outstanding. Polling is sequential, times out individual requests, and stops on unmount/account change. Receipt conflicts retain the original payment for support. The portrait pass page can reopen saved payments even when checkout readiness is unavailable. Browser storage must work before a new payment starts.

Additional checks:

- `npm run test:portrait -- --minipay`: automatic connection, preferred balance, token decimals, three card payment currencies, cancellation, duplicate taps, pass activation, 320/360/390 layouts, and absence of web sign-in/GoodDollar/native-balance requests. RPC, wallet and API traffic is mocked; no funds move.
- Web browser coverage includes homepage balances and navigation; Season Pass close/reopen during the wallet request, reload recovery, receipt conflicts, original metadata, wallet separation, and no second transfer.
- `npm run test:portrait -- --gameplay` still verifies cinematic practice, opponent reveal, empty hands and round transitions.

## Completed feature integration

- **Live House:** authenticated start/resolve, difficulty selection, premium gating, first-to-three rounds, server scores, ultimate use and card progress. Expected-round requests replay the accepted response after a lost connection; a changed order cannot replace it. Completed House matches also enter saved history.
- **Upper Chamber:** five rotating opponents ending in a mirror match, Boss AI for the final two fights, rematches, and server-verified completion rewards. Hard completion bonuses use existing clean/retried-run rules. Current cash-pause wording comes from shared configuration. When enabled for web, an optional MatchRegistry action records the match on Celo with a persisted receipt; MiniPay omits it.
- **Ranked/private:** live discovery, typed room codes, character registration, private visibility, lobby polling, sponsored entry and optional explicit web CELO entry. Both entries must be confirmed before card selection. Self-paid entry reserves access and checks pending sponsorship before opening the wallet. Submitted entry hashes survive reload and retries reuse them. Orders are immutable once locked, cannot skip rounds, and the ten most recent resolved rounds remain recoverable after the opponent advances. Wager and tournament escrow modes remain disabled/legacy; portrait does not enable them.
- **Recovery:** saved matches and pending card orders are scoped to the submitting wallet. Home offers Resume; switching wallets clears the active presentation. House recovery reads the accepted server round before asking for any retry. Multiplayer polls saved server state. Save & return home keeps a match; End match explicitly forfeits multiplayer.
- **Rewards:** Home/Profile daily G$ remain available on web. Rewards adds the daily bounty board, selectable prior prize day, eligible bounty and House claims, and explicit welcome/login reward controls. Eligibility and amounts are server-owned. Claims support authenticated sessions without requiring `personal_sign` in MiniPay. MiniPay prizes use USDT and expose no GoodDollar or web bonus controls. House completion skips GoodDollar identity reads in MiniPay and retains manual review for any cash reward.
- **Progression:** daily check-in, saved achievements, per-card XP/tier, two-card attunement, forge requirements and saved collectible badges. Forge validates server-earned stats and ownership; it is not an on-chain NFT mint. Concurrent check-ins and forge records cannot duplicate their outcome.
- **Trading:** owned-card offers/gifts addressed to player names, review before sending, polling inbox/outbox, accept/decline/cancel, and ownership refresh. Server ownership checks remain atomic.
- **Discovery:** Rewards, Progress and referrals live in Profile. Home focuses on entering the arena, daily G$ claims and core navigation, without the getting-started checklist. Season Pass remains visible on all Create modes and can lead back into live play.

`npm run test:portrait -- --features` exercises these paths with deterministic services: payout currency, repeated taps, check-in, achievements, attunement, forge, trade lifecycle, responsive pages, House lost-response recovery, full first-to-three matches, five-opponent event, entry-receipt retry, multiplayer resolution and account isolation. `--features --minipay` repeats applicable flows with the MiniPay connector; no real transfers occur. Screenshots are in `/tmp/knock-portrait-integration/features-*.png`.

## Release acceptance still required

The local launcher and hosted review contain no production Redis or treasury credentials. Physical iOS/Android OAuth return, GoodDollar verification return, real payment receipt confirmation and physical MiniPay wallet behavior remain external acceptance checks. On 18 November the owner explicitly authorized production rollout and testing there; see the production release below. Existing sponsorship remains governed by its backend enable flag, budget and receipt checks; portrait does not turn it on.

## Hosted portrait review — 18 November 2026

- Vercel deployment: `dpl_EqyhYkh23FiuLUDGDkJ4T6k7C9xJ`, target `preview`.
- URL: https://knock-order-minipay-hdcvo8yvh-calebuxs-projects.vercel.app/portrait (Vercel authentication applies unless opened with the separately supplied seven-day share link).
- Black Market uses the original red/black palette, tinted arena background, red title, controls and card popup, scoped to the market screen. The portrait catalogue retains its card artwork, type colours, filters and existing checkout.
- Updated review includes the completed feature integrations above, transparent fighter art and existing cinematic practice. Profile exposes Rewards, Progress and trading/referral paths; Home omits the getting-started checklist and Rewards/Progress tiles. Live data and all mutations remain disabled in this isolated environment; connected-flow screenshots and browser tests use deterministic fixtures.
- `dev/prepare-portrait-deploy.mjs` copies only application inputs into a temporary upload folder, excluding environment files, ops exports/scripts, Git history and local drafts. Its Vercel config omits cron jobs.
- Runtime and build overrides blank the inherited Redis, treasury, Telegram, Celoscan and base-URL settings; sponsorship is disabled. `PORTRAIT_REVIEW_ONLY=1` is supplied at build and runtime.
- `proxy.ts` blocks all API methods with HTTP 503 and `PORTRAIT_REVIEW_ONLY`, redirects game pages to the portrait preview, and permits its assets. This boundary is inactive on production and ordinary localhost.
- The release build and TypeScript completed successfully. Existing dependency warnings remain for optional Web3Auth `permissionless/ox` imports and viem dynamic imports; actual OAuth return and physical MiniPay behavior remain unverified.
- `node --test test-portrait/deployment.cjs` verifies the request boundary and production isolation without loading environment files.
- The hosted gameplay regression verifies share-link access, homepage redirect, disabled payment/cron APIs, opponent reveal, manual loadout, cinematic resolution, reduced motion, and 320/390/430/1440 layouts. Set `PORTRAIT_BASE_URL` and optionally `PORTRAIT_SHARE_URL`, then run `npm run test:portrait -- --gameplay` with an installed Playwright module. Screenshots are in `/tmp/knock-portrait-deployed`.
- `test-portrait/deployed-minipay.cjs` checks the hosted MiniPay variant with a synthetic wallet and blocked external RPC traffic. It never sends funds or performs physical-device acceptance.

The isolated review workflow did not change production aliases or project-wide protection settings, and did not write live game/player data.

## Production portrait rollout — 18 November 2026

- Initial portrait production deployment: `dpl_9jmcjc4SyUXpZMN3tqVzemgSpZD5` (`knock-order-minipay-9y7l18je8-calebuxs-projects.vercel.app`) on https://www.actionorder.xyz; superseded by the Season Pass update below.
- `PORTRAIT_ENABLED=1` is saved in the project's Production environment and supplied at build/runtime. `PORTRAIT_REVIEW_ONLY=0` is supplied for this deployment. Mobile web and MiniPay hub routes enter portrait; desktop keeps the existing layout.
- Packaged with `node dev/prepare-portrait-deploy.mjs --production`. This copies application inputs only and preserves the existing welcome-sweep cron. The production target inherits its existing credentials and service flags; no preview credential-blanking overrides were used.
- Built with `--prod --skip-domain`, then promoted after the build and TypeScript succeeded. The existing optional Web3Auth/viem dependency warnings remain. The stats route also logged static-generation bailouts for its live no-store reads and was emitted as a dynamic route.
- Public-site checks passed: phone redirects and join query preservation, desktop homepage HTTP 200, live storage readiness HTTP 200, Home/Profile navigation, original red market and card popup, 320/390/430 layout fit, Season Pass discovery, practice rival reveal and empty loadout. Browser MiniPay detection rendered the expected interface without web-only sign-in/GoodDollar controls. These checks made no account/payment writes and did not exercise a physical wallet.
- Screenshots: `/tmp/action-order-production/`. Account login return, actual verification, payments, authenticated live matches and claims still require the owner's production acceptance pass.
- Real Web3Auth initialization and its production sign-in modal were visually verified: Google/social, Continue with Email and wallet choices rendered without browser exceptions. The initial email-input locator timed out because the current SDK first presents a Continue with Email button; this was a check assumption, not an observed login failure. No credentials were submitted and OAuth completion was not tested.
- Previous production deployment retained for rollback: `dpl_BERajJxbFCHV6Upom1bi6w3QReKA` (`knock-order-minipay-bidhr0a5x-calebuxs-projects.vercel.app`). To revert the release: `vercel rollback dpl_BERajJxbFCHV6Upom1bi6w3QReKA --yes --scope calebuxs-projects`. Set the project's production `PORTRAIT_ENABLED` to `0` before a subsequent rebuild if keeping portrait disabled; changing that environment variable alone does not replace an already built deployment.

## Production Season Pass checkout update — 18 November 2026

- Deployment: `dpl_ArarepsY3427gN4Hr8JxPU9MnhQn` (`knock-order-minipay-aenu0xoch-calebuxs-projects.vercel.app`), promoted to https://www.actionorder.xyz after a successful production build.
- Players without an active pass go straight to plan selection; the payment action and payment errors stay outside the scrolling content. Guest sign-in appears before the artwork. The existing payment and receipt recovery logic is retained.
- TypeScript, diff checks, web purchase/recovery regression and MiniPay purchase regression passed using mocked payments. Direct entry, dismissal/focus restoration, receipt recovery after reload, and payment visibility at 320×568/390×844 are covered. No real transfers were made.
- The deployed page passed the same direct-entry/layout check using a simulated inactive wallet and intercepted account APIs. A separate real GET confirmed live checkout storage readiness. Screenshots: `/tmp/action-order-production/pass-direct-320.png` and `pass-direct-390.png`.
- Immediate rollback target: `dpl_9jmcjc4SyUXpZMN3tqVzemgSpZD5`; command: `vercel rollback dpl_9jmcjc4SyUXpZMN3tqVzemgSpZD5 --yes --scope calebuxs-projects`. This restores the preceding portrait release while retaining portrait rollout.

## Mobile match setup and tap audio — 19 November 2026

- VS House, Ranked and Private Match open an animated, centered native dialog. House difficulty, pass access and live-entry status are inside the panel; Select Fighter or Sign In stays in its fixed footer. House also offers free practice. Opening a mode never starts a match or a payment. All three mode tiles fit above navigation at 320×568.
- Dialogs trap focus, close with Escape or the backdrop, restore focus to the chosen mode and respect both Reduced Effects and the system motion preference. Closing setup before sign-in or Season Pass navigation avoids trapping those overlays underneath the native dialog.
- Portrait buttons reuse the existing menu-click asset. Game Sound controls taps and clashes; its preference persists in the existing `ao-sound` storage. Scrolling and disabled controls are silent. Portrait audio deliberately avoids the legacy sound manager's landscape-orientation side effect.
- TypeScript and diff checks passed. `npm run test:portrait -- --interactions` checks 320/390 layouts, fixed actions, audio calls, mute persistence, reduced motion and focus restoration. Audio playback is instrumented; physical-device speaker output remains a device check. `--gameplay`, `--features` and `--features --minipay` passed with intercepted services and no real transfers.
- Local screenshots: `/tmp/knock-portrait-interactions/`.
- Published to https://www.actionorder.xyz as `dpl_B3v13Kj3uWxRjjBrXmNZvTs4JZL2` (`knock-order-minipay-jph65wygw-calebuxs-projects.vercel.app`). Production build and TypeScript passed before promotion. Existing optional dependency warnings remained; the stats page also reported an Etherscan free-API quota limit while reading metrics.
- The deployed interaction suite passed at 320×568 and 390×844 with account requests intercepted. A separate real read-only checkout readiness request returned `{ "ready": true }`. No wallet payments or account writes were performed by the checks.
- Rollback target: `dpl_ArarepsY3427gN4Hr8JxPU9MnhQn`; command: `vercel rollback dpl_ArarepsY3427gN4Hr8JxPU9MnhQn --yes --scope calebuxs-projects`.

## Prompt-free gameplay — 19 November 2026

The owner explicitly requested removal of the extra wallet confirmation from MiniPay and web gameplay. Match entry now silently obtains a separate `ao_gameplay` HttpOnly, Secure-in-production, SameSite=Strict cookie. House start/resolution, multiplayer registration/actions and ranked entry accept this gameplay session. The client never calls a signing method or sends a zero-token transaction to establish it. Existing wallet login and actual payment confirmations remain.

Game sessions are lower-trust than wallet-verified sessions: the address is self-reported. They cannot authorize card transfers, profile edits or reward claims. New match slots are bound to a hash of the browser session, preventing another silent session from taking control or reading its hidden cards even if it supplies the same address. Active House state and previously verified slots remain protected; changing accounts cannot inherit the previous account's match. Admission limits, pass checks, deck validation, round locks and payment receipt verification remain server-owned.

This deliberately restores address-based gameplay access. It does not prove ownership of the wallet used for new-game eligibility or score attribution; a crafted client can claim an address for a new game. Removing that limitation would require a trusted wallet identity proof. A browser that loses its session cookie cannot resume an existing session-bound match without verified wallet ownership. No client MiniPay flag is treated as authentication.

TypeScript, diff checks and 27 isolated Redis/backend regressions passed. Web and simulated MiniPay feature suites exercise the initial 401, silent connection, match creation, rounds, reload recovery, private entry and account changes, asserting zero wallet-proof requests, signing calls or transactions throughout those game flows. Real payments and physical-device acceptance are not performed by these suites.

Publishing was initially paused before promotion when the owner requested a different button sound. The complete release was subsequently authorized and published on 19 November; see the deployment record below.

### Original arcade tap

`public/portrait/sounds/arcade-tap.wav` replaces the reused menu-click MP3 in portrait. It is an original 90 ms single A5 (880 Hz) sine note, a smooth attack/release and no external samples. The mono 44.1 kHz PCM asset is 7,982 bytes, with peak amplitude 0.62 and playback gain 0.5. Existing mute/volume preferences and clash sound behavior are preserved. Regenerate using `node dev/create-portrait-tap.mjs`; this also writes a four-tap listening preview to `/tmp/action-order-tap-preview.wav`.


### Fighter selection and matchup audio

Portrait now plays an original soft 96 BPM electronic instrumental during fighter selection and the opponent reveal. The announcer says “Choose your fighter”, announces changed fighter selections, and schedules the actual player name, “versus”, and opponent name on the reveal. Music ducks beneath speech and fades before card selection. Rapid roster changes, navigation, hidden tabs, unmounting and muting cancel pending narration. All audio shares the saved Game Sound preference and volume; no arena audio starts before a user gesture. Audio failures never block gameplay.

`dev/create-arena-music.mjs` synthesizes the original ten-second backing loop without external samples. Seven packaged `voice-*.mp3` clips use the generated StableVoice Archer / Chatterbox voice (job `cmwnaq2ng000008l9kdtatvr6`, 19 November 2026). Generation plus temporary output hosting cost $0.025; playback makes no paid or external voice-service requests. The source text was “Choose your fighter. ... Kaira! ... Kenji! ... Riven! ... Zane! ... Elara! ... Versus!”; local transcription checked all seven trimmed clips. Clips are normalized to -16 LUFS, limited to -2 dBTP, encoded mono 44.1 kHz / 96 kbps with short edge fades. `public/portrait/sounds/announcer-source.json` records source and trim boundaries.

TypeScript and diff checks passed. `test-portrait/audio.cjs` exercises actual Chromium asset decoding and Web Audio scheduling, all five names, ordered versus playback, delayed-load cancellation after changing fighters, stopping queued speech/music on advancing, mute, and no autoplay. The existing mobile interaction suite checks tap/mute persistence and controls. Headless checks do not assess perceived sound quality or physical MiniPay/iOS playback. Listening previews: `/tmp/action-order-tap-preview.wav` and `/tmp/action-order-matchup-preview.wav`. Local review: http://localhost:3001/portrait (Play → VS House → Free Practice). This audio was subsequently deployed with the release below.


### Audio and prompt-free gameplay production release — 19 November 2026

- Published to https://www.actionorder.xyz as `dpl_E9GJUhLLp5DGtGeogit97QGwZcvU` (`https://knock-order-minipay-odoprm44m-calebuxs-projects.vercel.app`). Vercel inspect confirmed the public domain points to this Ready production deployment.
- Fresh package: `/var/folders/n5/f296n3k90bz9l8thh_7hzfqh0000gn/T/action-order-production-uMuEac`. Production build and TypeScript passed before promotion; the package retains the cron and existing production configuration, with `PORTRAIT_ENABLED=1` and `PORTRAIT_REVIEW_ONLY=0` at build and runtime.
- Includes the one-note tap, all five fighter name clips and dynamic versus announcements, original electronic backing track, and the previously tested silent gameplay session for web and MiniPay. Actual payment confirmations and protected account actions keep their existing authorization.
- All nine deployed WAV/MP3 files returned HTTP 200 and matched local SHA-256 hashes. The real read-only checkout readiness endpoint returned HTTP 200 with `{ "ready": true }`.
- Local audio and mobile interaction checks passed before release, alongside the prior 27 isolated backend regressions and web/simulated-MiniPay feature suites. Remote browser checks did not complete: the initial audio assertion needed to await the larger music asset independently of speech, and feature runs timed out during reload. Subsequent diagnostic runs reached Vercel Security Checkpoint, “Failed to verify your browser / Code 21”, with no app JavaScript errors or failed app assets. Do not report the deployed flow suites as passed. No Vercel security settings were changed. Physical-device listening, actual wallet flows and payments remain owner acceptance checks.
- Existing optional Web3Auth/viem dependency warnings and the Etherscan stats free-API quota warning remained during the build; they did not prevent deployment.
- Rollback target: `dpl_B3v13Kj3uWxRjjBrXmNZvTs4JZL2`. Command: `vercel rollback dpl_B3v13Kj3uWxRjjBrXmNZvTs4JZL2 --yes --scope calebuxs-projects`.


### MiniPay locked-order crash — 19 November 2026 (deployed)

Production logs for `dpl_E9GJUhLLp5DGtGeogit97QGwZcvU` identified a POST `/api/match/vshouse/resolve` exception at 10:45:54: `Cannot read properties of undefined (reading isWild)`. Easy House card selection greedily spent its energy budget and sometimes returned four cards; the five-slot combat resolver then crashed. The portrait request helper exposed a JSON parsing error because the failed response had no JSON body. The generation bug was present in the existing combat engine; the pre-release checks did not cover this random draw.

Easy selection now reserves the cheapest remaining completion cost before accepting each card, preserving its weaker card pool, unique cards and energy budget while filling all five slots. House resolution catches unexpected failures and returns a JSON retry error. The portrait client converts empty/malformed responses to a readable retry message. Pending order and match recovery behavior are preserved; no wallet signing step was added.

Validation: the new deterministic combat regression failed on Kaira, seed 9 with four cards before the fix, then passed 250 draws per fighter (1,250 hands), plus all 25 pairings at four difficulties (100 rounds). Four combat/response tests, TypeScript and diff checks passed. All 28 isolated backend tests passed, including injected House-generation failure returning JSON, unchanged round state, successful retry, identical replay and exactly one free-match admission.


Hotfix deployed and promoted as `dpl_Eu975LxSaKx3isg4jpFzpN9nAhXk` (`https://knock-order-minipay-qxkdsoah2-calebuxs-projects.vercel.app`); Vercel inspect confirmed https://www.actionorder.xyz serves this Ready release. Fresh production package: `/var/folders/n5/f296n3k90bz9l8thh_7hzfqh0000gn/T/action-order-production-XjsOh7`. Production build and TypeScript passed with the existing dependency/stats warnings.

A real production HTTP check used a fresh test wallet and match `AO-SMOKE-c575c4e4`: silent game session, Easy House start, first-round resolve with five complete clashes, identical replay on retry, and saved state at round 2 all passed. No payment, sponsorship, completed match, reward or existing player data was involved. This verifies the deployed server; it is not a physical MiniPay UI test. The user can refresh MiniPay, resume the saved match and use Check / Retry Locked Order. Immediate rollback target is `dpl_E9GJUhLLp5DGtGeogit97QGwZcvU`, which retains the known Easy-order bug.


### Fighter combat milestone — paused after review

Review at http://localhost:3001/portrait/combat-preview → Play Exhibition. This is a complete one-round, five-exchange exhibition using legal fixed loadouts and the actual combat resolver, with Kaira's ultimate on the last move. It makes no account/API writes. The preview route returns 404 outside development. Following user review, the experiment is disconnected from ordinary practice. All normal matches retain the existing card clash; only the separate development preview contains the fighter experiment. No deployment was performed for this milestone.

`FighterClash.tsx` and `fighter-clash.module.css` animate the existing transparent fighter artwork in the existing empty rooftop arena (`new addition/new_loadout_bg.webp`). This is cutout animation, not new skeletal rigs or hand-drawn attack frames. The reusable component takes both fighters, the authoritative slot result and an optional final match victor. It never modifies damage, scores, card order or server state. The last card winner and final match winner are deliberately separate so a match verdict cannot misrepresent the fifth card's outcome.

Timing: idle → windup at 280 ms → forward attack at 600 ms → impact at 880 ms → reaction after a 65 ms contact hold (120 ms for heavy hits) → return at 1510 ms → completion at 2300 ms. Match-ending exchanges add a separate knockout verdict and complete at 3300 ms. Strike uses warm sparks and a slash; Defense braces behind a cyan shield and repels the attacker; Control casts violet energy pulses. Heavy hits get a brief two-pixel camera shake. Ordinary moves keep a steady camera; only high-margin decisive hits and knockout verdicts zoom. The winning card gains modest emphasis while the losing card dims, with readable card names and authoritative knock values retained.

Skip and reduced-motion settings settle once, cancel timers/audio and preserve result progression. Sound changes do not restart an exchange; impacts respect the shared saved volume/mute. CSS transitions and transforms keep the scene lightweight. The former normal-practice integration and its special compact layout have been removed.

Validation: TypeScript and diff checks passed; three pure presentation regressions cover ordinary/drawn/critical moves, both block orientations, restrained zoom and unchanged result data. `PLAYWRIGHT_MODULE=... node test-portrait/fighter-combat.cjs` checks the full exhibition, Strike/Defense/Control, impact holds, return to stance, knockout, 320/390/430 layouts, saved mute, reduced motion, skip with no account writes. The former normal-practice assertions were removed when the experiment was paused. Screenshots are in `/tmp/ao-fighter-combat/`. The animation structure accepts other fighters, but their art positioning and movements are deliberately awaiting the next milestone after the two-fighter review.


### Interactive learning arena — local review

The homepage’s “Learn the art of the order” tile and existing portrait help entry points now open `PortraitLearn`, a full-screen training dialog on mobile and a centred arena on wider screens. The original blue/navy palette, card artwork, angular buttons and shared tap sound remain in use. No deployment has been performed. Open http://localhost:3001/portrait and choose the learning tile.

Three chapters teach by doing: counter all three card types with animated card turns and feedback; compare same-type priority and discover Evasion’s exception; then build five unique cards inside Kaira’s real energy budget. Cards can be removed and appended to change their order. The training round uses `resolveRound` with Kaira, Riven and a legal fixed rival order, including actual effects, passives, critical hits and combos. Existing `PortraitClash` plays each result with explicit next-clash and skip controls. The final score explains that total knock determines the round, followed by replay and free-practice entry. Help opened during a match returns to that match instead of offering a reset.

The first exercises teach type advantage, not guaranteed damage; they explicitly introduce exceptions. Evasion’s explanation comes from `resolveSlot`. Training has no account/session/wallet API calls, spends no currency and awards no points. Native modal semantics, an explicit keyboard focus loop, Escape dismissal, focus restoration, status announcements, reduced motion and a fixed action footer are included. At 320×568, the first counter’s choices fit above the footer; longer lessons scroll within the dialog.

Validation: `PLAYWRIGHT_MODULE=... node test-portrait/learn.cjs` passed incorrect-answer/retry paths, all five challenges, deck removal/reordering, over-budget rejection, five-card capacity, all five real clashes, completion/replay, free-practice entry and restored card clashes, opening/closing help during a match, keyboard focus, Escape/return focus, reduced motion and four viewport sizes (320×568, 390×844, 430×932, 1024×768). All API requests were mocked; the tutorial issued no API writes and no browser errors. Screenshots were reviewed in `/tmp/ao-learn/`. This validates the local portrait web UI, not a physical MiniPay device.

Final local TypeScript (`npx tsc --noEmit --incremental false`) and diff checks passed.


### Flowstate community voting — local review

Open http://localhost:3001/support. Desktop homepage navigation and web portrait home/profile now expose the voting entry; the legacy web profile also links to it. MiniPay hides these entries and rejects the direct support route before loading the web wallet provider. This feature has not been deployed.

The integration targets Celo chain 42220, GoodBuilders Season 5 council `0x889e0aadaa3f8b28a794ef70da147827c620a590`, and Action Order recipient `0x3b3e5efe7a6e26bd97c3aa5498056b39889b361d`. Flowstate's public metadata, eligibility implementation and council contract were inspected on 19 November 2026. Read-only live calls confirmed the recipient and current council settings; the local metadata endpoint successfully returned the public council data. Sources: https://github.com/flow-state-coop/platform and https://github.com/flow-state-coop/flow-council.

Players use the existing Web3Auth or injected wallet connection. GoodDollar verification checks the wallet's whitelisted identity root. A separate, explicit activation button signs Flowstate's council-, chain-, wallet- and timestamp-bound claim message. The server validates that proof and relays it only to the fixed Flowstate eligibility endpoint. It has no signing key, treasury credential or general-purpose forwarding destination. An identity already registered through another wallet must use that wallet. The relay currently supports standard 65-byte EOA signatures, including the existing Web3Auth wallet; contract-wallet proofs should use Flowstate's own interface.

After activation, players choose an allocation and review its before/after amount and estimated CELO network fee before confirming a transaction. The ballot sends only the pinned Action Order recipient and preserves other project allocations. Fresh reads validate voting power, recipient status, verification, remaining allocation and spread limits; changes between review and confirmation require another review. A vote is optional and does not guarantee a bounty. No automatic voting, purchase requirement, fee sponsorship or gameplay signature was added. The vote requires CELO in the player's wallet for gas.

Pending transaction hashes are stored per wallet and council and can be checked after reload without resubmission. Success requires a successful receipt and matching sender, council, zero value, recipient and reviewed amount; reverted or unrelated replacement transactions cannot display a confirmed vote. Mobile brings review and confirmation into view together. Entry and return links use full document navigation because the installed Web3Auth SDK captures its OAuth redirect pathname at initialization; this initializes it on `/support` while retaining shared persisted wallet state.

Validation: six isolated `node --test test-security/flowstate.test.cjs` tests passed, covering allocation rules, claim text, stale snapshots, signed relay validation, upstream failures, metadata validation and receipt matching. `PLAYWRIGHT_MODULE=... node test-portrait/flowstate.cjs` passed verification gating, signature cancellation/activation, budget and insufficient-fee checks, review/cancel/confirm, normalized amounts, preservation of other allocations, stale review rejection, pending reload/recovery, wallet changes, reverted transactions, desktop homepage navigation, portrait entry, MiniPay exclusion and 320/390/1440 layouts. All browser signatures, transactions and service calls were mocked; no live eligibility claim or vote was submitted. Screenshots were reviewed in `/tmp/ao-flowstate/`. TypeScript and diff checks passed. A real player completing Web3Auth sign-in, eligibility activation and an approved mainnet vote remains an acceptance check; physical mobile devices were not tested.

Returning voters now see “You’ve already voted for Action Order”, their current onchain allocation, and a thank-you message. The allocation form stays hidden until they choose “Update my vote”; the Vote step is complete only when a current allocation exists. This recognizes votes cast on Flowstate with the same wallet and council, without relying on local transaction history. Reload/update browser checks cover this state and ensure no transaction is sent merely by returning to the page.

### Community voting and learning production release — 19 November 2026

Published and promoted to https://www.actionorder.xyz as `dpl_FkS8XcMwd9A4ScPB58TQ7SPvwVzm` (`https://knock-order-minipay-90ipk4cq6-calebuxs-projects.vercel.app`). Vercel inspect confirmed the public domain serves this Ready production deployment. Fresh application-only package: `/var/folders/n5/f296n3k90bz9l8thh_7hzfqh0000gn/T/action-order-production-s48Chi`. Build and TypeScript passed before promotion with the existing dependency and dynamic stats warnings; production portrait flags and scheduled jobs were retained.

Includes the web/mobile Flowstate support page, existing-vote acknowledgement and optional update, and the previously reviewed interactive learning arena. MiniPay remains excluded from voting. The paused fighter combat experiment remains development-only and disconnected from normal matches.

Live read-only checks passed: `/api/flowstate` returned the current council's 12 recipients including Action Order and 10 community votes. Production Chromium opened `/support` at mobile and desktop sizes with the sign-in panel, no horizontal overflow and no JavaScript errors. Simulated MiniPay displayed the return-to-arena guard. Screenshots: `/tmp/ao-support-live-{mobile,desktop,minipay}.png`. Local mocked voting checks covered the existing allocation acknowledgement and update, signature cancellation, eligibility, fees, stale ballots, receipt validation and recovery before release. No real user sign-in, eligibility claim or vote was submitted during deployment; the owner is testing those with their own wallet.

Rollback target: `dpl_Eu975LxSaKx3isg4jpFzpN9nAhXk`. Command: `vercel rollback dpl_Eu975LxSaKx3isg4jpFzpN9nAhXk --yes --scope calebuxs-projects`.

### Support button spacing — deployed 19 November 2026

Added a dedicated support-link style with 12px block margins on portrait home and profile. Production build/TypeScript passed and release `dpl_6thsyKXBF38rBCDsBZsiSLph76Z6` (`https://knock-order-minipay-hs9y7lfmx-calebuxs-projects.vercel.app`) was promoted to actionorder.xyz. Fresh package: `/var/folders/n5/f296n3k90bz9l8thh_7hzfqh0000gn/T/action-order-production-dzvEJu`. Local and live mobile browser checks at 320px and 390px measured a 12px homepage gap and 14px profile gap above the link, with no horizontal overflow. The live check used an Android mobile user agent to select the site's portrait view. Screenshots: `/tmp/ao-support-live-spacing-{home,profile}-{320,390}.png`. Rollback target: `dpl_FkS8XcMwd9A4ScPB58TQ7SPvwVzm`.

### Duplicate wallet connection recovery — 19 November 2026

Investigating the reported `ConnectorAlreadyConnectedError` identified competing Web3Auth recovery and sign-in paths: recovery held the render's old connection state across asynchronous authorization, and web sign-in handlers unconditionally called wagmi connect. The installed wagmi implementation throws this error when the requested connector is already current. The exact affected user's tap sequence has not been observed.

`connectWallet` shares an in-flight attempt per config/connector, waits for wagmi restoration, and reuses a live connection. Background recovery checks live state and preserves a different wallet selected during restoration. Portrait/support, desktop homepage, web wallet controls and Web3Auth recovery use the helper. MiniPay auto-connection and gameplay signing behavior were not changed. Cancellation and stale/unverified connection state remain errors; the fix does not clear wallet storage or log users out.

Six isolated tests against the installed real wagmi core passed: reproduction of the original duplicate error, live-session reuse, shared concurrent attempts, native reconnect overlap, preserving another selected wallet, cancellation/retry, and rejecting stale persisted state. Local Flowstate browser tests with mocked transactions passed, including connect/reload, pending recovery, account changes and MiniPay exclusion. TypeScript and diff checks passed. Real Web3Auth OAuth on an affected physical device remains a user acceptance check.

The wallet connection fix was deployed and promoted as `dpl_D3LHkjWyU8cNmGLwkSrGD28L7brR` (`https://knock-order-minipay-j24vs0lvn-calebuxs-projects.vercel.app`) from fresh package `/var/folders/n5/f296n3k90bz9l8thh_7hzfqh0000gn/T/action-order-production-eQoNRw`. Production build and TypeScript passed with the existing dependency/stats warnings. Vercel inspect confirmed actionorder.xyz serves the Ready release. Live desktop/mobile support sign-in panels and the simulated MiniPay guard loaded without JavaScript errors or horizontal overflow. No real wallet sign-in or vote was performed. Rollback target: `dpl_6thsyKXBF38rBCDsBZsiSLph76Z6`.

### Stale wallet marker recovery correction — 19 November 2026

The user reported that the new “session is still being restored” message persisted after reload. The previous patch's stale-state test explicitly expected rejection; it prevented false success but left the current-connector marker in place, so retry could repeat indefinitely. Three new regression expectations failed against that release: repairing a disconnected current marker, recovering a connected marker with empty accounts, and preventing an empty provider response from poisoning the next attempt.

Recovery now removes only the unusable matching wagmi connection/current marker after active connection work settles, then obtains the account through the provider. It preserves other connection records and does not call provider logout or delete Web3Auth credentials. A valid live account remains required for success. The Web3Auth connector polls eth_accounts up to ten times at 500ms intervals before returning; empty or malformed results throw instead of being persisted as connected. Native background reconnection does not open a login modal when the saved SDK session is absent. WalletSync no longer treats a connected flag without an address as completed restoration.

All 11 isolated wallet tests passed, including the three formerly failing cases, delayed account availability, invalid/empty account rejection, cancellation/retry and concurrent native reconnection. The mocked browser voting suite passed an initial empty-account response followed by successful retry on the same page, plus the existing voting and MiniPay checks. TypeScript passed. The precise SDK/device sequence on the affected user's phone has not been observed; these tests reproduce the blocking state and its recovery without live credentials or transactions.

Correction deployed and promoted as `dpl_5ufRSFYADN1Ni92KnCqzQc6hUtL7` (`https://knock-order-minipay-1tg4n7v4h-calebuxs-projects.vercel.app`) from `/var/folders/n5/f296n3k90bz9l8thh_7hzfqh0000gn/T/action-order-production-NbOZrV`. Production build/TypeScript passed; Vercel inspect confirmed the public domain serves this Ready release. The complete Flowstate browser suite also passed against the deployed application bundle, with all API/RPC/wallet operations mocked, including empty-account retry on the same page, voting/review/receipts, reload, account changes, desktop navigation, portrait and MiniPay exclusion. Screenshots: `/tmp/ao-flowstate-live-mocked/`. No real sign-in, claim or vote was performed. Rollback target `dpl_D3LHkjWyU8cNmGLwkSrGD28L7brR` retains the known stale-marker rejection issue.
