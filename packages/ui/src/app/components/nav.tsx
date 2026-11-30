import { Settings, StickyNote } from "lucide-react";

import { SeedMark } from "@/app/components/logo";
import { UpdateLine } from "@/app/components/updates";
import { ThemeToggle } from "@/app/theme";
import { KbdChip } from "@/ds/index";
import { cn } from "@/lib/cn";
import { hrefOf, useLinkHandler, type Route } from "@/lib/router";

/**
 * The side rail: the mark and name, the search button, and the screens with
 * Settings among them. When a screen needs a count beside its link, show it
 * as a plain number in muted text: a number is enough. At the foot, one line
 * when a plugin update is out (UpdateLine), then where the app listens and
 * the theme toggle.
 *
 * LINKS is also what the Cmd+K palette lists, so a new screen is added once.
 */

export const LINKS: Array<{ route: Route; label: string; icon: typeof Settings }> = [
  { route: { name: "notes" }, label: "Notes", icon: StickyNote },
  { route: { name: "settings" }, label: "Settings", icon: Settings },
];

export function Rail({ current, onSearch }: { current: Route; onSearch?: () => void }) {
  const onLink = useLinkHandler();

  return (
    <nav aria-label="Screens" className="bg-sidebar border-sidebar-border flex w-56 shrink-0 flex-col border-r">
      <a href="/" onClick={onLink} className="text-sidebar-foreground flex items-center gap-2 px-4 py-4">
        <SeedMark className="text-primary size-7 shrink-0" />
        <span className="font-heading text-base font-semibold tracking-tight">Seedling</span>
      </a>

      {onSearch ? (
        <button
          type="button"
          onClick={onSearch}
          className="text-muted-foreground hover:bg-sidebar-accent border-sidebar-border mx-3 mb-3 flex items-center justify-between rounded-md border px-2.5 py-1.5 text-sm"
        >
          <span>Search</span>
          <span className="flex gap-1">
            <KbdChip>Cmd</KbdChip>
            <KbdChip>K</KbdChip>
          </span>
        </button>
      ) : null}

      <ul className="space-y-0.5 px-2">
        {LINKS.map((link) => {
          const active = current.name === link.route.name;
          return (
            <li key={link.label}>
              <a
                href={hrefOf(link.route)}
                onClick={onLink}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex items-center gap-2.5 rounded-md px-2.5 py-2 text-sm",
                  active
                    ? "bg-sidebar-accent text-sidebar-accent-foreground font-medium"
                    : "text-muted-foreground hover:bg-sidebar-accent/60",
                )}
              >
                <link.icon className="size-4" aria-hidden />
                <span className="flex-1">{link.label}</span>
              </a>
            </li>
          );
        })}
      </ul>

      <div className="mt-auto space-y-2 px-2 pt-3">
        <UpdateLine />
      </div>

      <div className="flex items-center justify-between p-3 px-4">
        <span className="text-muted-foreground text-xs">Local only, 127.0.0.1</span>
        <ThemeToggle />
      </div>
    </nav>
  );
}
