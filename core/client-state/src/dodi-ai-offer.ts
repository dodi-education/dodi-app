/**
 * The one-time dodi AI offer after unlock: a family that received dodi AI
 * credit (an invite code) and has no AI set up yet is asked once, on each
 * device, to turn dodi AI on. Turning it on still goes through the consent
 * the providers require (App Store 5.1.2(i)); this only decides whether to ask.
 *
 * The billing read is also what books an invite grant on ai.dodi.app, so the
 * credit is there on the very first check.
 */
import type { AccountModelConfig } from "@dodi/types/ai";

import type { DodiAIClient } from "./dodi-ai";
import type { DodiAIBillingStore } from "./dodi-ai-billing-store";
import { type DodiAISettingsDeps, type EnableDodiAIOutcome, enableDodiAI } from "./dodi-ai-settings";
import { saveModelConfig } from "./model-config";
import type { KeyValueStorage, PlatformApi } from "./platform";

const SEEN_PREFIX = "dodi-ai-offer-seen:";

export interface DodiAIOfferCredit {
  totalCents: number;
}

export interface DodiAIOffer {
  /** The credit to offer this account on this device, or null: nothing to ask. */
  load(accountId: string): Promise<DodiAIOfferCredit | null>;
  /** Never ask this account again on this device (accepted or declined). */
  dismiss(accountId: string): void;
}

function hasAnyProvider(cfg: Partial<AccountModelConfig> | null): boolean {
  if (!cfg) return false;
  return [cfg.voiceProvider, cfg.thinkingProvider, cfg.gameProvider, cfg.imageProvider].some(Boolean);
}

export function createDodiAIOffer(deps: {
  api: PlatformApi;
  dodiAI: DodiAIClient;
  dodiAIBilling: DodiAIBillingStore;
  preferences: KeyValueStorage;
}): DodiAIOffer {
  const dismiss = (accountId: string) => deps.preferences.setItem(`${SEEN_PREFIX}${accountId}`, "1");

  return {
    dismiss,
    load: async (accountId) => {
      if (!deps.dodiAI.isConfigured()) return null;
      if (deps.preferences.getItem(`${SEEN_PREFIX}${accountId}`)) return null;

      const billing = await deps.dodiAIBilling.getState().load();
      if (!billing?.canUse) return null;

      try {
        const res = await deps.api.request("/api/ai/config");
        if (!res.ok) return null;
        const cfg = (await res.json()) as Partial<AccountModelConfig> | null;
        if (hasAnyProvider(cfg)) {
          // The family already chose its AI: nothing to offer, ever.
          dismiss(accountId);
          return null;
        }
      } catch {
        return null;
      }
      return { totalCents: billing.balance.totalCents };
    },
  };
}

/**
 * The offer's "Turn on dodi AI": the same enable flow as the settings card
 * (mint keys, write the recommended config), saved straight to the account.
 * Accepted ⇒ never asked again on this device.
 */
export async function acceptDodiAIOffer(
  deps: DodiAISettingsDeps & { api: PlatformApi; dodiAIOffer: DodiAIOffer },
  accountId: string,
): Promise<EnableDodiAIOutcome> {
  const outcome = await enableDodiAI(deps, (next) => saveModelConfig(deps.api, next));
  if (outcome.kind !== "error") deps.dodiAIOffer.dismiss(accountId);
  return outcome;
}
