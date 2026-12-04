"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { Menu, X } from "lucide-react";
import type { SiteLocale } from "@/lib/i18n/config";

const labels = {
  pt: ["Menu", "Navegação principal"], en: ["Menu", "Main navigation"],
  fr: ["Menu", "Navigation principale"], es: ["Menú", "Navegación principal"],
  de: ["Menü", "Hauptnavigation"], it: ["Menu", "Navigazione principale"],
};

export default function MobileNavigation({ locale, items }: {
  locale: SiteLocale;
  items: { href: string; label: string }[];
}) {
  const root = useRef<HTMLDetailsElement>(null);
  const pathname = usePathname();
  useEffect(() => { if (root.current) root.current.open = false; }, [pathname]);
  useEffect(() => {
    const dismiss = (event: PointerEvent) => {
      if (root.current && !root.current.contains(event.target as Node)) root.current.open = false;
    };
    const desktop = window.matchMedia("(min-width: 1024px)");
    const resize = () => { if (desktop.matches && root.current) root.current.open = false; };
    document.addEventListener("pointerdown", dismiss);
    desktop.addEventListener("change", resize);
    return () => { document.removeEventListener("pointerdown", dismiss); desktop.removeEventListener("change", resize); };
  }, []);

  return (
    <details ref={root} className="group relative border-t border-[#162334]/10 lg:hidden"
      onKeyDown={(event) => {
        if (event.key === "Escape" && root.current?.open) {
          root.current.open = false;
          root.current.querySelector("summary")?.focus();
        }
      }}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-4 text-sm font-semibold text-[#162334] focus-visible:outline-2 focus-visible:outline-[#e85f00] sm:px-6 [&::-webkit-details-marker]:hidden">
        <Menu aria-hidden="true" className="h-5 w-5 group-open:hidden" />
        <X aria-hidden="true" className="hidden h-5 w-5 group-open:block" />
        {labels[locale][0]}
      </summary>
      <nav aria-label={labels[locale][1]} className="absolute inset-x-0 top-full max-h-[60dvh] overflow-y-auto border-b border-[#162334]/10 bg-white p-3 shadow-xl">
        {items.map(item => (
          <Link key={item.href} href={item.href}
            onClick={() => { if (root.current) root.current.open = false; }}
            className="flex min-h-12 items-center rounded-xl px-4 py-3 text-sm font-semibold text-[#162334] hover:bg-orange-50 focus-visible:outline-2 focus-visible:outline-[#e85f00]">
            {item.label}
          </Link>
        ))}
      </nav>
    </details>
  );
}
