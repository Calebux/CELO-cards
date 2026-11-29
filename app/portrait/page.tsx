import { notFound } from "next/navigation";
import PortraitProviders from "./PortraitProviders";
import PortraitPrototype from "./PortraitPrototype";
import { isPortraitReviewDeployment } from "../lib/portraitPreview";

export const metadata = {
  title: "Action Order",
  robots: { index: false, follow: false },
};

// Keep the experiment off the production site while allowing an isolated
// HTTPS preview for phone testing.
export default async function PortraitPage() {
  if (process.env.NODE_ENV !== "development" && !isPortraitReviewDeployment() && process.env.PORTRAIT_ENABLED !== "1") notFound();
  return <PortraitProviders><PortraitPrototype reviewMode={process.env.PORTRAIT_ENABLED !== "1" || isPortraitReviewDeployment()} /></PortraitProviders>;
}
