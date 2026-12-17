"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";

import { DeviceCode } from "@/components/parent/access/device-code";
import { WifiFields } from "@/components/parent/access/wifi-fields";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { isValidWifi } from "@dodi/protocol/device-pairing";
import { access } from "@dodi/ui-recipes";

interface WifiCodeDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

/** "Add Wi-Fi": a code that gives any dodi without a screen another network, whoever it belongs to. */
export function WifiCodeDialog({ isOpen, onClose }: WifiCodeDialogProps) {
  return (
    <Dialog open={isOpen} onOpenChange={(next) => (next ? null : onClose())}>
      <DialogContent className="max-h-[85vh] overflow-y-auto">
        {isOpen ? <WifiCode onClose={onClose} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function WifiCode({ onClose }: { onClose: () => void }) {
  const t = useTranslations("access");
  const tc = useTranslations("common");
  const [wifi, setWifi] = useState({ ssid: "", password: "" });
  const [isInvalid, setIsInvalid] = useState(false);
  const [isReady, setIsReady] = useState(false);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const isValid = isValidWifi(wifi);
    setIsInvalid(!isValid);
    setIsReady(isValid);
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("wifiCode")}</DialogTitle>
        <DialogDescription>{t("wifiCodeDesc")}</DialogDescription>
      </DialogHeader>
      {isReady ? (
        <DeviceCode secret={null} wifi={wifi} onClose={onClose} />
      ) : (
        <form onSubmit={submit} className="-mx-6">
          <WifiFields wifi={wifi} onChange={setWifi} isInvalid={isInvalid} />
          <div className={cn("flex", access.block)}>
            {isInvalid ? (
              <p role="alert" className={access.error}>
                {t("deviceWifiInvalid")}
              </p>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="outline" className="min-h-11" onClick={onClose}>
                {tc("cancel")}
              </Button>
              <Button type="submit" className="min-h-11">
                {t("deviceCreateCode")}
              </Button>
            </DialogFooter>
          </div>
        </form>
      )}
    </>
  );
}
