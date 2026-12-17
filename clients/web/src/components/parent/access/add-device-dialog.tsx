"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { useStore } from "zustand";

import { DeviceCode } from "@/components/parent/access/device-code";
import { WifiFields } from "@/components/parent/access/wifi-fields";
import { FieldRow, fieldSelectClass } from "@/components/parent/rows";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useKids } from "@/hooks/use-kids";
import { clientState } from "@/lib/client-state";
import { cn } from "@/lib/utils";
import { DEVICE_KIND_KEYS, SETUP_ERROR_KEYS, createDeviceSetupFlow } from "@dodi/client-state/device-setup-flow";
import { isValidWifi, type PairedDeviceKind } from "@dodi/protocol/device-pairing";
import { access } from "@dodi/ui-recipes";

interface AddDeviceDialogProps {
  isOpen: boolean;
  kinds: readonly PairedDeviceKind[];
  onClose: () => void;
  onConnected: () => void;
}

/**
 * "Add device": which dodi, for which child and (a dodi without a screen) the
 * Wi-Fi it should use; then its code, until it turns up. The form unmounts with
 * the dialog, and the Wi-Fi password goes with it: it is never saved.
 */
export function AddDeviceDialog({ isOpen, onClose, ...props }: AddDeviceDialogProps) {
  return (
    <Dialog open={isOpen} onOpenChange={(next) => (next ? null : onClose())}>
      <DialogContent className="max-h-[85vh] overflow-y-auto">
        {isOpen ? <AddDevice onClose={onClose} {...props} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function AddDevice({ kinds, onClose, onConnected }: Omit<AddDeviceDialogProps, "isOpen">) {
  const t = useTranslations("access");
  const tc = useTranslations("common");
  const { kids } = useKids();
  const [flow] = useState(() => createDeviceSetupFlow(clientState.devicePairing));
  const { step, isStarting, setup, error } = useStore(flow);
  const [kind, setKind] = useState<PairedDeviceKind>(kinds[0] ?? "robot");
  const [kidId, setKidId] = useState("");
  const [wifi, setWifi] = useState({ ssid: "", password: "" });
  const [isWifiInvalid, setIsWifiInvalid] = useState(false);
  const needsWifi = kind === "explorer";
  const chosenKidId = kidId || (kids?.[0]?.id ?? "");

  useEffect(() => () => flow.getState().close(), [flow]);
  useEffect(() => {
    if (step === "connected") onConnected();
  }, [step, onConnected]);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const isInvalid = needsWifi && !isValidWifi(wifi);
    setIsWifiInvalid(isInvalid);
    if (!isInvalid) void flow.getState().start({ kind, kidId: chosenKidId });
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("addDevice")}</DialogTitle>
        <DialogDescription>{step === "connected" ? t("deviceConnected") : t("addDeviceDesc")}</DialogDescription>
      </DialogHeader>
      {step === "connected" ? (
        <DialogFooter>
          <Button className="min-h-11" onClick={onClose}>
            {t("keyDone")}
          </Button>
        </DialogFooter>
      ) : setup ? (
        <DeviceCode secret={setup.secret} wifi={wifi} onClose={onClose} />
      ) : (
        <form onSubmit={submit} className="-mx-6">
          {kinds.length > 1 ? (
            <FieldRow label={t("deviceKind")} htmlFor="device-kind">
              <select
                id="device-kind"
                value={kind}
                onChange={(e) => setKind(e.target.value as PairedDeviceKind)}
                className={fieldSelectClass}
              >
                {kinds.map((k) => (
                  <option key={k} value={k}>
                    {t(DEVICE_KIND_KEYS[k])}
                  </option>
                ))}
              </select>
            </FieldRow>
          ) : null}
          <FieldRow label={t("deviceKid")} hint={t("deviceKidHint")} htmlFor="device-kid">
            <select
              id="device-kid"
              value={chosenKidId}
              onChange={(e) => setKidId(e.target.value)}
              className={fieldSelectClass}
            >
              {(kids ?? []).map((kid) => (
                <option key={kid.id} value={kid.id}>
                  {kid.display_name}
                </option>
              ))}
            </select>
          </FieldRow>
          {needsWifi ? (
            <WifiFields wifi={wifi} onChange={setWifi} isInvalid={isWifiInvalid} />
          ) : null}
          <div className={cn("flex", access.block)}>
            {isWifiInvalid || error ? (
              <p role="alert" className={access.error}>
                {isWifiInvalid ? t("deviceWifiInvalid") : error ? t(SETUP_ERROR_KEYS[error]) : null}
              </p>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="outline" className="min-h-11" onClick={onClose}>
                {tc("cancel")}
              </Button>
              <Button type="submit" className="min-h-11" disabled={isStarting || !chosenKidId}>
                {isStarting ? t("deviceCreatingCode") : t("deviceCreateCode")}
              </Button>
            </DialogFooter>
          </div>
        </form>
      )}
    </>
  );
}
