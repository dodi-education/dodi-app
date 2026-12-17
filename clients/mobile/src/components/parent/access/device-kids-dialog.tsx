import { useState } from "react";
import { ScrollView, useWindowDimensions } from "react-native";
import { useTranslations } from "use-intl";
import { saveDeviceKids, type AuthorizedClientView } from "@dodi/client-state/authorized-clients";
import { access, section } from "@dodi/ui-recipes";

import { FieldRow } from "@/components/parent/rows";
import { Button, Dialog, Switch, Text } from "@/components/ui";
import { cn } from "@/lib/cn";
import { useKids } from "@/lib/use-kids";

import { accessDeps } from "./access-deps";

interface DeviceKidsDialogProps {
  device: AuthorizedClientView;
  onClose: () => void;
  onSaved: () => void;
}

/** Which children a dodi-bot may talk to (web: access/device-kids-dialog). The one it was set up for stays. */
export function DeviceKidsDialog({ device, onClose, onSaved }: DeviceKidsDialogProps) {
  const t = useTranslations("access");
  const tc = useTranslations("common");
  const { height } = useWindowDimensions();
  const { kids } = useKids();
  const [selected, setSelected] = useState<readonly string[]>(device.kid_ids);
  const [isSaving, setIsSaving] = useState(false);
  const [hasFailed, setHasFailed] = useState(false);

  async function save(): Promise<void> {
    setIsSaving(true);
    setHasFailed(false);
    const isSaved = await saveDeviceKids(accessDeps(), device, selected);
    setIsSaving(false);
    if (!isSaved) {
      setHasFailed(true);
      return;
    }
    onSaved();
    onClose();
  }

  return (
    <Dialog
      isOpen
      onClose={() => (isSaving ? null : onClose())}
      title={t("deviceKidsTitle")}
      description={t("deviceKidsDesc")}
      footer={
        <>
          <Button disabled={isSaving} onPress={() => void save()}>
            {isSaving ? t("memberSaving") : tc("save")}
          </Button>
          <Button variant="outline" disabled={isSaving} onPress={onClose}>
            {tc("cancel")}
          </Button>
        </>
      }
    >
      <ScrollView className="-mx-6" style={{ maxHeight: height * 0.5 }}>
        {(kids ?? []).map((kid) => (
          <FieldRow key={kid.id} label={kid.display_name} className={section.divider}>
            <Switch
              accessibilityLabel={kid.display_name}
              checked={selected.includes(kid.id)}
              disabled={kid.id === device.kid_ids[0]}
              onCheckedChange={(isOn) =>
                setSelected(isOn ? [...selected, kid.id] : selected.filter((id) => id !== kid.id))
              }
            />
          </FieldRow>
        ))}
        {hasFailed ? (
          <Text className={cn("px-5 pt-3", access.error)} accessibilityRole="alert">
            {t("deviceKidsFailed")}
          </Text>
        ) : null}
      </ScrollView>
    </Dialog>
  );
}
