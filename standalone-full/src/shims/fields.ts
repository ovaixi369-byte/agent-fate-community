// Standalone replacement for "@hatch/space-sdk/fields" macro.
// On the platform actionFields() expands to per-field input props
// (name/maxLength/...). The copied App.tsx spreads them onto inputs
// that already carry explicit id/aria-label/value/onChange, so an
// empty-props proxy preserves behavior and layout exactly.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function actionFields<T = any>(): any {
  const empty: Record<string, unknown> = {};
  return new Proxy(empty, {
    get: () =>
      new Proxy(empty, {
        get: () => empty,
      }),
  });
}
