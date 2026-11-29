"use client";

import { useGameStore } from "../lib/gameStore";
import { getOnboardingSteps } from "../lib/onboarding";
import { usePortraitAccount } from "./usePortraitAccount";
import type { HubPage } from "./PortraitHub";
import s from "./hub.module.css";

export default function PortraitOnboarding({ navigate }: { navigate: (page: HubPage) => void }) {
  const account = usePortraitAccount();
  const progress = useGameStore(state => state.onboardingProgress);
  const hidden = useGameStore(state => state.onboardingCoachHidden);
  const steps = getOnboardingSteps(!account.miniPay);
  const done = steps.filter(step => progress[step.id]).length;
  const next = steps.find(step => !progress[step.id]);
  if (!next || hidden) return null;
  return <section className={s.panel} aria-label="Getting started"><div className={s.sectionTitle}><h2>YOUR FIRST MATCH</h2><span>{done}/{steps.length}</span></div><p>{next.label}</p><p className={s.notice}>{next.id === "verify_claim" ? "Open your profile to verify and claim daily G$. You can also jump into practice while you get set up." : "Choose a fighter, meet your rival, then build a five-card sequence. Practice is always available."}</p><progress max={steps.length} value={done} aria-label="Getting started progress" style={{ width: "100%", accentColor: "#56a4cb" }} /><button className={s.action} onClick={() => navigate(next.id === "verify_claim" ? "profile" : "create")}>{next.id === "verify_claim" ? "OPEN PROFILE" : "LET’S PLAY"} →</button><button className={s.helpButton} onClick={() => useGameStore.getState().setOnboardingCoachHidden(true)}>Hide guide</button></section>;
}
