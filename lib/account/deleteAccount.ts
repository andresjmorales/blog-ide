import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ASSETS_BUCKET } from "@/lib/assets/paths";
import { getStripeSecretKey } from "@/lib/stripe/config";
import { getStripe } from "@/lib/stripe/client";

/** A step that failed, in words for the person waiting. */
export class DeleteAccountError extends Error {}

const LIST_PAGE = 1000;
const REMOVE_BATCH = 500;

/** Everything under `{userId}/`: essay images, Library PDFs, the photo. */
async function removeFiles(admin: SupabaseClient, userId: string): Promise<void> {
  const bucket = admin.storage.from(ASSETS_BUCKET);
  const folders = [userId];
  const paths: string[] = [];
  for (let folder = folders.pop(); folder; folder = folders.pop()) {
    for (let offset = 0; ; offset += LIST_PAGE) {
      const { data, error } = await bucket.list(folder, {
        limit: LIST_PAGE,
        offset,
        sortBy: { column: "name", order: "asc" },
      });
      if (error) throw error;
      for (const entry of data) {
        // Storage lists a folder as an entry without an id.
        (entry.id ? paths : folders).push(`${folder}/${entry.name}`);
      }
      if (data.length < LIST_PAGE) break;
    }
  }
  for (let i = 0; i < paths.length; i += REMOVE_BATCH) {
    const { error } = await bucket.remove(paths.slice(i, i + REMOVE_BATCH));
    if (error) throw error;
  }
}

/** Deleting the Stripe customer also ends its subscriptions at once. */
async function closeBilling(customerId: string): Promise<void> {
  if (!getStripeSecretKey()) {
    throw new Error("Stripe customer on file, but Stripe is not configured");
  }
  try {
    await getStripe().customers.del(customerId);
  } catch (err) {
    // Already gone, or a test-mode customer from before live keys.
    if ((err as { code?: string }).code !== "resource_missing") throw err;
  }
}

/**
 * Billing first, so nobody keeps paying for an account that is gone. The
 * account row goes last: until then the person can sign in and try again,
 * and every step is safe to repeat.
 */
export async function deleteAccount(admin: SupabaseClient, userId: string): Promise<void> {
  const step = async (message: string, run: () => Promise<void>) => {
    try {
      await run();
    } catch (err) {
      console.error("[account/delete]", message, err instanceof Error ? err.message : err);
      throw new DeleteAccountError(message);
    }
  };

  await step("Could not cancel your subscription, so nothing was deleted. Try again later.", async () => {
    const { data, error } = await admin
      .from("user_settings")
      .select("stripe_customer_id")
      .eq("user_id", userId)
      .maybeSingle();
    if (error) throw error;
    if (data?.stripe_customer_id) await closeBilling(data.stripe_customer_id);
  });

  await step("Could not delete all of your files. Your essays are still here. Try again.", () =>
    removeFiles(admin, userId)
  );

  await step("Your files were deleted, but the account was not. Try again.", async () => {
    // Everything else goes with the account, through foreign keys.
    const { error } = await admin.auth.admin.deleteUser(userId);
    if (error) throw error;
  });
}
