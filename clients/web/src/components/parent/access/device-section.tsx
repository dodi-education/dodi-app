"use client";

import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";

import { AddDeviceDialog } from "@/components/parent/access/add-device-dialog";
import { ClientSection } from "@/components/parent/access/client-section";
import { DeviceKidsDialog } from "@/components/parent/access/device-kids-dialog";
import { RemoveDeviceDialog } from "@/components/parent/access/remove-device-dialog";
import { WifiCodeDialog } from "@/components/parent/access/wifi-code-dialog";
import { Icon } from "@/components/shared/icon";
import { Button } from "@/components/ui/button";
import { useKids } from "@/hooks/use-kids";
import { clientState } from "@/lib/client-state";
import { cn } from "@/lib/utils";
import { useAccountStore } from "@/stores/account-store";
import { useCallsConfigStore, useOutgoingCallStore } from "@/stores/outgoing-call-store";
import { isCallUnderWay } from "@dodi/calls/outgoing-call";
import type { AuthorizedClientView } from "@dodi/client-state/authorized-clients";
import type { PairedDeviceKind } from "@dodi/protocol/device-pairing";
import { access } from "@dodi/ui-recipes";

interface DeviceSectionProps {
  /** null while loading. */
  devices: AuthorizedClientView[] | null;
  onChanged: () => void;
  onNotice: (notice: string) => void;
}

/**
 * The family's dodi devices: add one with a code, choose an Orb's
 * children, call one that takes calls, remove one. Hidden while there is
 * nothing to add or show.
 */
export function DeviceSection({ devices, onChanged, onNotice }: DeviceSectionProps) {
  const t = useTranslations("access");
  const { kids } = useKids();
  const [kinds, setKinds] = useState<PairedDeviceKind[]>([]);
  const [isAdding, setIsAdding] = useState(false);
  const [isAddingWifi, setIsAddingWifi] = useState(false);
  const [kidsOf, setKidsOf] = useState<AuthorizedClientView | null>(null);
  const [removing, setRemoving] = useState<AuthorizedClientView | null>(null);
  // Calling a device is for the owner and co-parents, and only where the platform offers calls.
  const role = useAccountStore((s) => s.member?.role ?? null);
  const mayCall = role === "owner" || role === "co_parent";
  const areCallsEnabled = useCallsConfigStore((s) => s.isEnabled);
  const isCalling = useOutgoingCallStore((s) => isCallUnderWay(s.phase));

  useEffect(() => {
    if (mayCall) void useCallsConfigStore.getState().load();
  }, [mayCall]);

  // Runs in the tap itself: the browser only asks for the microphone on a gesture.
  const handleCall = useCallback((device: AuthorizedClientView, name: string) => {
    void useOutgoingCallStore.getState().start({ clientId: device.id, name });
  }, []);

  useEffect(() => {
    let isCurrent = true;
    void clientState.devicePairing.loadKinds().then((loaded) => {
      if (isCurrent) setKinds(loaded);
    });
    return () => {
      isCurrent = false;
    };
  }, []);

  const handleConnected = useCallback(() => onChanged(), [onChanged]);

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
        onCall={mayCall && areCallsEnabled ? handleCall : undefined}
        isCallDisabled={isCalling}
        action={
          kinds.length > 0 ? (
            <Button variant="outline" size="sm" onClick={() => setIsAdding(true)}>
              <Icon name="add" size={14} />
              {t("addDevice")}
            </Button>
          ) : undefined
        }
      >
        {kinds.includes("explorer") ? (
          <div className={cn("flex", access.block)}>
            <Button variant="outline" className="min-h-11 sm:self-end" onClick={() => setIsAddingWifi(true)}>
              {t("wifiCode")}
            </Button>
          </div>
        ) : null}
      </ClientSection>
      <WifiCodeDialog isOpen={isAddingWifi} onClose={() => setIsAddingWifi(false)} />
      <AddDeviceDialog isOpen={isAdding} kinds={kinds} onClose={() => setIsAdding(false)} onConnected={handleConnected} />
      <DeviceKidsDialog device={kidsOf} onClose={() => setKidsOf(null)} onSaved={onChanged} />
      <RemoveDeviceDialog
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
    </>
  );
}
