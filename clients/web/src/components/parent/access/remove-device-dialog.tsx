"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";

import { accessDeps } from "@/components/parent/access/access-deps";
import { FieldRow } from "@/components/parent/rows";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { clientState } from "@/lib/client-state";
import { cn } from "@/lib/utils";
import { CLIENT_KIND_KEYS, clientDisplayName, type AuthorizedClientView } from "@dodi/client-state/authorized-clients";
import { removeDevice, type RemoveDeviceOutcome } from "@dodi/client-state/device-setup-flow";
import { access } from "@dodi/ui-recipes";

interface RemoveDeviceDialogProps {
  device: AuthorizedClientView | null;
  onClose: () => void;
  /** It is gone; `message` is the `access` key of what to tell the parent. */
  onRemoved: (message: "deviceRemoved" | "deviceReplaced") => void;
}

/** Remove a dodi device; when it was lost, its child's data gets a new key too. */
export function RemoveDeviceDialog({ device, onClose, onRemoved }: RemoveDeviceDialogProps) {
  return (
    <Dialog open={device !== null} onOpenChange={(isOpen) => (isOpen ? null : onClose())}>
      <DialogContent>
        {device ? <RemoveDevice key={device.id} device={device} onClose={onClose} onRemoved={onRemoved} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function RemoveDevice({ device, onClose, onRemoved }: { device: AuthorizedClientView } & Omit<RemoveDeviceDialogProps, "device">) {
  const t = useTranslations("access");
  const tc = useTranslations("common");
  const [isLost, setIsLost] = useState(false);
  const [isRemoving, setIsRemoving] = useState(false);
  const [failure, setFailure] = useState<RemoveDeviceOutcome | null>(null);
  const name = clientDisplayName(device) || t(CLIENT_KIND_KEYS[device.kind]);

  async function remove() {
    setIsRemoving(true);
    setFailure(null);
    const outcome = await removeDevice(
      { api: accessDeps().api, keyConversion: clientState.keyConversion },
      device,
      isLost,
    );
    setIsRemoving(false);
    if (outcome === "removed") onRemoved("deviceRemoved");
    else if (outcome === "replaced") onRemoved("deviceReplaced");
    else setFailure(outcome);
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("removeDeviceTitle", { name })}</DialogTitle>
        <DialogDescription>{t("removeDeviceDesc")}</DialogDescription>
      </DialogHeader>
      <div className="-mx-6">
        <FieldRow label={t("deviceLost")} htmlFor="device-lost">
          <Switch
            id="device-lost"
            checked={isLost}
            disabled={isRemoving || failure === "replace_failed"}
            onCheckedChange={setIsLost}
          />
        </FieldRow>
      </div>
      {isLost ? (
        <p role="note" className={access.warning}>
          {t(device.kind === "explorer" ? "deviceLostExplorer" : "deviceLostGlobe")}
        </p>
      ) : null}
      {failure ? (
        <p role="alert" className={access.error}>
          {t(failure === "replace_failed" ? "deviceReplaceFailed" : "errorFailed")}
        </p>
      ) : null}
      <DialogFooter>
        <Button variant="outline" className="min-h-11" disabled={isRemoving} onClick={onClose}>
          {tc("cancel")}
        </Button>
        <Button variant="destructive" className={cn("min-h-11")} disabled={isRemoving} onClick={() => void remove()}>
          {isRemoving ? t("removingDevice") : failure ? t("deviceReplaceRetry") : t("removeDevice")}
        </Button>
      </DialogFooter>
    </>
  );
}
