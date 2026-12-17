import { useEffect, useState } from "react";
import { View } from "react-native";
import { useTranslations } from "use-intl";
import type { AuthorizedClientView } from "@dodi/client-state/authorized-clients";
import type { PairedDeviceKind } from "@dodi/protocol/device-pairing";
import { access } from "@dodi/ui-recipes";

import { Button } from "@/components/ui";
import { clientState } from "@/lib/client-state";
import { useKids } from "@/lib/use-kids";

import { AddDeviceDialog } from "./add-device-dialog";
import { ClientSection } from "./client-section";
import { DeviceKidsDialog } from "./device-kids-dialog";
import { RemoveDeviceDialog } from "./remove-device-dialog";
import { WifiCodeDialog } from "./wifi-code-dialog";

interface DeviceSectionProps {
  /** null while loading. */
  devices: AuthorizedClientView[] | null;
  onChanged: () => void;
  onNotice: (notice: string) => void;
}

/**
 * The family's dodi devices (web: access/device-section): add one with a code,
 * choose a dodi-bot's children, remove one. Hidden while there is nothing to
 * add or show.
 */
export function DeviceSection({ devices, onChanged, onNotice }: DeviceSectionProps) {
  const t = useTranslations("access");
  const { kids } = useKids();
  const [kinds, setKinds] = useState<PairedDeviceKind[]>([]);
  const [isAdding, setIsAdding] = useState(false);
  const [isAddingWifi, setIsAddingWifi] = useState(false);
  const [kidsOf, setKidsOf] = useState<AuthorizedClientView | null>(null);
  const [removing, setRemoving] = useState<AuthorizedClientView | null>(null);

  useEffect(() => {
    let isCurrent = true;
    void clientState.devicePairing.loadKinds().then((loaded) => {
      if (isCurrent) setKinds(loaded);
    });
    return () => {
      isCurrent = false;
    };
  }, []);

  if (kinds.length === 0 && !devices?.length) return null;
  return (
    <>
      <ClientSection
        title={t("devicesTitle")}
        desc={t("devicesDesc")}
        clients={devices}
        loadingText={t("loading")}
        emptyText={t("devicesEmpty")}
        revokingId={null}
        onRevoke={setRemoving}
        onEditKids={(kids?.length ?? 0) > 1 ? setKidsOf : undefined}
        action={
          kinds.length > 0 ? (
            <Button variant="outline" size="sm" icon="add" onPress={() => setIsAdding(true)}>
              {t("addDevice")}
            </Button>
          ) : undefined
        }
      >
        {kinds.includes("explorer") ? (
          <View className={access.block}>
            <Button variant="outline" onPress={() => setIsAddingWifi(true)}>
              {t("wifiCode")}
            </Button>
          </View>
        ) : null}
      </ClientSection>
      {isAddingWifi ? <WifiCodeDialog onClose={() => setIsAddingWifi(false)} /> : null}
      {isAdding ? (
        <AddDeviceDialog kinds={kinds} onClose={() => setIsAdding(false)} onConnected={onChanged} />
      ) : null}
      {kidsOf ? (
        <DeviceKidsDialog key={kidsOf.id} device={kidsOf} onClose={() => setKidsOf(null)} onSaved={onChanged} />
      ) : null}
      {removing ? (
        <RemoveDeviceDialog
          key={removing.id}
          device={removing}
          onClose={() => {
            setRemoving(null);
            onChanged();
          }}
          onRemoved={(message) => {
            setRemoving(null);
            onNotice(t(message));
            onChanged();
          }}
        />
      ) : null}
    </>
  );
}
