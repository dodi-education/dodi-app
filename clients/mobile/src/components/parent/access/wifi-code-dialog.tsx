import { useState } from "react";
import { ScrollView, useWindowDimensions } from "react-native";
import { useTranslations } from "use-intl";
import { isValidWifi } from "@dodi/protocol/device-pairing";
import { access } from "@dodi/ui-recipes";

import { Button, Dialog, Text } from "@/components/ui";
import { cn } from "@/lib/cn";

import { DeviceCode } from "./device-code";
import { WifiFields } from "./wifi-fields";

/**
 * "Add Wi-Fi" (web: access/wifi-code-dialog): a code that gives any dodi
 * without a screen another network, whoever it belongs to. Mounted only while
 * open, so the password goes with it.
 */
export function WifiCodeDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations("access");
  const tc = useTranslations("common");
  const { height } = useWindowDimensions();
  const [wifi, setWifi] = useState({ ssid: "", password: "" });
  const [isInvalid, setIsInvalid] = useState(false);
  const [isReady, setIsReady] = useState(false);

  function submit(): void {
    const isValid = isValidWifi(wifi);
    setIsInvalid(!isValid);
    setIsReady(isValid);
  }

  return (
    <Dialog
      isOpen
      onClose={onClose}
      title={t("wifiCode")}
      description={t("wifiCodeDesc")}
      footer={
        isReady ? (
          <Button onPress={onClose}>{t("keyDone")}</Button>
        ) : (
          <>
            <Button onPress={submit}>{t("deviceCreateCode")}</Button>
            <Button variant="outline" onPress={onClose}>
              {tc("cancel")}
            </Button>
          </>
        )
      }
    >
      {isReady ? (
        <DeviceCode secret={null} wifi={wifi} />
      ) : (
        <ScrollView className="-mx-6" style={{ maxHeight: height * 0.5 }} keyboardShouldPersistTaps="handled">
          <WifiFields wifi={wifi} onChange={setWifi} />
          {isInvalid ? (
            <Text className={cn("px-5 pt-3", access.error)} accessibilityRole="alert">
              {t("deviceWifiInvalid")}
            </Text>
          ) : null}
        </ScrollView>
      )}
    </Dialog>
  );
}
