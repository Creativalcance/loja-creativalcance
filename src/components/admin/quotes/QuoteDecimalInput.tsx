"use client";

import { useState, type InputHTMLAttributes } from "react";
import { quoteFieldClass } from "./QuoteUi";

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type" | "onFocus" | "onBlur"> & {
  value: number | null;
  onChange: (value: number) => void;
  decimals?: number;
};

export default function QuoteDecimalInput({ value, onChange, decimals = 2, className = "", ...props }: Props) {
  const [draft, setDraft] = useState<string | null>(null);
  const display = value === null || !Number.isFinite(value) ? "" : String(Number(value.toFixed(decimals))).replace(".", ",");

  return <input
    {...props}
    type="text"
    inputMode="decimal"
    autoComplete="off"
    value={draft ?? display}
    className={`${quoteFieldClass} tabular-nums ${className}`}
    onFocus={(event) => {
      setDraft(display);
      event.currentTarget.select();
    }}
    onChange={(event) => {
      const next = event.target.value.replace(/\s/g, "");
      if (!/^-?\d*(?:[.,]\d*)?$/.test(next) || next.length > 22) return;
      if ((next.split(/[.,]/)[1]?.length ?? 0) > decimals) return;
      setDraft(next);
      const number = Number(next.replace(",", "."));
      onChange(Number.isFinite(number) ? number : 0);
    }}
    onBlur={() => setDraft(null)}
  />;
}
