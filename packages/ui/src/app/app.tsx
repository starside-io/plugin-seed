import { useCallback, useMemo, useState } from "react";

import { LINKS, Rail } from "@/app/components/nav";
import { Palette, usePaletteShortcut, type PaletteCommand } from "@/app/components/palette";
import { Notes } from "@/app/screens/notes";
import { Settings } from "@/app/screens/settings";
import { hrefOf, useRoute } from "@/lib/router";

export function App() {
  const route = useRoute();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const openPalette = useCallback(() => setPaletteOpen(true), []);
  usePaletteShortcut(openPalette);

  const commands = useMemo<PaletteCommand[]>(
    () =>
      LINKS.map((link) => ({
        key: link.route.name,
        label: link.label,
        hint: "Screen",
        icon: <link.icon className="size-4" aria-hidden />,
        href: hrefOf(link.route),
      })),
    [],
  );

  return (
    <div className="bg-background text-foreground flex h-full overflow-hidden">
      <Rail current={route} onSearch={openPalette} />

      {/*
        relative: an absolutely positioned descendant takes main as its
        containing block, so it scrolls inside main instead of growing the
        document under the rail.
      */}
      <main className="relative min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-6xl p-6 lg:p-8">
          {route.name === "notes" ? <Notes /> : null}
          {route.name === "settings" ? <Settings /> : null}
          {route.name === "unknown" ? (
            <div className="py-20 text-center">
              <h1 className="font-heading text-xl font-semibold">Nothing at {route.path}</h1>
              <p className="text-muted-foreground mt-1 text-sm">The rail on the left has everywhere there is to go.</p>
            </div>
          ) : null}
        </div>
      </main>

      <Palette open={paletteOpen} onClose={() => setPaletteOpen(false)} commands={commands} />
    </div>
  );
}
