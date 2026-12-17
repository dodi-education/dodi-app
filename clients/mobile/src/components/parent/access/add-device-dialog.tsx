import { useEffect, useState } from "react";
import { ScrollView, useWindowDimensions } from "react-native";
import { useTranslations } from "use-intl";
import { useStore } from "zustand";
import { DEVICE_KIND_KEYS, SETUP_ERROR_KEYS, createDeviceSetupFlow } from "@dodi/client-state/device-setup-flow";
import { isValidWifi, type PairedDeviceKind } from "@dodi/protocol/device-pairing";
import { access, section } from "@dodi/ui-recipes";

import { FieldRow } from "@/components/parent/rows";
import { Button, Dialog, Select, Text } from "@/components/ui";
import { clientState } from "@/lib/client-state";
import { cn } from "@/lib/cn";
import { useKids } from "@/lib/use-kids";

import { DeviceCode } from "./device-code";
import { WifiFields } from "./wifi-fields";

interface AddDeviceDialogProps {
  kinds: readonly PairedDeviceKind[];
  onClose: () => void;
  onConnected: () => void;
}

/**
 * "Add device" (web: access/add-device-dialog): which dodi, for which child and
 * (a dodi without a screen) the Wi-Fi it should use; then its code, until it
 * turns up. Mounted only while open, so the Wi-Fi password goes with it: it is
 * never saved.
 */
export function AddDeviceDialog({ kinds, onClose, onConnected }: AddDeviceDialogProps) {
  const t = useTranslations("access");
  const tc = useTranslations("common");
  const { height } = useWindowDimensions();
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

  function submit(): void {
    const isInvalid = needsWifi && !isValidWifi(wifi);
    setIsWifiInvalid(isInvalid);
    if (!isInvalid) void flow.getState().start({ kind, kidId: chosenKidId });
  }

  const cancel = (
    <Button variant="outline" onPress={onClose}>
      {tc("cancel")}
    </Button>
  );

  return (
    <Dialog
      isOpen
      onClose={onClose}
      title={t("addDevice")}
      description={step === "connected" ? t("deviceConnected") : t("addDeviceDesc")}
      footer={
        step === "connected" ? (
          <Button onPress={onClose}>{t("keyDone")}</Button>
        ) : setup ? (
          cancel
        ) : (
          <>
            <Button disabled={isStarting || !chosenKidId} onPress={submit}>
              {isStarting ? t("deviceCreatingCode") : t("deviceCreateCode")}
            </Button>
            {cancel}
          </>
        )
      }
    >
      {step === "connected" ? null : setup ? (
        <DeviceCode secret={setup.secret} wifi={wifi} />
      ) : (
        <ScrollView className="-mx-6" style={{ maxHeight: height * 0.5 }} keyboardShouldPersistTaps="handled">
          {kinds.length > 1 ? (
            <FieldRow label={t("deviceKind")} className={section.divider}>
              <Select
                label={t("deviceKind")}
                value={kind}
                options={kinds.map((k) => ({ value: k, label: t(DEVICE_KIND_KEYS[k]) }))}
                onValueChange={setKind}
              />
            </FieldRow>
          ) : null}
          <FieldRow label={t("deviceKid")} hint={t("deviceKidHint")} className={section.divider}>
            <Select
              label={t("deviceKid")}
              value={chosenKidId}
              options={(kids ?? []).map((kid) => ({ value: kid.id, label: kid.display_name }))}
              onValueChange={setKidId}
            />
          </FieldRow>
          {needsWifi ? (
            <WifiFields wifi={wifi} onChange={setWifi} />
          ) : null}
          {isWifiInvalid || error ? (
            <Text className={cn("px-5 pt-3", access.error)} accessibilityRole="alert">
              {isWifiInvalid ? t("deviceWifiInvalid") : error ? t(SETUP_ERROR_KEYS[error]) : null}
            </Text>
          ) : null}
        </ScrollView>
      )}
    </Dialog>
  );
}
