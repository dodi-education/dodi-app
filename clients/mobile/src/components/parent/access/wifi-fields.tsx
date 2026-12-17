import { useTranslations } from "use-intl";
import type { WifiNetwork } from "@dodi/protocol/device-pairing";
import { section } from "@dodi/ui-recipes";

import { FieldRow } from "@/components/parent/rows";
import { Input, PasswordInput } from "@/components/ui";

interface WifiFieldsProps {
  wifi: WifiNetwork;
  onChange: (wifi: WifiNetwork) => void;
}

/** A network's name and password, for a code (web: access/wifi-fields). The caller keeps them in memory only. */
export function WifiFields({ wifi, onChange }: WifiFieldsProps) {
  const t = useTranslations("access");
  const ta = useTranslations("auth");
  return (
    <>
      <FieldRow label={t("deviceWifi")} hint={t("deviceWifiHint")} className={section.divider}>
        <Input
          accessibilityLabel={t("deviceWifi")}
          value={wifi.ssid}
          onChangeText={(ssid) => onChange({ ...wifi, ssid })}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
        />
      </FieldRow>
      <FieldRow label={t("deviceWifiPassword")} hint={t("deviceWifiNote")} className={section.divider}>
        <PasswordInput
          accessibilityLabel={t("deviceWifiPassword")}
          value={wifi.password}
          onChangeText={(password) => onChange({ ...wifi, password })}
          // Not a login: keep password managers from offering to save it.
          autoComplete="off"
          textContentType="none"
          importantForAutofill="no"
          showPasswordLabel={ta("showPassword")}
          hidePasswordLabel={ta("hidePassword")}
        />
      </FieldRow>
    </>
  );
}
