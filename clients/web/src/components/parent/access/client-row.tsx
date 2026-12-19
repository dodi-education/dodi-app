"use client";

import { useTranslations } from "next-intl";

import { useDateFormat } from "@/components/providers/date-format-provider";
import { DotSep, Row, RowMain, RowMeta, RowTitle } from "@/components/parent/rows";
import { Icon, type IconName } from "@/components/shared/icon";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useKids } from "@/hooks/use-kids";
import { cn } from "@/lib/utils";
import {
  AGENT_SCOPE_LABEL_KEYS,
  CLIENT_KIND_KEYS,
  canBeCalled,
  clientDisplayName,
  clientStatusKey,
  type AuthorizedClientView,
  type ClientStatusKey,
} from "@dodi/client-state/authorized-clients";
import { normalizeAgentScopes } from "@dodi/protocol/agent-scopes";
import type { AuthorizedClientKind } from "@dodi/types/database";
import { access } from "@dodi/ui-recipes";

const STATUS_BADGE: Record<ClientStatusKey, "blue" | "success" | "gray"> = {
  statusActive: "success",
  statusPending: "blue",
  statusExpired: "gray",
  statusSignedInOnly: "gray",
};

const KIND_ICON: Record<AuthorizedClientKind, IconName> = {
  browser: "lock",
  app: "lock",
  orb: "qrcode",
  explorer: "qrcode",
  agent: "ai",
};

interface ClientRowProps {
  client: AuthorizedClientView;
  isRevoking: boolean;
  onRevoke: (client: AuthorizedClientView) => void;
  onEditKids?: (client: AuthorizedClientView) => void;
  /** Dodi devices: call it. `name` is how the call names it (its kids, or the device). Omit where calling is not offered. */
  onCall?: (client: AuthorizedClientView, name: string) => void;
  /** A call is under way: no second one. */
  isCallDisabled?: boolean;
}

/** One entry of the Access list: name, kind, status, (agents) scopes and expiry, last use, Call, Revoke. */
export function ClientRow({ client, isRevoking, onRevoke, onEditKids, onCall, isCallDisabled }: ClientRowProps) {
  const t = useTranslations("access");
  const tCalls = useTranslations("calls");
  const { formatDateTime, formatDate } = useDateFormat();
  const status = clientStatusKey(client);
  const isAgent = client.kind === "agent";
  const isDevice = client.kind === "orb" || client.kind === "explorer";
  const { kids } = useKids();
  const kidNames = client.kid_ids.flatMap((id) => kids?.find((kid) => kid.id === id)?.display_name ?? []);
  const scopes = isAgent ? normalizeAgentScopes(client.scopes) : [];
  const name = clientDisplayName(client) || (isAgent ? t("unnamedAgent") : isDevice ? t(CLIENT_KIND_KEYS[client.kind]) : t("unknownDevice"));
  // A call is to the people at the device, so it is named after them where the app knows them.
  const callName = kidNames.length > 0 ? kidNames.join(", ") : name;

  return (
    <Row>
      <div className={cn(access.icon, access.webIcon)}>
        <Icon name={KIND_ICON[client.kind]} size={16} />
      </div>
      <RowMain>
        <RowTitle>
          {name}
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
                ? t(status === "statusExpired" ? "expiredOn" : "expiresOn", {
                    date: formatDate(client.expires_at),
                  })
                : t("neverExpires")}
              <DotSep />
            </>
          ) : null}
          {client.last_seen_at
            ? t("lastSeen", { date: formatDateTime(client.last_seen_at) })
            : t("neverSeen")}
        </RowMeta>
      </RowMain>
      {onCall && canBeCalled(client) ? (
        <Button
          variant="outline"
          size="sm"
          className="min-h-11"
          disabled={isCallDisabled}
          aria-label={tCalls("callDevice", { name: callName })}
          onClick={() => onCall(client, callName)}
        >
          <Icon name="phone" size={14} />
          {tCalls("call")}
        </Button>
      ) : null}
      {client.kind === "orb" && onEditKids ? (
        <Button
          variant="outline"
          size="sm"
          className="min-h-11"
          aria-label={`${t("changeAccess")}: ${name}`}
          onClick={() => onEditKids(client)}
        >
          {t("changeAccess")}
        </Button>
      ) : null}
      {client.status !== "revoked" ? (
        <Button
          variant="outline"
          size="sm"
          className="min-h-11"
          disabled={isRevoking}
          aria-label={`${t(isDevice ? "removeDevice" : "revoke")}: ${name}`}
          onClick={() => onRevoke(client)}
        >
          {isRevoking ? t("revoking") : t(isDevice ? "removeDevice" : "revoke")}
        </Button>
      ) : null}
    </Row>
  );
}
