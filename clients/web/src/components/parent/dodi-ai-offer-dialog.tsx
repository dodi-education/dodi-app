"use client";

import { useLocale, useTranslations } from "next-intl";
import { useEffect, useState } from "react";

import {
  acceptDodiAIOffer,
  type DodiAIOfferCredit,
} from "@dodi/client-state/dodi-ai-offer";
import { formatEurCents } from "@dodi/client-state/model-config";
import { dialogField, formAlert } from "@dodi/ui-recipes";

import { AiSharingConsent } from "@/components/parent/ai-sharing-consent";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { clientState } from "@/lib/client-state";
import { dodi } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useAccountStore } from "@/stores/account-store";

/**
 * Asks a family that received dodi AI credit (an invite code) and has no AI
 * set up yet, once per device, to turn dodi AI on (core: dodi-ai-offer).
 * Mounted inside the unlocked parent area. Turning it on still needs the
 * AI sharing consent. Mobile: components/parent/dodi-ai-offer-dialog.
 */
export function DodiAIOfferDialog() {
  const t = useTranslations("dodiAIOffer");
  const tSettings = useTranslations("settings");
  const tCommon = useTranslations("common");
  const locale = useLocale();
  const accountId = useAccountStore((s) => s.account?.id ?? null);
  const [credit, setCredit] = useState<DodiAIOfferCredit | null>(null);
  const [hasConsented, setHasConsented] = useState(false);
  const [isEnabling, setIsEnabling] = useState(false);
  const [isEnabled, setIsEnabled] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void clientState.account.getState().load();
  }, []);

  useEffect(() => {
    if (!accountId) return;
    let isCurrent = true;
    void clientState.dodiAIOffer.load(accountId).then((next) => {
      if (isCurrent) setCredit(next);
    });
    return () => {
      isCurrent = false;
    };
  }, [accountId]);

  if (!credit || !accountId) return null;

  function close(): void {
    if (isEnabling || !accountId) return;
    clientState.dodiAIOffer.dismiss(accountId);
    setCredit(null);
  }

  async function handleEnable(): Promise<void> {
    if (!accountId || !hasConsented) return;
    setIsEnabling(true);
    setError(null);
    const outcome = await acceptDodiAIOffer(
      {
        api: dodi,
        dodiAIOffer: clientState.dodiAIOffer,
        dodiAIKeys: clientState.dodiAIKeys,
        dodiAIDefaults: clientState.dodiAIDefaults,
        dodiAIBilling: clientState.dodiAIBilling,
        providers: clientState.providers,
      },
      accountId,
    );
    setIsEnabling(false);
    if (outcome.kind === "error") setError(tSettings(outcome.key));
    else setIsEnabled(true);
  }

  return (
    <Dialog open onOpenChange={(next) => !next && close()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("title", { amount: formatEurCents(credit.totalCents, locale) })}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>

        {isEnabled ? (
          <p role="status" className={dialogField.note}>
            {t("enabled")}
          </p>
        ) : (
          <AiSharingConsent
            checked={hasConsented}
            onCheckedChange={setHasConsented}
            providerName={null}
          />
        )}

        {error ? (
          <div role="alert" className={cn(formAlert.box, formAlert.text)}>
            {error}
          </div>
        ) : null}

        <DialogFooter>
          {isEnabled ? (
            <Button onClick={close}>{tCommon("done")}</Button>
          ) : (
            <>
              <Button variant="outline" onClick={close} disabled={isEnabling}>
                {t("later")}
              </Button>
              <Button onClick={() => void handleEnable()} disabled={!hasConsented || isEnabling}>
                {isEnabling ? t("enabling") : t("enable")}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
