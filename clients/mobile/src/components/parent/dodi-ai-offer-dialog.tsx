import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { acceptDodiAIOffer, type DodiAIOfferCredit } from "@dodi/client-state/dodi-ai-offer";
import { formatEurCents } from "@dodi/client-state/model-config";
import { dialogField } from "@dodi/ui-recipes";

import { api } from "@/adapters/platform";
import { FormAlert } from "@/components/games-library/form-alert";
import { AiSharingConsent } from "@/components/settings/ai-sharing-consent";
import { Button, Dialog, Text } from "@/components/ui";
import { clientState, useAccountStore } from "@/lib/client-state";
import { useLocaleSetting } from "@/lib/intl";

/**
 * Asks a family that received dodi AI credit (an invite code) and has no AI
 * set up yet, once per device, to turn dodi AI on (core: dodi-ai-offer).
 * Mounted inside the unlocked parent area. Turning it on still needs the AI
 * sharing consent. Web: components/parent/dodi-ai-offer-dialog.
 */
export function DodiAIOfferDialog() {
  const t = useTranslations("dodiAIOffer");
  const tSettings = useTranslations("settings");
  const tCommon = useTranslations("common");
  const { locale } = useLocaleSetting();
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
        api,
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
    <Dialog
      isOpen
      onClose={close}
      title={t("title", { amount: formatEurCents(credit.totalCents, locale) })}
      description={t("description")}
      footer={
        isEnabled ? (
          <Button onPress={close}>{tCommon("done")}</Button>
        ) : (
          <>
            <Button
              isLoading={isEnabling}
              disabled={!hasConsented || isEnabling}
              onPress={() => void handleEnable()}
            >
              {isEnabling ? t("enabling") : t("enable")}
            </Button>
            <Button variant="outline" disabled={isEnabling} onPress={close}>
              {t("later")}
            </Button>
          </>
        )
      }
    >
      {isEnabled ? (
        <Text accessibilityRole="text" accessibilityLiveRegion="polite" className={dialogField.note}>
          {t("enabled")}
        </Text>
      ) : (
        <AiSharingConsent checked={hasConsented} onCheckedChange={setHasConsented} providerName={null} />
      )}
      {error ? <FormAlert>{error}</FormAlert> : null}
    </Dialog>
  );
}
