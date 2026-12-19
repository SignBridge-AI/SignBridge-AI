/**
 * Screens public gesture images before publishing.
 * Uses Sightengine when SIGHTENGINE_API_USER + SIGHTENGINE_API_SECRET are configured;
 * otherwise holds public submissions in `status = 'pending'` for manual review.
 */
export async function moderatePublicImage(webpBuffer) {
  const apiUser = process.env.SIGHTENGINE_API_USER || "";
  const apiSecret = process.env.SIGHTENGINE_API_SECRET || "";
  const autoApprove = process.env.AUTO_APPROVE_SAFE_PUBLIC === "true";

  if (!apiUser || !apiSecret) {
    return { safe: true, autoApprove: false, reason: "pending_manual_review" };
  }

  const form = new FormData();
  form.append("media", new Blob([webpBuffer], { type: "image/webp" }), "gesture.webp");
  form.append("models", "nudity-2.1,wad,offensive");
  form.append("api_user", apiUser);
  form.append("api_secret", apiSecret);

  const res = await fetch("https://api.sightengine.com/1.0/check.json", {
    method: "POST",
    body: form,
  });

  if (!res.ok) {
    // Fail safe: hold in pending rather than auto-publishing if moderation API errors
    return { safe: true, autoApprove: false, reason: "moderation_unavailable" };
  }

  const data = await res.json();
  const nudity = data?.nudity || {};
  const unsafeNudity =
    (nudity.sexual_activity || 0) > 0.3 ||
    (nudity.sexual_display || 0) > 0.3 ||
    (nudity.erotica || 0) > 0.4 ||
    (nudity.very_suggestive || 0) > 0.6;
  const unsafeWeapon = (data?.weapon || 0) > 0.5;
  const unsafeOffensive = (data?.offensive?.prob || 0) > 0.5;

  if (unsafeNudity || unsafeWeapon || unsafeOffensive) {
    return { safe: false, autoApprove: false, reason: "flagged_by_moderation" };
  }

  return { safe: true, autoApprove, reason: "moderation_passed" };
}
