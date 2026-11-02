"use client";

import { useLocale } from "next-intl";
import { usePathname, useRouter } from "next/navigation";

import { Icon } from "@/components/shared/icon";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { defaultLocale, locales, type Locale } from "@/i18n/config";
import { applyLocale } from "@/lib/locale-preference";

const localeLabels: Record<Locale, string> = {
  en: "EN",
  de: "DE",
};

/** The one page family with per-locale URLs: the public game pages. */
const PUBLIC_GAME_PATH_RE = /^\/games\/[^/]+$/;

/**
 * On a public game page — prefixed (/{locale}/games/…) or not (/games/…) —
 * switching the language means NAVIGATING to the sibling URL, default locale
 * unprefixed, others prefixed (mirrors lib/public-game-urls): the language
 * versions are separately addressable pages, and switching should move
 * between them, not vary one URL by cookie. Returns null on app pages, which
 * have no per-locale URLs — there the cookie + refresh flow applies.
 */
function localizedPublicPath(pathname: string, next: Locale): string | null {
  const [, first, ...rest] = pathname.split("/");
  const prefixed = locales.includes(first as Locale);
  const bare = prefixed ? `/${rest.join("/")}` : pathname;
  if (!prefixed && !PUBLIC_GAME_PATH_RE.test(bare)) return null;
  return next === defaultLocale ? bare : `/${next}${bare}`;
}

/**
 * Globe + "EN" ghost button opening the language list. The list is a Radix
 * dropdown, portaled to <body>: a Section card clips its overflow, so an
 * in-place popover in the last row of a card (profile page) was cut off.
 */
export function LanguageSwitcher() {
  const locale = useLocale();
  const router = useRouter();
  const pathname = usePathname();

  function handleSelect(newLocale: Locale) {
    // Cookie (per device) + account (across devices) — see lib/locale-preference.
    applyLocale(newLocale);
    const localizedTarget = localizedPublicPath(pathname, newLocale);
    if (localizedTarget && localizedTarget !== pathname) {
      router.push(localizedTarget);
    }
    // Always refresh, even after a push: a soft navigation re-renders the
    // page but reuses the cached ROOT layout, whose NextIntlClientProvider
    // (the source of useLocale for this switcher and every client component)
    // would otherwise keep serving the old locale until a hard reload.
    router.refresh();
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="flex items-center gap-1 rounded-md px-2 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground data-[state=open]:bg-accent"
          aria-label="Change language"
        >
          <Icon name="globe" className="h-4 w-4" />
          <span className="text-xs font-medium">{localeLabels[locale as Locale]}</span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="min-w-[80px]">
        {locales.map((l) => (
          <DropdownMenuItem
            key={l}
            onSelect={() => handleSelect(l)}
            className={l === locale ? "font-semibold text-primary" : "font-normal"}
          >
            {localeLabels[l]}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
