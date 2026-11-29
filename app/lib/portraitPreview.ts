// Only an explicitly opted-in Vercel preview may expose the portrait experiment.
export function isPortraitReviewDeployment() {
  return process.env.VERCEL_ENV === "preview" && process.env.PORTRAIT_REVIEW_ONLY === "1";
}
