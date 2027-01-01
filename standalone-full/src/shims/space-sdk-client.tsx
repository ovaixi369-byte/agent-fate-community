// Standalone replacement for "@hatch/space-sdk/client".
import type { CSSProperties } from "react";

// In the space this paints over the hosting chrome's safe-area strip.
// Standalone has no hosting chrome; keep an equivalent top scrim using
// the device safe-area inset so layout matches on notched phones.
export function SafeAreaTopScrim({ backgroundColor }: { backgroundColor?: string }) {
  const style: CSSProperties = {
    position: "fixed",
    top: 0,
    left: 0,
    right: 0,
    height: "env(safe-area-inset-top)",
    background: backgroundColor ?? "transparent",
    zIndex: 60,
    pointerEvents: "none",
  };
  return <div aria-hidden="true" style={style} />;
}

export type ApiRequest<T, K extends keyof T> = Parameters<
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  Extract<T[K], { handler: any }>["handler"]
>[1];
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ApiResponse<T, K extends keyof T> = Awaited<
  ReturnType<Extract<T[K], { handler: any }>["handler"]>
>;
