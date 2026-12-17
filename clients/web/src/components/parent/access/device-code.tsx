"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";

import { Icon } from "@/components/shared/icon";
import { QrCode } from "@/components/shared/qr-code";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { formatExplorerQr, formatRobotCode, formatWifiQr, type PairingSecret, type WifiNetwork } from "@dodi/protocol/device-pairing";
import { access } from "@dodi/ui-recipes";

/**
 * The code a device needs: typed on a dodi-bot, scanned by a dodi without a
 * screen. The QR code holds the Wi-Fi password in readable form, so it only
 * shows after a tap and hides again when the page goes to the background.
 */
export function DeviceCode({
  secret,
  wifi,
  onClose,
}: {
  /** null: a code that only adds the network. */
  secret: PairingSecret | null;
  wifi: WifiNetwork;
  onClose: () => void;
}) {
  const t = useTranslations("access");
  const tc = useTranslations("common");
  const [isQrShown, setIsQrShown] = useState(false);
  const isScanned = secret?.kind !== "robot";

  useEffect(() => {
    const hide = () => {
      if (document.hidden) setIsQrShown(false);
    };
    document.addEventListener("visibilitychange", hide);
    return () => document.removeEventListener("visibilitychange", hide);
  }, []);

  return (
    <div className={cn("flex", access.block, "px-0")}>
      <p className={access.note}>{t(!secret ? "wifiCodeSteps" : isScanned ? "deviceExplorerSteps" : "deviceRobotSteps")}</p>
      {secret && !isScanned ? (
        <code aria-label={t("deviceCodeLabel")} className={access.pairingCode}>
          {formatRobotCode(secret)}
        </code>
      ) : isQrShown ? (
        <div role="img" aria-label={t("deviceCodeLabel")} className={cn("flex", access.qr)}>
          <QrCode value={secret ? formatExplorerQr(secret, wifi) : formatWifiQr(wifi)} size={300} isPlain />
        </div>
      ) : (
        <Button variant="outline" className="min-h-11" onClick={() => setIsQrShown(true)}>
          <Icon name="qrcode" size={16} />
          {t("deviceShowCode")}
        </Button>
      )}
      {isScanned ? (
        <p role="note" className={cn("flex items-start gap-1.5", access.warning)}>
          <Icon name="alert" size={16} />
          <span>{t("deviceCodeNote")}</span>
        </p>
      ) : null}
      {secret ? (
        <p role="status" className={access.note}>
          {t("deviceWaiting")}
        </p>
      ) : null}
      <DialogFooter>
        <Button variant="outline" className="min-h-11" onClick={onClose}>
          {secret ? tc("cancel") : t("keyDone")}
        </Button>
      </DialogFooter>
    </div>
  );
}
