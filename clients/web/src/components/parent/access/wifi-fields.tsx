"use client";

import { useTranslations } from "next-intl";

import { FieldRow } from "@/components/parent/rows";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import type { WifiNetwork } from "@dodi/protocol/device-pairing";

interface WifiFieldsProps {
  wifi: WifiNetwork;
  onChange: (wifi: WifiNetwork) => void;
  isInvalid: boolean;
}

/** A network's name and password, for a code. The caller keeps them in memory only. */
export function WifiFields({ wifi, onChange, isInvalid }: WifiFieldsProps) {
  const t = useTranslations("access");
  const ta = useTranslations("auth");
  return (
    <>
      <FieldRow label={t("deviceWifi")} hint={t("deviceWifiHint")} htmlFor="device-wifi">
        <Input
          id="device-wifi"
          value={wifi.ssid}
          onChange={(e) => onChange({ ...wifi, ssid: e.target.value })}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          aria-invalid={isInvalid}
        />
      </FieldRow>
      <FieldRow label={t("deviceWifiPassword")} hint={t("deviceWifiNote")} htmlFor="device-wifi-password">
        <PasswordInput
          id="device-wifi-password"
          value={wifi.password}
          onChange={(e) => onChange({ ...wifi, password: e.target.value })}
          // Not a login: keep browsers from offering to save it.
          autoComplete="one-time-code"
          aria-invalid={isInvalid}
          showPasswordLabel={ta("showPassword")}
          hidePasswordLabel={ta("hidePassword")}
        />
      </FieldRow>
    </>
  );
}
