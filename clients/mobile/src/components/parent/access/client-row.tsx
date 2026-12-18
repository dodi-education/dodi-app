import { View } from "react-native";
import { useTranslations } from "use-intl";
import {
  AGENT_SCOPE_LABEL_KEYS,
  CLIENT_KIND_KEYS,
  clientDisplayName,
  clientStatusKey,
  type AuthorizedClientView,
  type ClientStatusKey,
} from "@dodi/client-state/authorized-clients";
import { normalizeAgentScopes } from "@dodi/protocol/agent-scopes";
import type { AuthorizedClientKind } from "@dodi/types/database";
import { access } from "@dodi/ui-recipes";

import { DotSep, Row, RowMain, RowMeta, RowTitle, RowTitleText } from "@/components/parent/rows";
import { Badge, Button, Icon, type IconName } from "@/components/ui";
import { useAccountDateFormat } from "@/lib/date-format";
import { useKids } from "@/lib/use-kids";

const STATUS_BADGE: Record<ClientStatusKey, "blue" | "success" | "gray"> = {
  statusActive: "success",
  statusPending: "blue",
  statusExpired: "gray",
  statusSignedInOnly: "gray",
};

const KIND_ICON: Record<AuthorizedClientKind, IconName> = {
  browser: "lock",
  app: "lock",
  globe: "qrcode",
  explorer: "qrcode",
  agent: "ai",
};

interface ClientRowProps {
  client: AuthorizedClientView;
  isRevoking: boolean;
  onRevoke: (client: AuthorizedClientView) => void;
  onEditKids?: (client: AuthorizedClientView) => void;
}

/** One entry of the Access list (web: access/client-row): name, kind, status, scopes, last use, Revoke. */
export function ClientRow({ client, isRevoking, onRevoke, onEditKids }: ClientRowProps) {
  const t = useTranslations("access");
  const { formatDateTime, formatDate } = useAccountDateFormat();
  const status = clientStatusKey(client);
  const isAgent = client.kind === "agent";
  const isDevice = client.kind === "globe" || client.kind === "explorer";
  const { kids } = useKids();
  const kidNames = client.kid_ids.flatMap((id) => kids?.find((kid) => kid.id === id)?.display_name ?? []);
  const scopes = isAgent ? normalizeAgentScopes(client.scopes) : [];
  const name = clientDisplayName(client) || (isAgent ? t("unnamedAgent") : isDevice ? t(CLIENT_KIND_KEYS[client.kind]) : t("unknownDevice"));

  return (
    <Row>
      <View className={access.icon}>
        <Icon name={KIND_ICON[client.kind]} size={16} color="primary" />
      </View>
      <RowMain>
        <RowTitle>
          <RowTitleText>{name}</RowTitleText>
          <Badge variant={STATUS_BADGE[status]}>{t(status)}</Badge>
        </RowTitle>
        {isAgent ? (
          <RowMeta>
            {scopes.length > 0
              ? scopes.map((scope) => t(AGENT_SCOPE_LABEL_KEYS[scope].title)).join(", ")
              : t("noScopesGranted")}
          </RowMeta>
        ) : null}
        {kidNames.length > 0 ? <RowMeta>{t("deviceKids", { names: kidNames.join(", ") })}</RowMeta> : null}
        <RowMeta>
          {t(CLIENT_KIND_KEYS[client.kind])}
          <DotSep />
          {client.user_email ? (
            <>
              {client.user_email}
              <DotSep />
            </>
          ) : null}
          {isAgent ? (
            <>
              {client.expires_at
                ? t(status === "statusExpired" ? "expiredOn" : "expiresOn", { date: formatDate(client.expires_at) })
                : t("neverExpires")}
              <DotSep />
            </>
          ) : null}
          {client.last_seen_at ? t("lastSeen", { date: formatDateTime(client.last_seen_at) }) : t("neverSeen")}
        </RowMeta>
      </RowMain>
      {client.kind === "globe" && onEditKids ? (
        <Button
          variant="outline"
          size="sm"
          accessibilityLabel={`${t("changeAccess")}: ${name}`}
          onPress={() => onEditKids(client)}
        >
          {t("changeAccess")}
        </Button>
      ) : null}
      {client.status !== "revoked" ? (
        <Button
          variant="outline"
          size="sm"
          disabled={isRevoking}
          accessibilityLabel={`${t(isDevice ? "removeDevice" : "revoke")}: ${name}`}
          onPress={() => onRevoke(client)}
        >
          {isRevoking ? t("revoking") : t(isDevice ? "removeDevice" : "revoke")}
        </Button>
      ) : null}
    </Row>
  );
}
