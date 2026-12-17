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
import { useKids } from "@/hooks/use-kids";
import { cn } from "@/lib/utils";
import { saveDeviceKids, type AuthorizedClientView } from "@dodi/client-state/authorized-clients";
import { access } from "@dodi/ui-recipes";

interface DeviceKidsDialogProps {
  device: AuthorizedClientView | null;
  onClose: () => void;
  onSaved: () => void;
}

/** Which children a dodi-bot may talk to. The one it was set up for stays. */
export function DeviceKidsDialog({ device, onClose, onSaved }: DeviceKidsDialogProps) {
  return (
    <Dialog open={device !== null} onOpenChange={(isOpen) => (isOpen ? null : onClose())}>
      <DialogContent className="max-h-[85vh] overflow-y-auto">
        {device ? <DeviceKids key={device.id} device={device} onClose={onClose} onSaved={onSaved} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function DeviceKids({ device, onClose, onSaved }: { device: AuthorizedClientView } & Omit<DeviceKidsDialogProps, "device">) {
  const t = useTranslations("access");
  const tc = useTranslations("common");
  const { kids } = useKids();
  const [selected, setSelected] = useState<readonly string[]>(device.kid_ids);
  const [isSaving, setIsSaving] = useState(false);
  const [hasFailed, setHasFailed] = useState(false);

  async function save(e: React.FormEvent) {
    e.preventDefault();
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
    <>
      <DialogHeader>
        <DialogTitle>{t("deviceKidsTitle")}</DialogTitle>
        <DialogDescription>{t("deviceKidsDesc")}</DialogDescription>
      </DialogHeader>
      <form onSubmit={save} className="-mx-6">
        {(kids ?? []).map((kid) => (
          <FieldRow key={kid.id} label={kid.display_name} htmlFor={`device-kid-${kid.id}`}>
            <Switch
              id={`device-kid-${kid.id}`}
              checked={selected.includes(kid.id)}
              disabled={kid.id === device.kid_ids[0]}
              onCheckedChange={(isOn) =>
                setSelected(isOn ? [...selected, kid.id] : selected.filter((id) => id !== kid.id))
              }
            />
          </FieldRow>
        ))}
        <div className={cn("flex", access.block)}>
          {hasFailed ? (
            <p role="alert" className={access.error}>
              {t("deviceKidsFailed")}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" className="min-h-11" disabled={isSaving} onClick={onClose}>
              {tc("cancel")}
            </Button>
            <Button type="submit" className="min-h-11" disabled={isSaving}>
              {isSaving ? t("memberSaving") : tc("save")}
            </Button>
          </DialogFooter>
        </div>
      </form>
    </>
  );
}
