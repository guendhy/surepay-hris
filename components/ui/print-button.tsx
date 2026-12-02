"use client";

import { Button } from "@/components/ui/primitives";

/** Prints the current page (navigation and action panels are hidden in print). */
export function PrintButton({ label = "Print" }: { label?: string }) {
  return (
    <Button type="button" variant="secondary" size="sm" className="print:hidden" onClick={() => window.print()}>
      {label}
    </Button>
  );
}
