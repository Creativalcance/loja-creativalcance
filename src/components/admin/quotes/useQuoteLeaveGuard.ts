"use client";

import { useEffect } from "react";

export default function useQuoteLeaveGuard(unsaved: boolean) {
  useEffect(() => {
    if (!unsaved) return;
    let leaving = false;
    const confirmLeave = () => window.confirm("Existem alterações por guardar neste orçamento. Pretende sair sem as guardar?");
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (leaving) return;
      event.preventDefault();
      event.returnValue = "";
    };
    const click = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as Element | null)?.closest<HTMLAnchorElement>("a[href]");
      if (!anchor || anchor.target === "_blank" || anchor.hasAttribute("download")) return;
      const url = new URL(anchor.href, window.location.href);
      if (!/^https?:$/.test(url.protocol) || (url.pathname === window.location.pathname && url.search === window.location.search && url.origin === window.location.origin)) return;
      if (!confirmLeave()) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      leaving = true;
      window.setTimeout(() => { leaving = false; }, 1200);
    };
    type NavigateEvent = Event & { navigationType?: string };
    const navigation = (window as Window & {
      navigation?: {
        addEventListener: (type: "navigate", listener: (event: NavigateEvent) => void) => void;
        removeEventListener: (type: "navigate", listener: (event: NavigateEvent) => void) => void;
      };
    }).navigation;
    const navigate = (event: NavigateEvent) => {
      if (event.navigationType === "traverse" && event.cancelable && !leaving && !confirmLeave()) event.preventDefault();
    };
    window.addEventListener("beforeunload", beforeUnload);
    document.addEventListener("click", click, true);
    navigation?.addEventListener("navigate", navigate);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      document.removeEventListener("click", click, true);
      navigation?.removeEventListener("navigate", navigate);
    };
  }, [unsaved]);
}
