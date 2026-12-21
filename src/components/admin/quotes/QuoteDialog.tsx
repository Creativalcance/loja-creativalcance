"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";

export default function QuoteDialog({ open, onClose, title, description, children, wide = false }: {
  open: boolean; onClose: () => void; title: string; description?: string; children: ReactNode; wide?: boolean;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!open) {
      if (dialog.open) dialog.close();
      return;
    }
    if (!dialog.open) dialog.showModal();
    const previousOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
    return () => { document.documentElement.style.overflow = previousOverflow; };
  }, [open]);

  return <dialog
    ref={dialogRef}
    onCancel={onClose}
    onClose={onClose}
    aria-labelledby={wide ? "quote-pdf-dialog-title" : "quote-catalog-dialog-title"}
    className={`m-auto max-h-[92dvh] w-[calc(100%_-_1.5rem)] overflow-hidden rounded-2xl bg-white p-0 text-neutral-950 shadow-2xl backdrop:bg-neutral-950/65 ${wide ? "max-w-6xl" : "max-w-3xl"}`}
  >
    <div className="flex items-start justify-between gap-4 border-b border-neutral-200 px-5 py-4 sm:px-6">
      <div>
        <h2 id={wide ? "quote-pdf-dialog-title" : "quote-catalog-dialog-title"} className="text-lg font-semibold">{title}</h2>
        {description ? <p className="mt-1 text-sm leading-6 text-neutral-500">{description}</p> : null}
      </div>
      <button type="button" onClick={onClose} aria-label="Fechar janela" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-neutral-500 transition hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-orange-500">
        <X className="h-5 w-5" aria-hidden="true" />
      </button>
    </div>
    <div className="max-h-[calc(92dvh-6.5rem)] overflow-y-auto overscroll-contain p-5 sm:p-6">{open ? children : null}</div>
  </dialog>;
}
