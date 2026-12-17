import { useState } from "react";
import { View } from "react-native";
import { useTranslations } from "use-intl";
import { CLIENT_KIND_KEYS, clientDisplayName, type AuthorizedClientView } from "@dodi/client-state/authorized-clients";
import { removeDevice, type RemoveDeviceOutcome } from "@dodi/client-state/device-setup-flow";
import { access } from "@dodi/ui-recipes";

import { api } from "@/adapters/platform";
import { FieldRow } from "@/components/parent/rows";
import { Button, Dialog, Switch, Text } from "@/components/ui";
import { clientState } from "@/lib/client-state";

interface RemoveDeviceDialogProps {
  device: AuthorizedClientView;
  onClose: () => void;
  /** It is gone; `message` is the `access` key of what to tell the parent. */
  onRemoved: (message: "deviceRemoved" | "deviceReplaced") => void;
}

/** Remove a dodi device; when it was lost, its child's data gets a new key too (web: access/remove-device-dialog). */
export function RemoveDeviceDialog({ device, onClose, onRemoved }: RemoveDeviceDialogProps) {
  const t = useTranslations("access");
  const tc = useTranslations("common");
  const [isLost, setIsLost] = useState(false);
  const [isRemoving, setIsRemoving] = useState(false);
  const [failure, setFailure] = useState<RemoveDeviceOutcome | null>(null);
  const name = clientDisplayName(device) || t(CLIENT_KIND_KEYS[device.kind]);

  async function remove(): Promise<void> {
    setIsRemoving(true);
    setFailure(null);
    const outcome = await removeDevice({ api, keyConversion: clientState.keyConversion }, device, isLost);
    setIsRemoving(false);
    if (outcome === "removed") onRemoved("deviceRemoved");
    else if (outcome === "replaced") onRemoved("deviceReplaced");
    else setFailure(outcome);
  }

  return (
    <Dialog
      isOpen
      onClose={() => (isRemoving ? null : onClose())}
      title={t("removeDeviceTitle", { name })}
      description={t("removeDeviceDesc")}
      footer={
        <>
          <Button variant="destructive" disabled={isRemoving} onPress={() => void remove()}>
            {isRemoving ? t("removingDevice") : failure ? t("deviceReplaceRetry") : t("removeDevice")}
          </Button>
          <Button variant="outline" disabled={isRemoving} onPress={onClose}>
            {tc("cancel")}
          </Button>
        </>
      }
    >
      <View className="-mx-6">
        <FieldRow label={t("deviceLost")}>
          <Switch
            accessibilityLabel={t("deviceLost")}
            checked={isLost}
            disabled={isRemoving || failure === "replace_failed"}
            onCheckedChange={setIsLost}
          />
        </FieldRow>
      </View>
      {isLost ? (
        <Text className={access.warning}>{t(device.kind === "explorer" ? "deviceLostExplorer" : "deviceLostRobot")}</Text>
      ) : null}
      {failure ? (
        <Text className={access.error} accessibilityRole="alert">
          {t(failure === "replace_failed" ? "deviceReplaceFailed" : "errorFailed")}
        </Text>
      ) : null}
    </Dialog>
  );
}
