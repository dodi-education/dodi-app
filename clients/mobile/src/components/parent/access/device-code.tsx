import { useEffect, useState } from "react";
import { AppState, View } from "react-native";
import { useTranslations } from "use-intl";
import { formatExplorerQr, formatGlobeCode, formatWifiQr, type PairingSecret, type WifiNetwork } from "@dodi/protocol/device-pairing";
import { access } from "@dodi/ui-recipes";

import { QrCode } from "@/components/shared/qr-code";
import { Button, Icon, Text } from "@/components/ui";
import { cn } from "@/lib/cn";

/**
 * The code a device needs (web: access/device-code): typed on a dodi-bot,
 * scanned by a dodi without a screen. The QR code holds the Wi-Fi password in
 * readable form, so it only shows after a tap and hides again when the app
 * leaves the foreground. Without a `secret` it only adds the network.
 */
export function DeviceCode({ secret, wifi }: { secret: PairingSecret | null; wifi: WifiNetwork }) {
  const t = useTranslations("access");
  const [isQrShown, setIsQrShown] = useState(false);
  const isScanned = secret?.kind !== "globe";

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") setIsQrShown(false);
    });
    return () => subscription.remove();
  }, []);

  return (
    <View className="gap-3">
      <Text className={access.note}>{t(!secret ? "wifiCodeSteps" : isScanned ? "deviceExplorerSteps" : "deviceGlobeSteps")}</Text>
      {secret && !isScanned ? (
        <Text selectable accessibilityLabel={`${t("deviceCodeLabel")}: ${formatGlobeCode(secret)}`} className={access.pairingCode}>
          {formatGlobeCode(secret)}
        </Text>
      ) : isQrShown ? (
        <View className={access.qr}>
          <QrCode value={secret ? formatExplorerQr(secret, wifi) : formatWifiQr(wifi)} size={270} isPlain accessibilityLabel={t("deviceCodeLabel")} />
        </View>
      ) : (
        <Button variant="outline" icon="qrcode" onPress={() => setIsQrShown(true)}>
          {t("deviceShowCode")}
        </Button>
      )}
      {isScanned ? (
        <View className="flex-row items-start gap-1.5">
          <Icon name="alert" size={16} color="warning" />
          <Text className={cn("flex-1", access.warning)}>{t("deviceCodeNote")}</Text>
        </View>
      ) : null}
      {secret ? <Text className={access.note}>{t("deviceWaiting")}</Text> : null}
    </View>
  );
}
