import { notFound } from "next/navigation";
import PortraitCombatPreview from "../PortraitCombatPreview";

export const metadata = { title: "Combat preview · Action Order", robots: { index: false, follow: false } };

export default function CombatPreviewPage() {
  if (process.env.NODE_ENV !== "development") notFound();
  return <PortraitCombatPreview />;
}
