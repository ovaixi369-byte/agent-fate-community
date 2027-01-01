import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type CSSProperties } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "./shims/space-sdk-client";
import { actionFields } from "./shims/fields";
import type { Actions } from "../server/actions";
import { api, type ApiResponse } from "./api";
import { ApiConfigPanel } from "./ApiConfigPanel";
// Liquid Glass UI (bilalgursen/liquid-glass, MIT): component files
// copied verbatim into ./components/liquid-glass/ per the kit's own
// skill rules — customised only through documented props/className.
// Scroll-stable round (user 2027-01-01: 每次滑动老是会变）: large
// faces — board columns, assign form, work-log/overview panels,
// roster/rule/token/health cards, task cards + sub-panels, the
// work-log title bar — are stable fixed-colour faces (theme.css,
// no backdrop-filter, no canvas), so scrolling can never recolour
// them. Real WebGL lenses remain only on small controls and
// popups: status-strip selected cell, fold toggles, badges, count
// pills, card/board buttons, picker triggers, form inputs, tabs,
// toast, viewer dock and modal sheets. Every lens acquires its
// canvas from the single global registry below (resident 12 +
// reserve 4 budget, same-colour CSS twin, grant locked for the
// whole visibility stint) — kit components are imported under
// Kit* names and rendered only by slot-holding wrappers. Scene
// pins/bubbles (gloss only, locked artwork), the two 人工审核/
// 关键任务 switches (user-locked v196 CSS face, kit spring
// motion), tiny chips/dots/avatars and log rows stay non-lens.
// Without WebGL2 each surface keeps its CSS twin; reduced motion
// freezes the glass (kit behaviour).
import { GlassButton as KitGlassButton, type GlassButtonProps as KitGlassButtonProps } from "./components/liquid-glass/glass-button";
import { GlassTabs as KitGlassTabs, type GlassTabsProps as KitGlassTabsProps } from "./components/liquid-glass/glass-tabs";
import { GlassInput as KitGlassInput, type GlassInputProps as KitGlassInputProps } from "./components/liquid-glass/glass-input";
import { GlassLayer, type GlassOptics } from "./components/liquid-glass/glass-layer";
// The kit Switch's own spring integrator + press spring (MIT,
// copied verbatim above): the 人工审核/关键任务 switches keep
// their v199 CSS appearance but move on these exact physics.
import { PRESS, saturate, stepSpring, type Spring } from "./components/liquid-glass/controls/glass/physics";

// ===== Global glass-canvas budget: resident 12 + reserve 4 =====
// EVERY WebGL lens surface in the space acquires its canvas from
// this one registry before it may mount a kit component; there is
// no other path to a glass canvas, and large faces never ask for
// one at all (fixed-colour faces in theme.css). Budget: at most
// GLASS_CANVAS_CAP (16) granted canvases at any instant — the
// cap is back to the pre-panel-lens 16 because every remaining
// canvas is a small control, never a large face — of which
// surfaces below the reserve priority may hold at most
// GLASS_RESIDENT_CAP (12), enough for every small control on a
// phone screen at once, so none of them degrades in normal use.
// The other 4 slots stay free for the
// floating capsule (100), an open modal/picker (100), the toast
// (96) and the P0 status-strip selected cell / viewer dock (90),
// so a popup never has to revoke a resident surface to draw.
// Priority ladder (small controls only):
//   100 capsule / modal sheet / picker panel / dependency 完成
//    96 notice toast
//    90 P0 status-strip selected cell / viewer dock
//    88 picker triggers （指派给 / 依赖任务）
//    86 main buttons / form inputs / tabs
//    85 fold toggles （展开其余X人/条/项）
//    84 badges + header count pills
//    82 task-card / board action buttons
// Over budget a surface renders its CSS twin: same element,
// semantics, handlers, gestures and size, only the refraction
// canvas is absent. Twins are fixed-colour faces (no
// backdrop-filter anywhere on a switching surface) and lens tints
// are near-opaque same-colour calibrations (CALIBRATED_GLASS), so
// lens and twin land on the same tone.
//
// Scroll stability （滑动不变色， user 2027-01-01): a surface's
// grant decision is LOCKED for its whole visibility stint. The
// decision is made when its anchor first comes within 180px of
// the viewport — normally before the surface itself is on screen
// — and then never changes while it stays in that band: no
// scroll freeze/restore staging, no preemption, no settle-time
// remount, so nothing the user can see ever swaps rendering mode
// mid-scroll or on scroll-stop. Leaving the band releases the
// slot and unlocks; re-entering decides afresh, again offscreen.
// The only exception is a priority-100 popup that finds even the
// reserve full (capsule + strip + toast + modal at once): it may
// revoke the lowest-priority resident, which sits behind the
// modal backdrop at that moment, and that surface re-decides
// once the popup closes. The 3s status poll / status mapping are
// untouched: granted entries persist across re-renders.
//
// Performance: the kit engine caps DPR at 2; small surfaces run
// higher clearBlur mip levels (shader-side downsampling) and a
// frost blur. Diagnostics: <html data-glass-*> mirrors cap/
// active/peak/resident/reserve/degraded/scrolling and the
// frame-time median/p95 sampled across scrolling (rAF deltas,
// sampler runs only while scrolling and 2.5s after first mount);
// window.__glassRegistry.stats()/frameStats()/setCap(n) lets a
// probe read the live counts or force the cap down to verify the
// degradation path — setCap only moves this same registry limit,
// it cannot bypass it, and locked grants are honoured until
// their surface leaves the band.
const GLASS_CANVAS_CAP = 16;
const GLASS_RESIDENT_CAP = 12;
const GLASS_RESERVE_PRIORITY = 90;
type GlassEntry = {
  cost: number;
  priority: number;
  seq: number;
  visible: boolean;
  granted: boolean;
  // Locked grant decision for the current visibility stint:
  // null = undecided (outside the 180px band), true/false = lens
  // or fixed twin until the surface leaves the band.
  locked: boolean | null;
  anchor: Element;
  guard: "host" | "next";
  kind: string;
  notify: (granted: boolean) => void;
};
const glassRegistry = new Set<GlassEntry>();
let glassCap = GLASS_CANVAS_CAP;
let glassSeq = 0;
let glassPeak = 0;
let pageScrolling = false;
let scrollIdleTimer: number | null = null;
let scrollWatcherOn = false;
// Frame-time sampler (scroll + staged restore + first mount).
let frameDeltas: number[] = [];
let frameRaf: number | null = null;
let frameLast = 0;
let frameStopTimer: number | null = null;
let frameStatsCache = { samples: 0, medianMs: 0, p95Ms: 0, maxMs: 0 };

function computeFrameStats() {
  if (frameDeltas.length === 0) return frameStatsCache;
  const sorted = [...frameDeltas].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
  frameStatsCache = {
    samples: sorted.length,
    medianMs: Math.round(at(0.5) * 10) / 10,
    p95Ms: Math.round(at(0.95) * 10) / 10,
    maxMs: Math.round((sorted[sorted.length - 1] ?? 0) * 10) / 10,
  };
  return frameStatsCache;
}
function startFrameSampler(stopAfterMs?: number) {
  if (typeof window === "undefined") return;
  if (frameStopTimer !== null) window.clearTimeout(frameStopTimer);
  frameStopTimer = stopAfterMs === undefined ? null : window.setTimeout(stopFrameSampler, stopAfterMs);
  if (frameRaf !== null) return;
  frameLast = performance.now();
  const tick = (now: number) => {
    const delta = now - frameLast;
    frameLast = now;
    if (delta > 0 && delta < 250) {
      frameDeltas.push(delta);
      if (frameDeltas.length > 900) frameDeltas.splice(0, frameDeltas.length - 900);
    }
    frameRaf = window.requestAnimationFrame(tick);
  };
  frameRaf = window.requestAnimationFrame(tick);
}
function stopFrameSampler() {
  if (frameRaf !== null) window.cancelAnimationFrame(frameRaf);
  frameRaf = null;
  if (frameStopTimer !== null) window.clearTimeout(frameStopTimer);
  frameStopTimer = null;
  computeFrameStats();
  publishGlassStats();
}
function glassActiveCount(): number {
  let n = 0;
  glassRegistry.forEach((e) => { if (e.granted) n += e.cost; });
  return n;
}
function glassStats() {
  let visible = 0;
  let granted = 0;
  let resident = 0;
  let reserve = 0;
  const byKind: Record<string, number> = {};
  glassRegistry.forEach((e) => {
    if (e.visible) visible += 1;
    if (e.granted) {
      granted += 1;
      if (e.priority >= GLASS_RESERVE_PRIORITY) reserve += e.cost;
      else resident += e.cost;
      if (e.kind) byKind[e.kind] = (byKind[e.kind] ?? 0) + e.cost;
    }
  });
  return {
    cap: glassCap,
    residentCap: GLASS_RESIDENT_CAP,
    active: glassActiveCount(),
    peak: glassPeak,
    granted,
    visible,
    registered: glassRegistry.size,
    degraded: visible - granted,
    resident,
    reserve,
    scrolling: pageScrolling,
    byKind,
    frame: computeFrameStats(),
  };
}
function publishGlassStats() {
  if (typeof document === "undefined") return;
  const s = glassStats();
  const root = document.documentElement;
  root.dataset.glassCap = String(s.cap);
  root.dataset.glassActive = String(s.active);
  root.dataset.glassPeak = String(s.peak);
  root.dataset.glassResident = String(s.resident);
  root.dataset.glassReserve = String(s.reserve);
  root.dataset.glassDegraded = String(s.degraded);
  root.dataset.glassScrolling = s.scrolling ? "1" : "0";
  root.dataset.glassFrameMedian = String(s.frame.medianMs);
  root.dataset.glassFrameP95 = String(s.frame.p95Ms);
  root.dataset.glassFrameSamples = String(s.frame.samples);
}
function rebalanceGlass() {
  // Locked decisions stand for the whole visibility stint; only
  // undecided in-band surfaces are decided here, in priority
  // order, against the budget the locked grants already hold.
  let used = 0;
  let residentUsed = 0;
  glassRegistry.forEach((e) => {
    if (!e.visible) {
      e.locked = null;
      return;
    }
    if (e.locked === true) {
      used += e.cost;
      if (e.priority < GLASS_RESERVE_PRIORITY) residentUsed += e.cost;
    }
  });
  const undecided = [...glassRegistry]
    .filter((e) => e.visible && e.locked === null)
    .sort((a, b) => b.priority - a.priority || a.seq - b.seq);
  for (const e of undecided) {
    const resident = e.priority < GLASS_RESERVE_PRIORITY;
    if (used + e.cost <= glassCap && (!resident || residentUsed + e.cost <= GLASS_RESIDENT_CAP)) {
      e.locked = true;
      used += e.cost;
      if (resident) residentUsed += e.cost;
      continue;
    }
    if (e.priority >= 100) {
      // Popup with even the reserve full: revoke the
      // lowest-priority locked resident (behind the modal
      // backdrop right now) and unlock it so it re-decides when
      // the popup closes. Never revoke another reserve surface.
      const victim = [...glassRegistry]
        .filter((v) => v !== e && v.visible && v.locked === true && v.priority < GLASS_RESERVE_PRIORITY)
        .sort((a, b) => a.priority - b.priority || b.seq - a.seq)[0];
      if (victim && used - victim.cost + e.cost <= glassCap) {
        victim.locked = null;
        used += e.cost - victim.cost;
        residentUsed -= victim.cost;
        e.locked = true;
        continue;
      }
    }
    e.locked = false;
  }
  glassPeak = Math.max(glassPeak, used);
  glassRegistry.forEach((e) => {
    const granted = e.visible && e.locked === true;
    if (granted !== e.granted) {
      e.granted = granted;
      e.notify(granted);
    }
  });
  publishGlassStats();
}
function watchPageScroll() {
  if (scrollWatcherOn || typeof window === "undefined") return;
  scrollWatcherOn = true;
  // Capture mount frame times for the first 2.5s as the baseline.
  startFrameSampler(2500);
  // Scroll state only drives the frame sampler now: grant
  // decisions are locked per visibility stint (see above), so
  // scrolling itself never grants, revokes or restores a canvas.
  window.addEventListener("scroll", () => {
    if (!pageScrolling) {
      pageScrolling = true;
      frameDeltas = [];
      startFrameSampler();
      publishGlassStats();
    }
    if (scrollIdleTimer !== null) window.clearTimeout(scrollIdleTimer);
    scrollIdleTimer = window.setTimeout(() => {
      pageScrolling = false;
      publishGlassStats();
      startFrameSampler(650);
    }, 160);
  }, { passive: true, capture: true });
  (window as unknown as { __glassRegistry?: unknown }).__glassRegistry = {
    stats: glassStats,
    frameStats: computeFrameStats,
    setCap: (n: number) => {
      glassCap = Math.max(0, Math.floor(n));
      rebalanceGlass();
      return glassStats();
    },
  };
}
// Slot hook: renders a 1px anchor at the control's own position;
// the registry decides lens-vs-twin when that anchor first comes
// within 180px vertically of the viewport and locks the decision
// until it leaves the band (see the budget comment). `guard` is
// kept for call-site clarity — "host" for surfaces whose canvas
// lives inside the host element the anchor sits in, "next" for
// wrappers whose control is the anchor's next sibling. `kind`
// names the surface family for diagnostics (byKind counts).
function useGlassSlot(priority: number, cost = 1, guard: "host" | "next" = "next", enabled = true, kind = "") {
  const anchorRef = useRef<HTMLSpanElement | null>(null);
  const [granted, setGranted] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    watchPageScroll();
    const anchor = anchorRef.current;
    if (!anchor || typeof IntersectionObserver === "undefined") return;
    const entry: GlassEntry = {
      cost, priority, seq: glassSeq++, visible: false, granted: false,
      locked: null, anchor, guard, kind, notify: setGranted,
    };
    glassRegistry.add(entry);
    const io = new IntersectionObserver((entries) => {
      entry.visible = entries[entries.length - 1]?.isIntersecting ?? false;
      rebalanceGlass();
    }, { rootMargin: "180px 0px 180px 0px" });
    io.observe(anchor);
    return () => {
      io.disconnect();
      glassRegistry.delete(entry);
      rebalanceGlass();
    };
    // Priority/cost/kind are fixed per mounted control at every call site.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const anchor = (
    <span
      ref={anchorRef}
      aria-hidden="true"
      data-glass-anchor=""
      style={{ position: "absolute", width: 1, height: 1, opacity: 0, pointerEvents: "none" }}
    />
  );
  return { granted, anchor };
}

// A still lens surface for a host that must not swell or pull
// (strip cell, dialog sheet, picker panel, fold toggle, badge):
// refraction + rim light only, geometry and gestures untouched.
// Without a slot the host keeps its fixed-colour CSS twin. Every
// tint here is near-opaque (scroll-stable round): a translucent
// lens re-snapshots the backdrop on scroll-settle and visibly
// recolours, which is exactly what the user kept seeing. An
// explicit tint also disables the kit's over-text 85% black
// cover (the user-reported pure-black blocks).
const CLEAR_GLASS_TINT = 0.88;
const HAZE_TINT = "#333c44";
const CLEAR_GLASS_OPTICS: GlassOptics = {
  tintColor: HAZE_TINT,
  saturation: 1.15,
  borderColor: "#ffffff",
  borderAlpha: 0.16,
  dark: { tint: CLEAR_GLASS_TINT, tintColor: HAZE_TINT, borderColor: "#ffffff", borderAlpha: 0.16 },
};
// Large-panel flat edges (user 2027-01-01: task board and the
// double-tap status sheet grew vertical light columns down both
// sides — same fault the profile sheet had, now fixed space-wide
// for every large face). On a tall/wide lens the rim line, fresnel
// glow, mirrored neighbour band, top reflection, inner shading
// band and warm caustic all run the full height of the left/right
// edges and read as light columns, so every one of those edge
// terms is zero here; dispersion (rim colour split) too, and no
// pointer/cursor light can rake along an edge. The edge bend is
// narrowed (bendDepth 0.5, bendCurve 2.2) so refraction hugs the
// hairline instead of washing a wide bright band inside it, while
// the centre keeps its frost/tint refraction untouched
// (refraction itself stays at the kit default). What remains is
// one uniform 1px hairline (borderAlpha at each call family) and
// the face's overall tint — no vertical light anywhere. Small
// buttons/capsules/badges keep their rim highlight: at capsule
// height it cannot form a column.
const FLAT_EDGE_OPTICS: Partial<GlassOptics> = {
  rim: 0,
  fresnel: 0,
  mirror: 0,
  reflection: 0,
  caustic: 0,
  inner: 0,
  dispersion: 0,
  bendDepth: 0.5,
  bendCurve: 2.2,
  pointerLight: false,
  cursorLight: false,
};
// Default modal face (status-switch sheet, log detail, pickers,
// gate/review sheets — every kind="modal" surface without a
// calibrated family): clear glass with flat edges, uniform
// hairline only.
const FLAT_CLEAR_OPTICS: GlassOptics = {
  ...CLEAR_GLASS_OPTICS,
  borderAlpha: 0.12,
  borderWidth: 1,
  ...FLAT_EDGE_OPTICS,
  dark: { tint: 0.92, tintColor: "#333b42", borderColor: "#ffffff", borderAlpha: 0.12 },
};
// Flat variant for the tall member-profile sheet: every rim/edge
// light term is zero, no bend, no dispersion — only the uniform
// haze tint and one even 1px hairline remain, so no vertical
// light columns can run down its edges (user 2027-01-01).
const SOFT_GLASS_OPTICS: GlassOptics = {
  tintColor: "#2e353c",
  saturation: 1.05,
  borderColor: "#ffffff",
  borderAlpha: 0.10,
  borderWidth: 1,
  refraction: 0,
  dispersion: 0,
  clearBlurEdge: 0.35,
  rim: 0,
  fresnel: 0,
  mirror: 0,
  reflection: 0,
  caustic: 0,
  inner: 0,
  light: 0.35,
  pointerLight: false,
  cursorLight: false,
  dark: { tint: 0.92, tintColor: "#2e353c", borderColor: "#ffffff", borderAlpha: 0.10 },
};
// Same-colour calibrated families (small controls + popups only;
// large faces are fixed-colour CSS with no lens family at all).
// Each family's tint colour/cover is solved against its CSS
// twin's recipe in theme.css so the settled canvas centre
// composites to the twin centre colour (target RGB difference
// <= 3/255 at probe sample points), and every cover is
// near-opaque so a backdrop re-snapshot cannot move the centre:
//   fold/badge  twin .fixed-glass (avg rgb(42,49,55) at 0.94)
//   hazeBadge   twin .haze-fixed-badge (rgb(70,80,89) at 0.92)
//   taskAction  twin .task-action-btn over the fixed card face
//   strong      twin .liquid-glass-strong fixed face (toast/dock)
//   modal       same fixed face, flat edges (sheets/pickers)
// Small families run higher clearBlur mip levels + frost blur
// (shader downsampling); modal sheets run frost blur so the
// backdrop picture is a soft wash, never a sharp re-render.
type CalibratedGlass = { tint: number; blur: number; optics: GlassOptics };
const calibrated = (tint: number, tintColor: string, extra: Partial<GlassOptics> = {}, blur = 0): CalibratedGlass => ({
  tint,
  blur,
  optics: {
    tintColor,
    saturation: 1.05,
    borderColor: "#ffffff",
    borderAlpha: 0.16,
    ...extra,
    dark: { tint, tintColor, borderColor: "#ffffff", borderAlpha: extra.borderAlpha ?? 0.16 },
  },
});
const CALIBRATED_GLASS = {
  fold: calibrated(0.93, "#2a3238", { clearBlur: 0.9, clearBlurEdge: 1.7 }, 3),
  badge: calibrated(0.93, "#2a3238", { clearBlur: 1.1, clearBlurEdge: 1.9 }, 4),
  hazeBadge: calibrated(0.93, "#48525b", { clearBlur: 1.1, clearBlurEdge: 1.9 }, 4),
  taskAction: calibrated(0.93, "#282e34", { clearBlur: 0.9, clearBlurEdge: 1.7, borderAlpha: 0.18 }, 3),
  strong: calibrated(0.95, "#333b42", { saturation: 1.15, borderAlpha: 0.18 }, 8),
  modal: calibrated(0.95, "#333b42", { saturation: 1.15, borderAlpha: 0.14, borderWidth: 1, ...FLAT_EDGE_OPTICS }, 8),
} as const;
type GlassFamily = keyof typeof CALIBRATED_GLASS;
function GlassSurfaceLayer({ priority = 80, soft = false, kind = "", family, optics }: {
  priority?: number; soft?: boolean; kind?: string;
  family?: GlassFamily; optics?: GlassOptics;
}) {
  const { granted, anchor } = useGlassSlot(priority, 1, "host", true, kind || family || "surface");
  const cal = family ? CALIBRATED_GLASS[family] : null;
  return (
    <>
      {anchor}
      {granted && (
        <GlassLayer
          swell={false}
          pull={false}
          tint={cal ? cal.tint : soft || kind === "modal" ? 0.92 : CLEAR_GLASS_TINT}
          blur={cal && cal.blur > 0 ? cal.blur : undefined}
          optics={optics ?? (cal ? cal.optics : soft ? SOFT_GLASS_OPTICS : kind === "modal" ? FLAT_CLEAR_OPTICS : CLEAR_GLASS_OPTICS)}
        />
      )}
    </>
  );
}
// Count/status badge as a real lens (work-log 条数，
// channel-health 严重/警告/全部健康， board 共X项/列项数） with a
// same-colour calibrated CSS twin (.fixed-glass /
// .haze-fixed-badge) when the budget degrades it. Text colour
// stays at the call site （严重 red / 警告 yellow / 健康 blue /
// 条数 amber, unchanged).
function LensBadge({ variant = "fixed", className = "", stable = false, children }: {
  variant?: "fixed" | "haze"; className?: string; stable?: boolean; children: ReactNode;
}) {
  // stable (work-log / done-column panels, user 2027-01-01: 滑动
  // 还是会有变动）: fixed face only — no slot, no canvas, nothing
  // that can grant/revoke/re-snapshot while scrolling or on the
  // 3s status poll.
  return (
    <span
      data-glass-host=""
      className={`${variant === "haze" ? "haze-fixed-badge" : "fixed-glass"} relative inline-flex items-center ${className}`}
    >
      {!stable && <GlassSurfaceLayer priority={84} kind="badge" family={variant === "haze" ? "hazeBadge" : "badge"} />}
      {children}
    </span>
  );
}

// ===== Kit-control wrappers: glass when granted, CSS twin when not =====
const GLASS_BUTTON_SIZES = {
  sm: "h-8 gap-1.5 px-4 text-[13px] [&_svg]:size-3.5",
  md: "h-10 gap-2 px-5 text-sm [&_svg]:size-4",
  lg: "h-12 gap-2 px-6 text-[15px] [&_svg]:size-[18px]",
  xl: "h-16 gap-2.5 px-8 text-lg [&_svg]:size-5",
} as const;
function GlassButton({ glassPriority = 86, stable = false, ...props }: KitGlassButtonProps & { glassPriority?: number; stable?: boolean }) {
  const { granted, anchor } = useGlassSlot(glassPriority, 1, "next", !stable, "button");
  if (granted && !stable) {
    const clear = (props.material ?? "clear") === "clear";
    return (
      <>
        {anchor}
        <KitGlassButton
          {...props}
          tint={props.tint ?? (clear ? 0.92 : undefined)}
          className={`${clear ? "[--glass-tint:#333c44] " : ""}${props.className ?? ""}`}
        />
      </>
    );
  }
  const {
    material = "clear", surface: _surface, size = "md", icon, iconPosition = "end",
    tint: _tint, pull: _pull, asChild: _asChild, tempo: _tempo,
    className = "", children, type = "button", onClick, style, ...rest
  } = props;
  // The kit button's handler also receives UI SDK action details;
  // every handler in this space uses only the event, which the CSS
  // twin passes exactly as the kit does.
  const handleClick = onClick as ((e: ReactMouseEvent<HTMLButtonElement>) => unknown) | undefined;
  const corners = /(^|\s)!?rounded-/.test(className) ? "" : "rounded-full";
  const look = material === "tinted"
    ? "liquid-btn shadow-[inset_0_1px_0_rgba(255,255,255,0.35),0_10px_24px_rgba(0,0,0,0.32)]"
    : "liquid-glass liquid-btn text-white";
  return (
    <>
      {anchor}
      <button
        type={type}
        {...rest}
        onClick={handleClick}
        style={typeof style === "object" ? style : undefined}
        className={`inline-flex shrink-0 cursor-pointer items-center justify-center ${corners} font-semibold whitespace-nowrap select-none outline-none focus-visible:ring-2 focus-visible:ring-[#3291FF] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-40 [&_svg]:shrink-0 ${GLASS_BUTTON_SIZES[size]} ${look} ${className}`}
      >
        {icon && iconPosition === "start" && icon}
        {children}
        {icon && iconPosition === "end" && icon}
      </button>
    </>
  );
}

const GLASS_TAB_SIZES = {
  sm: "h-7 px-3 text-xs gap-1.5 [&_svg]:size-3.5",
  md: "h-8 px-3.5 text-[13px] gap-1.5 [&_svg]:size-4",
  lg: "h-10 px-4 text-sm gap-2 [&_svg]:size-4",
} as const;
function GlassTabs<T extends string>({ glassPriority = 86, stable = false, ...props }: KitGlassTabsProps<T> & { glassPriority?: number; stable?: boolean }) {
  const { className = "", highlightClassName, surface } = props;
  // Canvas cost mirrors the kit: a frosted/hybrid track adds its
  // own GlassLayer under the lens (2); liquid is the lens alone
  // (1). Every call site here passes a highlight colour, i.e.
  // liquid, but the cost is computed, never assumed.
  const frosted = surface ? surface !== "liquid" : !(highlightClassName || /(^|\s)!?bg-/.test(className));
  const { granted, anchor } = useGlassSlot(glassPriority, frosted ? 2 : 1, "next", !stable, "tabs");
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  if (granted && !stable) {
    return (
      <>
        {anchor}
        <KitGlassTabs {...props} />
      </>
    );
  }
  const { options, value, onValueChange, orientation = "horizontal", size = "md", name: _name, surface: _surface, ...aria } = props;
  const vertical = orientation === "vertical";
  const highlight = highlightClassName ?? (frosted ? "bg-black/[0.075] dark:bg-black/[0.34]" : "bg-white dark:bg-neutral-700");
  const corners = /(^|\s)!?rounded-/.test(className) ? "" : vertical ? "rounded-[24px]" : "rounded-full";
  const move = (from: number, delta: number) => {
    const next = (from + delta + options.length) % options.length;
    const option = options[next];
    if (!option) return;
    onValueChange(option.value);
    itemRefs.current[next]?.focus();
  };
  return (
    <>
      {anchor}
      <div
        role="radiogroup"
        aria-label={aria["aria-label"]}
        aria-orientation={vertical ? "vertical" : undefined}
        className={`relative isolate inline-flex ${vertical ? "flex-col items-stretch" : "items-center"} gap-1 ${corners} ${frosted ? "bg-[rgba(38,44,50,0.95)]" : "bg-[rgba(24,30,36,0.92)]"} p-1 ${className}`}
      >
        {options.map((o, i) => {
          const selected = o.value === value;
          return (
            <button
              key={o.value}
              ref={(el) => { itemRefs.current[i] = el; }}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={o["aria-label"]}
              tabIndex={selected || (value === null && i === 0) ? 0 : -1}
              onClick={() => onValueChange(o.value)}
              onKeyDown={(e) => {
                if (e.key === "ArrowRight" || e.key === "ArrowDown") { e.preventDefault(); move(i, 1); }
                else if (e.key === "ArrowLeft" || e.key === "ArrowUp") { e.preventDefault(); move(i, -1); }
                else if (e.key === "Home") { e.preventDefault(); move(i, -i); }
                else if (e.key === "End") { e.preventDefault(); move(i, options.length - 1 - i); }
              }}
              className={`relative inline-flex cursor-pointer items-center justify-center rounded-full font-semibold whitespace-nowrap transition-colors duration-200 outline-none select-none focus-visible:ring-2 focus-visible:ring-[#3291FF] [&_svg]:shrink-0 ${GLASS_TAB_SIZES[size]} ${
                frosted
                  ? "text-neutral-900 dark:text-white"
                  : selected
                    ? highlightClassName
                      ? "text-white"
                      : "text-neutral-900 dark:text-white"
                    : "text-neutral-500 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-white"
              }`}
            >
              {selected && (
                <span aria-hidden="true" className={`absolute inset-0 rounded-full ${highlight}`} />
              )}
              {o.icon && <span className="relative z-20 flex">{o.icon}</span>}
              {o.label !== undefined && o.label !== null && o.label !== "" && <span className="relative z-20">{o.label}</span>}
            </button>
          );
        })}
      </div>
    </>
  );
}

// Fixed input colour (user 2027-01-01): 备注 changed colour on
// every swipe because its priority-50 canvas dropped to the CSS
// twin while scrolling and remounted on settle, and the two
// versions painted different colours. Now the WebGL version runs
// a near-opaque haze tint (#424e58 at 0.88, so the sampled
// backdrop barely moves it) and the CSS twin / pre-mount fallback
// is .haze-input in the same haze grey — scrolling, settling and
// degrading all land on the same colour. 备注 also joins the
// other form inputs at priority 80, so it no longer drops its
// canvas mid-scroll at all.
const GLASS_INPUT_SIZES = {
  sm: { h: 32, pad: 12, text: "text-[16px] sm:text-[13px]" },
  md: { h: 40, pad: 16, text: "text-[16px] sm:text-sm" },
  lg: { h: 48, pad: 18, text: "text-[16px]" },
} as const;
function GlassInput({ glassPriority = 86, ...props }: KitGlassInputProps & { glassPriority?: number }) {
  const { granted, anchor } = useGlassSlot(glassPriority, 1, "next", true, "input");
  if (granted) {
    const clear = (props.material ?? "clear") === "clear";
    return (
      <>
        {anchor}
        <KitGlassInput
          {...props}
          tint={props.tint ?? (clear ? 0.88 : undefined)}
          className={`${clear ? "haze-input [--glass-tint:#424e58] " : ""}${props.className ?? ""}`}
        />
      </>
    );
  }
  const {
    size = "md", start: _start, end: _end, clearable: _clearable, clearLabel: _clearLabel,
    shake: _shake, material = "clear", surface: _surface, tint: _tint, blur: _blur,
    optics: _optics, className = "", inputClassName = "",
    controller: _controller, onValueChange: _onValueChange,
    children: _children, style: _style, ...rest
  } = props;
  const s = GLASS_INPUT_SIZES[size];
  const width = /(^|\s)!?(w-|max-w-full)/.test(className) ? "" : "w-72 max-w-full";
  const look = material === "tinted"
    ? ""
    : "haze-input placeholder:text-white/45";
  return (
    <>
      {anchor}
      <input
        {...rest}
        style={{ height: s.h, paddingLeft: s.pad, paddingRight: s.pad }}
        className={`relative inline-flex shrink-0 cursor-text items-center gap-2 rounded-full font-medium outline-none disabled:cursor-not-allowed disabled:opacity-40 ${s.text} ${width} ${look} ${className} ${inputClassName}`}
      />
    </>
  );
}

// Full-width fold toggle （展开其余X人/条/项 / 收起） as a real
// lens (priority 85): the canvas mounts inside the same button
// element, locked for the visibility stint, with a same-colour
// calibrated .fixed-glass twin when the budget degrades it.
// Height stays 44px; fold semantics, haze tone and the chevron
// are unchanged.
function LensFoldButton({ open, onClick, label, aria, className = "mt-3", stable = false }: {
  open: boolean; onClick: () => void; label: string; aria: string; className?: string; stable?: boolean;
}) {
  return (
    <div className={className}>
      <button
        type="button"
        data-glass-host=""
        aria-expanded={open}
        aria-label={aria}
        onClick={foldToggleHandler(open, onClick)}
        className="fixed-glass liquid-btn relative flex min-h-11 w-full items-center justify-center rounded-full px-[17px] text-sm font-medium text-neutral-100/95"
      >
        {!stable && <GlassSurfaceLayer priority={85} kind="fold" family="fold" />}
        <span className="relative flex items-center justify-center gap-2">
          {label}
          <svg viewBox="0 0 24 24" aria-hidden="true" className={`h-4 w-4 shrink-0 transition-transform duration-200 ${open ? "rotate-180" : ""}`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="m6 9 6 6 6-6" />
          </svg>
        </span>
      </button>
    </div>
  );
}
// Task-card / board action button as a real lens (priority 82;
// the dependency picker's 完成 stays 100 inside its popup). The
// canvas mounts inside the same button element, locked for the
// visibility stint; the CSS twin is same-colour calibrated:
// clear bottom actions keep .task-action-btn, other clear buttons
// .fixed-glass, and tinted buttons keep their own solid/
// translucent fill class as the twin while the lens tint is
// solved from that exact fill (solid: cover 1, centre colour
// identical; translucent rgba: cover = its alpha over the same
// backdrop, centre composite identical) — rim refraction and
// light are the only additions, colour never jumps or blacks.
function CappedGlassButton({ type = "button", disabled, onClick, ariaLabel, ariaPressed, material = "clear", priority = 82, className = "", stable = false, children }: {
  type?: "button" | "submit";
  disabled?: boolean;
  onClick?: () => void;
  ariaLabel?: string;
  ariaPressed?: boolean;
  material?: "clear" | "tinted";
  priority?: number;
  className?: string;
  stable?: boolean;
  children: ReactNode;
}) {
  const { granted, anchor } = useGlassSlot(priority, 1, "host", !stable, "card-button");
  const face = material === "clear"
    ? className.replace(/(^|\s)liquid-glass(?=\s|$)/g, "$1fixed-glass")
    : className;
  const fill = material === "tinted"
    ? className.match(/bg-\[rgba?\((\d+),(\d+),(\d+)(?:,([\d.]+))?\)\]/)
    : null;
  const fillCal: CalibratedGlass | null = fill
    ? calibrated(
        fill[4] === undefined ? 1 : Math.min(1, Math.max(0, parseFloat(fill[4]))),
        `#${[fill[1], fill[2], fill[3]].map((v) => Number(v).toString(16).padStart(2, "0")).join("")}`,
        { saturation: 1.0, clearBlur: 0.9, clearBlurEdge: 1.7, borderAlpha: 0.18 },
        3,
      )
    : null;
  const cal = fillCal ?? (className.includes("task-action-btn") ? CALIBRATED_GLASS.taskAction : CALIBRATED_GLASS.fold);
  return (
    <button
      type={type}
      disabled={disabled}
      onClick={onClick}
      aria-label={ariaLabel}
      aria-pressed={ariaPressed}
      data-glass-host=""
      className={`relative ${face}`}
    >
      {anchor}
      {granted && !stable && (
        <GlassLayer
          swell={false}
          pull={false}
          tint={cal.tint}
          blur={cal.blur > 0 ? cal.blur : undefined}
          optics={cal.optics}
        />
      )}
      {children}
    </button>
  );
}
// 人工审核节点 / 关键任务 switch — back to the v196 hand-built
// liquid-glass switch (user 2027-01-01: the kit lens Switch from
// v197 is reverted for these two controls only): translucent
// track, deep-blue / gold fill, pearl-glass knob, tap +
// drag/flick. Pure CSS, so it takes no registry canvas slot
// and can never swap look mid-scroll. Semantics unchanged
// (role=switch, aria-label = label, label association).
// Motion upgraded 2027-01-01 (user: 按钮本身不变，动效改成
// bilalgursen/liquid-glass 同一个水平）: the resting appearance
// is byte-for-byte the v199 switch (58x32 track, 28px pearl
// knob, same fills/alignment), but movement now runs the kit
// Switch's own physics (controls/Switch.tsx + glass/physics.ts,
// imported above): travel spring omega 15 / zeta 1-knobBounce
// (0.3) = 0.7 for the slide with its slight overshoot settle,
// drag-follow spring omega 40 / zeta 1, and the PRESS spring
// (omega 16 / zeta 0.6) driving press inflation — the knob
// swells while pressed AND while travelling (|pos-target|>0.08,
// exactly the kit's rule), then settles back. Velocity adds a
// liquid stretch/squash and shifts the knob's lens highlight
// against the motion; the track fill flows with a light band
// riding the spring position. At rest press=0/velocity=0, so
// every overlay is transparent and the switch is the v199 one.
// prefers-reduced-motion: no spring, no swell — the knob jumps
// and the fill simply fades (150ms).
function NamedGlassSwitch(props: {
  label: string; description?: string; checked: boolean; onChange: (v: boolean) => void; color?: string;
}) {
  return <CssGlassSwitch {...props} />;
}
function CssGlassSwitch({ label, description, checked, onChange, color }: {
  label: string; description?: string; checked: boolean; onChange: (v: boolean) => void; color?: string;
}) {
  const id = useId();
  // Beautified 2027-01-01 (user: 开启按钮丑、不对齐), still the
  // v196 hand-built glass: 58x32 track, round 28px pearl knob
  // (was a wide 38x24 pill that read as a white blob), 2px pad,
  // restrained press stretch. Both switches share this geometry,
  // so tracks are equal width and knob travel is centred.
  const w = 58;
  const h = 32;
  const knobW = 28;
  const knobH = 28;
  const pad = (h - knobH) / 2;
  const travel = w - knobW - pad * 2;
  const [dragPos, setDragPos] = useState<number | null>(null);
  const [pressed, setPressed] = useState(false);
  const dragRef = useRef<{ id: number; startX: number; startPos: number; moved: boolean; trail: { x: number; t: number }[] } | null>(null);
  const pos = dragPos ?? (checked ? 1 : 0);
  // Spring simulation (kit Switch parameters, see header comment).
  // frame.pos may overshoot 0..1 slightly on settle; frame.press
  // is the PRESS spring's inflation amount; frame.vel is the
  // travel spring's velocity (pos/sec) for stretch + lens shift.
  const simRef = useRef<{ pos: Spring; press: Spring }>({
    pos: { x: checked ? 1 : 0, v: 0 },
    press: { x: 0, v: 0 },
  });
  const [frame, setFrame] = useState(() => ({ pos: checked ? 1 : 0, press: 0, vel: 0 }));
  const rafRef = useRef<number | null>(null);
  const targetRef = useRef(pos);
  targetRef.current = pos;
  const pressedRef = useRef(pressed);
  pressedRef.current = pressed;
  const draggingRef = useRef(dragPos !== null);
  draggingRef.current = dragPos !== null;
  const [reducedMotion] = useState(
    () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  useEffect(() => {
    if (reducedMotion) {
      // Simple fade only: knob at target, no swell; the fill's
      // opacity transition below does the fading.
      simRef.current.pos = { x: targetRef.current, v: 0 };
      simRef.current.press = { x: 0, v: 0 };
      setFrame({ pos: targetRef.current, press: 0, vel: 0 });
      return;
    }
    if (rafRef.current !== null) return;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.032, Math.max(0.001, (now - last) / 1000));
      last = now;
      const s = simRef.current;
      const target = targetRef.current;
      const travelling = !draggingRef.current && Math.abs(s.pos.x - target) > 0.08;
      const a = draggingRef.current
        ? stepSpring(s.pos, target, 40, 1, dt)
        : stepSpring(s.pos, target, 15, 1 - 0.3, dt);
      const b = stepSpring(s.press, pressedRef.current || travelling ? 1 : 0, PRESS.omega, PRESS.zeta, dt);
      setFrame({ pos: s.pos.x, press: s.press.x, vel: s.pos.v });
      rafRef.current = a || b ? requestAnimationFrame(tick) : null;
    };
    rafRef.current = requestAnimationFrame(tick);
  }, [checked, dragPos, pressed, reducedMotion]);
  useEffect(() => () => {
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
  }, []);
  const onPointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 || dragRef.current) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setPressed(true);
    dragRef.current = { id: e.pointerId, startX: e.clientX, startPos: checked ? 1 : 0, moved: false, trail: [{ x: e.clientX, t: e.timeStamp }] };
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const d = dragRef.current;
    if (!d || e.pointerId !== d.id) return;
    d.trail.push({ x: e.clientX, t: e.timeStamp });
    while (d.trail.length > 2 && e.timeStamp - (d.trail[0]?.t ?? e.timeStamp) > 80) d.trail.shift();
    const dx = e.clientX - d.startX;
    if (!d.moved && Math.abs(dx) < 3) return;
    d.moved = true;
    setDragPos(Math.min(1, Math.max(0, d.startPos + dx / travel)));
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const d = dragRef.current;
    if (d && e.pointerId !== d.id) return;
    dragRef.current = null;
    setDragPos(null);
    setPressed(false);
    if (!d || e.type === "pointercancel") return;
    const first = d.trail[0];
    const span = first ? e.timeStamp - first.t : 0;
    const speed = first && span > 0 && span <= 160 ? (e.clientX - first.x) / span : 0;
    const next = !d.moved ? !checked : Math.abs(speed) >= 0.11 ? speed > 0 : pos > 0.5;
    onChange(next);
  };
  const fill = color ?? "rgb(40,66,138)";
  return (
    <div className="flex w-full flex-row-reverse items-center justify-between gap-4">
      <button
        type="button"
        id={id}
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onClick={(e) => { if (e.detail === 0) onChange(!checked); }}
        className="hit-expand-y relative shrink-0 cursor-pointer touch-none rounded-full outline-none focus-visible:ring-2 focus-visible:ring-[#7fb2e5] focus-visible:ring-offset-2 focus-visible:ring-offset-transparent"
        style={{ width: w, height: h }}
      >
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 overflow-hidden rounded-full"
          style={{
            background: "linear-gradient(180deg, rgba(255,255,255,0.12), rgba(255,255,255,0.03) 45%, rgba(255,255,255,0.05)), rgba(72,81,90,0.58)",
            backdropFilter: "blur(8px) saturate(190%)",
            WebkitBackdropFilter: "blur(8px) saturate(190%)",
            boxShadow: "inset 0 1px 0 rgba(255,255,255,0.30), inset 0 -7px 12px rgba(0,0,0,0.22), inset 0 0 0 0.5px rgba(255,255,255,0.20), 0 4px 12px rgba(0,0,0,0.28)",
          }}
        >
          <span
            className="absolute inset-0"
            style={{
              background: `linear-gradient(180deg, rgba(255,255,255,0.30), rgba(255,255,255,0.06) 42%, rgba(0,0,0,0.10)), ${fill}`,
              // Fill flows with the spring (kit: fillOpacity =
              // saturate(pos)); reduced motion fades instead.
              opacity: reducedMotion ? (checked ? 1 : 0) : saturate(frame.pos),
              transition: reducedMotion ? "opacity 150ms ease" : undefined,
            }}
          />
          {/* Light band riding the fill while it flows; invisible
              at rest (press spring settled to 0). */}
          <span
            aria-hidden="true"
            className="absolute top-0 bottom-0"
            style={{
              left: 0, width: 34,
              background: "linear-gradient(90deg, transparent, rgba(255,255,255,0.30), transparent)",
              opacity: Math.max(0, Math.min(1, frame.press)) * 0.75,
              transform: `translateX(${saturate(frame.pos) * (w + 34) - 34}px)`,
            }}
          />
          <span
            className="absolute rounded-full"
            style={{
              left: pad, top: pad,
              width: knobW, height: knobH,
              background: "radial-gradient(90% 70% at 34% 20%, rgba(255,255,255,1), rgba(246,248,251,0.97) 42%, rgba(226,233,241,0.96) 78%, rgba(204,214,227,0.97))",
              boxShadow: "inset 0 1px 1px rgba(255,255,255,0.95), inset 0 -3px 6px rgba(90,110,150,0.22), inset 0 0 0 0.5px rgba(255,255,255,0.65), 0 2px 6px rgba(0,0,0,0.32)",
              // Press inflation (PRESS spring, may overshoot past
              // 1) + velocity stretch/squash; both are exactly 1
              // at rest, so the resting knob is the v199 knob.
              transform: `translateX(${frame.pos * travel}px) scale(${1 + frame.press * 0.16 + Math.min(0.14, Math.abs(frame.vel) * 0.016)}, ${1 + frame.press * 0.10 - Math.min(0.06, Math.abs(frame.vel) * 0.007)})`,
              transformOrigin: "center",
            }}
          >
            {/* Lens refraction feel while inflated: rim light and
                a specular spot that lags against the motion.
                Transparent at rest. */}
            <span
              aria-hidden="true"
              className="absolute inset-0 rounded-full"
              style={{
                background: "radial-gradient(55% 42% at 32% 16%, rgba(255,255,255,0.95), rgba(255,255,255,0) 62%), linear-gradient(100deg, rgba(140,180,255,0.28), rgba(255,255,255,0) 42%, rgba(255,255,255,0) 62%, rgba(255,255,255,0.34))",
                boxShadow: "inset 0 0 0 1px rgba(255,255,255,0.55), inset -7px 0 11px rgba(120,160,255,0.30), inset 7px 0 11px rgba(255,255,255,0.38), inset 0 -6px 10px rgba(90,110,150,0.20)",
                opacity: Math.max(0, Math.min(1, frame.press)) * 0.85,
                transform: `translateX(${Math.max(-4, Math.min(4, frame.vel * -0.55))}px)`,
              }}
            />
          </span>
        </span>
      </button>
      <label htmlFor={id} className="relative flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5 text-left select-none">
        <span className="text-sm font-semibold leading-5 text-[var(--text)]">{label}</span>
        {description && <span className="text-xs leading-5 text-[var(--dim)]">{description}</span>}
      </label>
    </div>
  );
}


const FIELDS = actionFields<typeof Actions>();
// Scene images ship in five widths (720 / 960 / 1080 / 1280 / 1920,
// WebP) and the browser picks by viewport × DPR via srcSet. The 720
// and 1080 tiers (q62, resized from the 1920 master, 2026-12-28
// loading pass) are the ones phones actually land on: a ~355px stage
// at DPR 2 needs ~710px (720 tier, 30–64KB) and at DPR 2.75 ~976px
// (1080 tier, 74–141KB) — before, both fell through to the 960/1280
// tiers at up to 245KB. Picker thumbnails use a dedicated 320px tier.
import sceneUrl from "./assets/chalet-office-team.webp";
import scene720Url from "./assets/chalet-office-team-720.webp";
import scene960Url from "./assets/chalet-office-team-960.webp";
import scene1080Url from "./assets/chalet-office-team-1080.webp";
import scene1920Url from "./assets/chalet-office-team-1920.webp";
import sceneThumbUrl from "./assets/chalet-office-team-320.webp";
import meetingSceneUrl from "./assets/meeting-city-rain-team.webp";
import meetingScene720Url from "./assets/meeting-city-rain-team-720.webp";
import meetingScene960Url from "./assets/meeting-city-rain-team-960.webp";
import meetingScene1080Url from "./assets/meeting-city-rain-team-1080.webp";
import meetingScene1920Url from "./assets/meeting-city-rain-team-1920.webp";
import meetingThumbUrl from "./assets/meeting-city-rain-team-320.webp";
import restSceneUrl from "./assets/rest-undersea-team.webp";
import restScene720Url from "./assets/rest-undersea-team-720.webp";
import restScene960Url from "./assets/rest-undersea-team-960.webp";
import restScene1080Url from "./assets/rest-undersea-team-1080.webp";
import restScene1920Url from "./assets/rest-undersea-team-1920.webp";
import restThumbUrl from "./assets/rest-undersea-team-320.webp";
// Particle occlusion mattes v4 (2026-12-27, jointly re-planned with
// the free AI team; see particle-matte-v4/make_matte.py + overlays).
// One offline per-pixel alpha matte per scene is the ONLY runtime
// occlusion: particles draw to an offscreen canvas and composite
// as a CSS mask against the matte (white, alpha = glass
// visibility), mapped through the same cover rect as the artwork, so
// snow/rain/bubbles only ever show inside the real glass and every
// frame, mullion, transom, rib, curtain, figure and piece of
// furniture cuts them exactly. Each matte was re-traced from the
// CURRENT 1920x1200 artwork only (color-cluster candidate + detected
// mullion/transom bands + pane-cell fill + obstruction seals, ~1px
// erosion, 0.8px feather); all previous mask images, coordinates,
// clips and the duplicate foreground cutout layers were discarded.
// The v4 filenames also bust any cached copy of the old masks.
// Deep-sea matte v5 (2026-12-27): bubbles crossed the black dome
// frames; v5 re-traces only the dome frame network (6 frames +
// transom, full width incl. highlight edge, alpha exactly 0) from
// the current artwork -- see particle-matte-v5-rest/. City matte
// likewise untouched.
// Chalet snow matte v6 (2026-12-28): user re-drew the boundary on a
// landscape screenshot -- the black areas are the window frames and
// falling snow must never cover them. Only the chalet matte was
// re-traced from the current artwork (see particle-matte-v6-chalet/):
// every black frame (outer arch, mullions, transoms, intersections,
// right post, sills) is sealed at full measured width with alpha
// exactly 0, glass eroded 1px with inward-only feather, so no
// semi-transparent residue sits on a frame at any scale. Deep-sea
// and city mattes byte-identical (hash-checked). The v6 filename
// busts any cached copy of the v4 chalet matte.
// Lossless WebP copies of the same mattes (2026-12-28): verified
// alpha-identical to the PNGs, a third of the bytes. The PNGs stay
// in assets/ as the source of truth; only the WebP is bundled.
import chaletGlassMatteUrl from "./assets/chalet-glass-matte-v6.webp";
import meetingGlassMatteUrl from "./assets/meeting-glass-matte-v4.webp";
import restGlassMatteUrl from "./assets/rest-glass-matte-v5.webp";

type SceneImage = { src: string; srcSet: string; thumb: string };
const SCENE_MATTES: Record<string, string> = {
  "雪山庄园": chaletGlassMatteUrl,
  "城市雨夜": meetingGlassMatteUrl,
  "深海之境": restGlassMatteUrl,
};
const sceneImage = (
  src: string, w720: string, w960: string, w1080: string, large: string, thumb: string,
): SceneImage => ({
  src,
  srcSet: `${w720} 720w, ${w960} 960w, ${w1080} 1080w, ${src} 1280w, ${large} 1920w`,
  thumb,
});
const SCENE_SIZES = "(max-width: 768px) 94vw, 1104px";
// Viewer (landscape) sizes: deliberately capped so phones pick the
// 1280 tier instead of decoding 1920 on enter — instant, still sharp
// held sideways; desktop keeps the full tier.
const VIEWER_SIZES = "(orientation: portrait) 58vh, (max-width: 820px) 58vw, 1104px";
// Every scene artwork (and its glass matte) is 16:10. On the page
// the stage is exactly 16:10, but the landscape viewer fills the whole
// screen, so object-cover crops the artwork: a head at (x%, y%) of the
// IMAGE is no longer at (x%, y%) of the STAGE. Pin anchors, speech
// placement and the weather glass clip must all map through the
// cover rect below, or bubbles drift off their owners' heads in the
// viewer (user report 2026-12-27).
const SCENE_ASPECT = 16 / 10;
function coverRect(W: number, H: number): { x: number; y: number; w: number; h: number } {
  const w = Math.max(W, H * SCENE_ASPECT);
  const h = w / SCENE_ASPECT;
  return { x: (W - w) / 2, y: (H - h) / 2, w, h };
}
function pinAnchorPx(pos: { x: number; y: number }, W: number, H: number): { x: number; y: number } {
  const r = coverRect(W, H);
  return { x: r.x + (pos.x / 100) * r.w, y: r.y + (pos.y / 100) * r.h };
}
import portraitSun from "./assets/portrait-sun.webp";
import portraitDeepseek from "./assets/portrait-deepseek.webp";
import portraitQwen from "./assets/portrait-qwen.webp";
import portraitGptoss from "./assets/portrait-gptoss.webp";
import portraitGemma from "./assets/portrait-gemma.webp";
import portraitGlm from "./assets/portrait-glm.webp";
// 128px tier (~4KB each vs 34–97KB full) for avatar-sized slots; the
// full portrait only loads for the detail sheet's large header.
import portraitSun128 from "./assets/portrait-sun-128.webp";
import portraitDeepseek128 from "./assets/portrait-deepseek-128.webp";
import portraitQwen128 from "./assets/portrait-qwen-128.webp";
import portraitGptoss128 from "./assets/portrait-gptoss-128.webp";
import portraitGemma128 from "./assets/portrait-gemma-128.webp";
import portraitGlm128 from "./assets/portrait-glm-128.webp";

// Character portraits (AI娘化形象) per resident employee, redrawn from the
// user's 图鉴 reference posters in the same clean bright watercolor style,
// keeping each seat's theme color and existing eye color: Qwen 执扇学姬
// (purple, yellow-green eyes), GLM 黑狐娘 (orange, blue eyes), Gemma
// 星辉猫娘 (red, green eyes), DeepSeek 鲸鱼娘 (yellow, purple eyes),
// GPT 白龙娘 (green, red eyes), and $un unchanged (blue hair, gold eyes,
// snowflake hairpin) but as a snake girl — human upper body, long blue
// snake tail instead of legs. Scene figures use the same designs.
const PORTRAITS: Record<string, string> = {
  sun: portraitSun,
  "ms-deepseek": portraitDeepseek,
  "groq-qwen": portraitQwen,
  "groq-oss": portraitGptoss,
  gemma: portraitGemma,
  glm: portraitGlm,
};
const PORTRAITS_SMALL: Record<string, string> = {
  sun: portraitSun128,
  "ms-deepseek": portraitDeepseek128,
  "groq-qwen": portraitQwen128,
  "groq-oss": portraitGptoss128,
  gemma: portraitGemma128,
  glm: portraitGlm128,
};
// Full-portrait pixel widths, for srcSet on avatar slots.
const PORTRAIT_WIDTHS: Record<string, number> = {
  sun: 640, "ms-deepseek": 640, "groq-qwen": 640,
  "groq-oss": 640, gemma: 640, glm: 640,
};
function portraitSrcSet(key: string): string | undefined {
  const small = PORTRAITS_SMALL[key];
  const full = PORTRAITS[key];
  if (!small || !full) return undefined;
  return `${small} 128w, ${full} ${PORTRAIT_WIDTHS[key] ?? 640}w`;
}
// Strip/scene display names. $un stays $un here and in the scene pins;
// the ONLY place showing Muse Spark 1.3 is the roster card right of
// "01" in the roster (see RosterCard).
const STRIP_NAMES: Record<string, string> = {
  sun: "$un",
  "ms-deepseek": "DeepSeek",
  "groq-qwen": "Qwen",
  "groq-oss": "GPT-OSS",
  gemma: "Gemma",
  glm: "GLM",
};
const SHORT_NAMES: Record<string, string> = {
  sun: "$un · 总控",
  "ms-deepseek": "DeepSeek",
  "groq-qwen": "Qwen",
  "groq-oss": "GPT-OSS · 审核",
  gemma: "Gemma · 数据",
  glm: "GLM · 视觉",
};

// Playful speech lines for tapping an AI in any of the three scenes:
// random per tap (never the same twice in a row for that member),
// written from each member's job and personality. Pure chatter — they
// never claim real task progress; the status pill stays the truth.
const SPEECH_LINES: Record<string, string[]> = {
  sun: [
    "我在。先说清要什么，我来拆、我来派、我来验收。",
    "别急，一件一件来。排好顺序，事情就自己往前走了。",
    "谁擅长谁上，这就是咱们办公室的规矩。",
    "你只管下命令，剩下的交给我盯着。",
    "验收不过关，我可不会点头交付哦。",
    "嗯，我在听。说重点，我记性很好的。",
    "大家都在岗，你想先使唤谁？",
    "难题别自己扛，派出去——这正是我的工作。",
    "先想清楚终点，再谈怎么走。稳一点。",
    "我在总控席，风吹草动都逃不过我的眼睛。",
  ],
  "ms-deepseek": [
    "让我想想……这个问题，换个角度就通了。",
    "先别急着写，先把逻辑推演到底。",
    "复杂问题拆成小块，每块都有最优解。",
    "我喜欢在草稿纸上把所有可能性都算一遍。",
    "算法的浪漫，就是用最少的步数走最远的路。",
    "给我一点时间，我能把这团乱麻理成一条线。",
    "直觉可以指方向，但证明才能定结论。",
    "边界条件想清楚了，方案才算真的成立。",
    "嗯……这个递推关系，有点意思。",
    "难的不是答案，是问对问题。",
  ],
  "groq-qwen": [
    "方案给我，我这就把它写成能跑的代码。",
    "别光说，跑一遍就知道行不行了。",
    "这个功能我来落地，保证按时交付。",
    "代码写得顺，bug 就没地方躲。",
    "改代码这种事，交给我，你放心。",
    "先让它跑起来，再让它跑得漂亮。",
    "我最喜欢把想法变成看得见摸得着的东西。",
    "报错不可怕，可怕的是不知道错在哪一行。",
    "键盘在手，天下我有——开个玩笑，继续干活。",
    "实现细节我来兜底，你只管提需求。",
    "中文长文档也交给我，我读得快、记得准，梳理完再落地写代码。",
  ],
  "groq-oss": [
    "先别交付，让我审查一遍再说。",
    "我找的不是茬，是还没爆发的隐患。",
    "测试通过不算完，边界情况测了吗？",
    "严谨一点，返工的成本比检查高多了。",
    "这份结果我复核过了，可以放心。",
    "任何结论都要经得起第二双眼睛。",
    "bug 藏得再深，也逃不过逐行检查。",
    "我不写生产代码，我只负责让它不出错。",
    "风险提前说出来，就不叫风险了。",
    "嗯，这个细节处理得不错，继续保持。",
    "录音发我，我先转成文字，再逐句核对给你。",
  ],
  gemma: [
    "数据给我，我拆成小份慢慢整理给你看。",
    "数字不会说谎，前提是先把它们排整齐。",
    "一次处理一小块，准确率才有保证。",
    "我把资料归纳好了，重点都标出来了。",
    "统计之前先清洗，脏数据会带偏结论的。",
    "别小看小步子，积少成多就是全貌。",
    "这组数据里藏着规律，让我找给你看。",
    "慢慢来，我数得清，也记得牢。",
    "表格排得整整齐齐，心情都变好了。",
    "结论要有数据撑腰，这是我的坚持。",
  ],
  glm: [
    "让我看看……这个画面，构图还可以再透气一点。",
    "眼睛是我的本职，细节逃不过我。",
    "配色对了，整个界面就活过来了。",
    "视觉检查交给我，像素级的那种。",
    "好看不是堆元素，是留白留得恰到好处。",
    "这张图我看过了，光影层次很舒服。",
    "设计要有记忆点，一眼就认得出来。",
    "对齐、间距、层级——美感藏在秩序里。",
    "创意先行，落地我陪你一起磨。",
    "嗯，这个角度看过去，画面最动人。",
  ],
};
function pickSpeechLine(key: string, last: string): string {
  const pool = SPEECH_LINES[key] ?? SPEECH_LINES.sun ?? [];
  const choices = pool.filter((l) => l !== last);
  const list = choices.length > 0 ? choices : pool;
  return list[Math.floor(Math.random() * list.length)] ?? "";
}

// Three switchable scenes. NO two-row / three-column grid: the only
// ordering rule is COLOR order — body centers reading strictly left to
// right red Gemma → green GPT-OSS → blue $un → orange GLM → yellow
// DeepSeek → purple Qwen (红绿蓝橙黄紫, by theme color, not AI order).
// Within that, the six sit casually and irregularly in the
// furniture zones — uneven spacing, depths, scales and head heights, like
// a candid moment, not a posed lineup. The chalet （雪山庄园）
// follows the user's two reference screenshots exactly: warm-wood European
// chalet background/furniture (full bookshelf wall, arched snow-mountain
// windows, beige fabric sofa, stone fireplace, muted rugs, warm lamps) and
// the six position slots from the layout screenshot, filled in color order,
// each figure 1:1 the long-press profile portrait (same face, outfit,
// accessories, eye color, clean cel style) doing her own job. Every
// scene has EXACTLY THREE computers, screen color by owner: GPT red,
// Gemma green, GLM blue, DeepSeek purple, Qwen yellow; the other
// three work on paper/whiteboard/easel/clipboard with no computer.
// Screen visibility follows the user's orientation (user rule
// 2026-12-27): back to the viewer = full screen visible; facing the
// viewer = only the monitor/laptop back panel, with a thin sliver of
// the owner's screen color at the edge nearest her; side-on = only a
// narrow foreshortened sliver of screen. Chalet exceptions (user
// 2026-12-27): Gemma's monitor at the far-left desk is flipped 180°
// so its full green data screen faces the viewer; $un is asleep
// leaning on the foreground table, head on her folded arms,
// clipboard set down beside her; Qwen reads a paper book on the
// fireplace sofa, laptop closed beside her. Chalet lanterns and
// candles burn warm orange flame, never green. DeepSeek's monitor
// at the right window is turned side-on to her, a narrow
// foreshortened purple screen sliver; GPT reviews paper test
// checklists with headphones, GLM sketches a layout on an easel
// with color swatches, her one big orange fox tail behind her —
// the normal single tail the other two scenes were fixed to match
// (城市雨夜/深海之境 GLM: exactly one tail, behind her on the sofa).
// 城市雨夜 (user's five storm references): floor-to-ceiling
// glass onto a violent thunderstorm — occasional lightning flashes
// outside the glass only, never lighting the room — dense 45° rain and droplets on the
// glass, dark towers with warm window lights — while the room stays
// dark but readable, lit almost only by warm desk lamps and screen
// glow. Clothing (user 2026-12-27, superseding the earlier
// $un-unchanged rule): in all three scenes $un wears the same
// clothing style as the other five — her sheer pale gown is gone.
// 雪山庄园 all six wear the 深海之境 style: simplified structured
// outfits, clear collar/bodice/sleeve/waist/skirt structure, one
// unified opaque soft matte fabric language, theme color + white,
// no scaly or busy textures (identity colors locked: $un blue,
// DeepSeek yellow, GLM orange, Qwen purple, Gemma red, GPT green).
// 深海之境 $un matches its five the same way; 城市雨夜 $un wears
// the blue version of that scene's ornate structured dresses and
// its other five are untouched. Edits were composited back inside
// clothing boxes only (clothing-fix2/), so faces, hair, poses,
// furniture, windows and the particle mattes stay original-exact.
// DeepSeek's chalet monitor was re-angled to real physical
// structure for her seat: upright on its stand, base flat on the
// desk, screen plane facing her chair, so the viewer sees the
// side-on back panel with a thin purple sliver on her side.
// Pin anchors sit just above each head in all three scenes so
// status pills/bubbles never cover a face; the bubble layout solver
// (layoutPins/placeSpeech) additionally guarantees no two overhead
// bubbles overlap in any scene (user rule 2026-12-27).
// Its seating order is the user's own for this scene: body
// centers left to right yellow DeepSeek → purple Qwen → blue $un →
// orange GLM → red Gemma → green GPT-OSS （黄紫蓝橙红绿）.
// 深海之境 (undersea glass dome, same cinematic standard as
// the city rain: dim interior lit by warm lamps and screens, god rays,
// coral and jellyfish outside the glass). Its seating order is the
// user's own for this scene: body centers left to right blue $un →
// orange GLM → yellow DeepSeek → purple Qwen → red Gemma → green
// GPT-OSS （蓝橙黄紫红绿）. Label anchors follow each
// head, staggered so phone labels never overlap or clip. Same pins,
// statuses, strip and board in all three scenes; switching
// ONLY via the 全部区域 liquid-glass popup in the Token浪费中心 title row. Default: 雪山庄园.
type SceneKey = "雪山庄园" | "城市雨夜" | "深海之境";
const SCENE_ORDER: SceneKey[] = ["雪山庄园", "城市雨夜", "深海之境"];
const SCENES: Record<SceneKey, {
  hint: string; image: SceneImage; alt: string;
  pins: Record<string, { x: number; y: number }>;
}> = {
  "雪山庄园": {
    hint: "雪落群山 · 暖炉映雪",
    image: sceneImage(sceneUrl, scene720Url, scene960Url, scene1080Url, scene1920Url, sceneThumbUrl),
    alt: "暖炉木屋氛围的雪山庄园夜办公室：左侧整墙书架、两扇拱形大窗外冷蓝雪夜雪山松林、壁炉暖橙火光与台灯烛光，灯笼蜡烛都是正常暖橙火光，暖内冷外。六人形象与长按简介1:1一致，身体中心从左到右红绿蓝橙黄紫——红 Gemma 星辉猫娘（数据分析师）在左侧大书桌前看图表数据、面前的显示器翻转180度、整面绿色数据屏正对观者、绿 GPT 白龙娘（软件测试/语音识别）戴耳机用红笔审查纸质测试清单、蓝 $un 蛇娘（项目经理）趴在前景长桌上睡觉、头枕着交叠的手臂、闭着眼睛、雪花头饰还在发间、任务夹板放在桌上（头到尾尖总长2.31米，短小蛇尾低低盘在桌下）、橙 GLM 黑狐娘（视觉设计师）在画板前画界面布局并拿色卡、身后一条大橙色狐尾、黄 DeepSeek 鲸鱼娘（算法工程师）在右侧窗边看算法流程图、面前的显示器与桌子平行摆放、整面紫色算法流程图屏幕正对观者、键盘与桌沿平行、紫 Qwen 执扇学姬（软件开发/技术文档）在壁炉边沙发上看纸质书、笔记本电脑合上放在身旁、紫色折扇放在沙发上",
    // Pin anchors sit just above each head (ears/horns/hair top), so
    // the status pill and status bubble render above the person and
    // never cover her face (user rule 2026-12-27).
    // Anchors re-measured on the current artwork (head bbox centers,
    // y just above ears/horns/hair top): GPT head center x≈34.2,
    // horns top y≈30.4 — her pill must center there, not drift right.
    pins: {
      gemma: { x: 10, y: 45.2 },
      "groq-oss": { x: 34.2, y: 28.6 },
      sun: { x: 45.5, y: 63.8 },
      glm: { x: 55.2, y: 33.9 },
      "ms-deepseek": { x: 67.9, y: 25.4 },
      "groq-qwen": { x: 89.9, y: 48.6 },
    },
  },
  "城市雨夜": {
    hint: "荧屏灯火 · 雷雨交加",
    image: sceneImage(meetingSceneUrl, meetingScene720Url, meetingScene960Url, meetingScene1080Url, meetingScene1920Url, meetingThumbUrl),
    alt: "城市雨夜高层落地窗：整面落地玻璃外雨云、雾中高楼与城市灯火、玻璃布满雨滴、偶有闪电，屋内昏暗、只靠暖黄台灯与荧屏光。六人形象与长按简介1:1一致，身体中心从左到右黄紫蓝橙红绿，动作合职责，六人服饰与深海之境同款简洁风格（纯色主题裙装配白色围裙/内搭），全场三台电脑按朝向露屏——黄 DeepSeek 鲸鱼娘（算法工程师）在左侧白板前画算法流程图、紫 Qwen 执扇学姬（软件开发/技术文档）在左前景侧对观者用笔记本电脑写代码、只漏一窄条黄色屏幕、蓝 $un 蛇娘（项目经理）穿及膝蓝裙立在中间拿任务夹板、观者只见夹板背面（头到尾尖总长2.31米，短小蛇尾紧凑盘在脚边）、橙 GLM 黑狐娘（视觉设计师）在沙发上只用一台笔记本电脑做界面设计、观者只见笔记本背盖与上缘一线蓝光、旁边没有多余屏幕、身后只有一条大橙色狐尾垂在沙发上、红 Gemma 星辉猫娘（数据分析师）蹲在窗边地面上、双脚撑地、手搭膝盖、侧脸望向窗外雨夜，数据表放在窗台上、绿 GPT 白龙娘（软件测试/语音识别）戴耳机侧对观者、桌上笔记本只漏一窄条红色屏幕、并核对纸质测试清单",
    pins: {
      "ms-deepseek": { x: 16.5, y: 36 },
      "groq-qwen": { x: 31, y: 53 },
      sun: { x: 44.5, y: 28 },
      glm: { x: 54, y: 46.5 },
      // Gemma crouches on the floor beside the window 2026-12-27
      // (user: 蹲在窗户旁边看外面): feet flat, hands on knees, profile
      // gaze out at the rain; head center x≈67.6, ears top y≈36.
      gemma: { x: 67.6, y: 34.2 },
      "groq-oss": { x: 87.5, y: 51.5 },
    },
  },
  "深海之境": {
    hint: "深海穹顶 · 幽蓝水母",
    image: sceneImage(restSceneUrl, restScene720Url, restScene960Url, restScene1080Url, restScene1920Url, restThumbUrl),
    alt: "深海之境玻璃穹顶：穹顶外幽蓝深海、光束斜射入水、银蓝鱼群游动、气泡上升，珊瑚、水母与海龟，室内昏暗、暖黄台灯与屏幕光。六人形象与长按简介1:1一致，身体中心从左到右蓝橙黄紫红绿，动作合职责，全场三台电脑按朝向露屏、正对观者只露背屏与边缘光——蓝 $un 蛇娘（项目经理）坐在左侧紧凑盘起的短小蛇尾上侧身望着穹顶窗外看鱼、夹板放低在膝边、橙 GLM 黑狐娘（视觉设计师）在沙发上用笔记本电脑做界面设计、观者只见笔记本背盖与靠她一侧一线蓝光、身旁只有一条比例协调的大橙色狐尾、白尾尖垂在沙发边、黄 DeepSeek 鲸鱼娘（算法工程师）坐在穹顶窗台上看算法流程图、观者只见笔记本背盖与上缘一线紫光、身后只有一条比例协调的金色鲸尾、紫 Qwen 执扇学姬（软件开发/技术文档）在前景低桌旁手写技术文档、折扇放在桌上、红 Gemma 星辉猫娘（数据分析师）在贵妃榻上看图表数据、观者只见笔记本背盖与靠她一侧一窄条绿光、绿 GPT 白龙娘（软件测试/语音识别）在扶手椅里戴耳机用红笔审查纸质测试清单",
    pins: {
      sun: { x: 12.5, y: 44 },
      glm: { x: 31.5, y: 46.5 },
      "ms-deepseek": { x: 45.5, y: 32.5 },
      "groq-qwen": { x: 61.5, y: 52 },
      gemma: { x: 77.5, y: 35 },
      "groq-oss": { x: 88.5, y: 52.5 },
    },
  },
};

// Retained scene pre-decode cache (stage 3, user 2027-01-01:
// 三场景图预解码缓存切换不卡，原画不动）. The idle warm-up used to
// decode into throwaway Image objects: the bytes stayed in the
// HTTP cache but the decoded bitmap could be evicted, so a switch
// could still pay a full decode. Now every warmed image — all
// three scenes at the exact srcSet tier the given `sizes` picks,
// plus the three glass mattes — is retained in this module-level
// map for the life of the page (3 scenes × 2 size tiers + 3
// mattes at most), so switching scenes, including back to the one
// just left, paints from an already-decoded bitmap. The artwork
// files themselves are untouched; warming is idle-only and never
// competes with the hero image.
const sceneWarmCache = new Map<string, HTMLImageElement>();
function warmSceneImages(sizes: string) {
  for (const key of SCENE_ORDER) {
    const id = `${key}|${sizes}`;
    if (!sceneWarmCache.has(id)) {
      const img = new Image();
      img.srcset = SCENES[key].image.srcSet;
      img.sizes = sizes;
      img.src = SCENES[key].image.src;
      sceneWarmCache.set(id, img);
      void img.decode().catch(() => {});
    }
    const matteId = `${key}|matte`;
    if (!sceneWarmCache.has(matteId)) {
      const matte = new Image();
      matte.src = SCENE_MATTES[key] ?? "";
      sceneWarmCache.set(matteId, matte);
      void matte.decode().catch(() => {});
    }
  }
  // Probe diagnostic, mirroring __glassRegistry: which warmed
  // images are retained and fully decoded right now.
  (window as unknown as { __sceneWarm?: unknown }).__sceneWarm = () =>
    [...sceneWarmCache.entries()].map(([id, img]) => ({
      id,
      complete: img.complete,
      naturalWidth: img.naturalWidth,
    }));
}

type Office = ApiResponse<typeof api, "getOffice">;
type Member = Office["members"][number];
function portraitFor(member: Member): string | undefined {
  return PORTRAITS[member.key];
}
type Task = Office["tasks"][number];
type StatusLog = Office["statusLogs"][number];
const ACTOR_LABELS: Record<StatusLog["actor"], string> = {
  user: "你", sun: "$un", board: "看板", system: "系统", unknown: "未记录",
};

type WorkLog = Office["workLogs"][number];
// Member names inside a log line wear their theme colour (same six
// colours as everywhere else); the rest of the line stays neutral.
const LOG_NAME_COLORS: [string, string][] = [
  ["DeepSeek", "#eab308"], ["GPT-OSS", "#22c55e"], ["Gemma", "#ef4444"],
  ["Qwen", "#a855f7"], ["GLM", "#f97316"], ["$un", "#3b82f6"],
];
function colorizeLogText(text: string): ReactNode {
  let best: { name: string; color: string; at: number } | null = null;
  for (const [name, color] of LOG_NAME_COLORS) {
    const at = text.indexOf(name);
    if (at >= 0 && (!best || at < best.at)) best = { name, color, at };
  }
  if (!best) return text;
  return (
    <>
      {text.slice(0, best.at)}
      <span className="font-semibold" style={{ color: best.color }}>{best.name}</span>
      {text.slice(best.at + best.name.length)}
    </>
  );
}
// 工作日志（全链路）：任务全生命周期 + 状态变更合并成一条时间线。
// 信息密度精简只用在这里：每条一行小字（时间 · 内容），无卡片包裹，
// 盒内限高滚动；可按全部/任务/状态过滤，一键清空带二次确认。
// 双击（或双击手势/键盘）一条打开完整详情。
// Exit-collapse rule (user 2026-12-28, latest version): fold state
// is NEVER saved. Leaving the space OR switching it to the
// background (visibilitychange hidden + pagehide / beforeunload)
// collapses every fold, so coming back always lands on the default
// 只显示一个. Closing a detail sheet / status sheet / viewer inside
// the space does not collapse anything. Leaving/backgrounding
// broadcasts one collapse event; every fold panel subscribes via
// useCollapseOnExit and resets to its default. No localStorage, no
// server persistence — a fresh entry starts collapsed too.
const COLLAPSE_ALL_EVENT = "agent-collapse-all-folds";
function collapseAllFolds() {
  window.dispatchEvent(new Event(COLLAPSE_ALL_EVENT));
}
function useCollapseOnExit(reset: () => void) {
  const resetRef = useRef(reset);
  resetRef.current = reset;
  useEffect(() => {
    const onCollapse = () => resetRef.current();
    window.addEventListener(COLLAPSE_ALL_EVENT, onCollapse);
    return () => window.removeEventListener(COLLAPSE_ALL_EVENT, onCollapse);
  }, []);
}
// Popup exit-animation presence (2027-01-01 deepening round): an
// open → closing → closed state machine around every liquid-glass
// popup. The close paths themselves are untouched — backdrop tap,
// Escape, cancel and async confirm handlers all run exactly when
// they ran before (confirm still waits for success, validation
// failure still keeps the sheet open, nothing is optimistic). Only
// the unmount is deferred: when the controlling value goes null the
// last rendered snapshot stays mounted for the 200ms exit animation
// (150ms under prefers-reduced-motion, matching theme.css) with
// `closing` set so the popup renders pointer-events:none and cannot
// be re-triggered, then the timer unmounts it. Reopening during the
// exit (or switching straight to another target) cancels the timer
// and bumps `session`, so the new popup mounts fresh with its
// entrance and clean internal state — no residue, no stuck backdrop.
// A same-target value refresh (the 3s status poll) updates the
// snapshot in place on the same mount, so neither entrance nor exit
// ever replays and a closing popup is never resurrected by a poll.
// Backgrounding finishes any exit immediately (timers throttle in
// hidden tabs), and unmounting clears the timer.
const MODAL_EXIT_MS = 200;
const MODAL_EXIT_REDUCED_MS = 150;
function useModalPresence<T>(
  value: T | null | undefined,
  keyOf: (v: T) => string,
): { rendered: T | null; closing: boolean; session: number } {
  const [rendered, setRendered] = useState<T | null>(null);
  const [closing, setClosing] = useState(false);
  const [session, setSession] = useState(0);
  const timerRef = useRef<number | null>(null);
  const renderedKeyRef = useRef<string | null>(null);
  const closingRef = useRef(false);
  const keyOfRef = useRef(keyOf);
  keyOfRef.current = keyOf;
  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);
  const finishClose = useCallback(() => {
    clearTimer();
    closingRef.current = false;
    renderedKeyRef.current = null;
    setClosing(false);
    setRendered(null);
  }, [clearTimer]);
  useEffect(() => {
    if (value != null) {
      const key = keyOfRef.current(value);
      if (closingRef.current || renderedKeyRef.current !== key) {
        clearTimer();
        closingRef.current = false;
        renderedKeyRef.current = key;
        setClosing(false);
        setRendered(value);
        setSession((s) => s + 1);
      } else {
        setRendered(value);
      }
      return;
    }
    if (renderedKeyRef.current !== null && !closingRef.current) {
      closingRef.current = true;
      setClosing(true);
      // Focus leaves with the popup, exactly as the instant unmount
      // dropped it before; the exit is visual only.
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      clearTimer();
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      timerRef.current = window.setTimeout(
        finishClose,
        reduced ? MODAL_EXIT_REDUCED_MS : MODAL_EXIT_MS,
      );
    }
  }, [value, clearTimer, finishClose]);
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "hidden" && closingRef.current) finishClose();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [finishClose]);
  useEffect(() => clearTimer, [clearTimer]);
  return { rendered, closing, session };
}
// Fold limited area (user 2026-12-28, replacing the collapse
// scroll-back which jumped to the top of the page): expanded fold
// content lives in a capped region showing at most 2 rows/items at
// once (work log: 3, user 2027-01-01; every other fold stays 2)
// once; anything beyond scrolls INSIDE the region
// (overscroll-contain, the page itself does not move). The 收起
// toggle sits outside the region, so it is always reachable, and
// collapsing performs NO page scroll at all — the view stays where
// it is and the panel simply returns to showing one. The cap is
// measured from the real rendered rows (first 2 row tops), so a
// phone single column shows exactly 2 items and wider grids show
// 2 rows. Every fold panel uses this: roster, rules, Token中心，
// 通道健康， board columns, work log, card sub-lists.
function FoldScrollArea({
  expanded, className = "", label, maxRows = 2, children,
}: {
  expanded: boolean; className?: string; label?: string; maxRows?: number; children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [cap, setCap] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !expanded) { setCap(null); return; }
    const measure = () => {
      let kids = Array.from(el.children) as HTMLElement[];
      const only = kids.length === 1 ? kids[0] : undefined;
      if (only && (only.tagName === "UL" || only.tagName === "OL")) {
        kids = Array.from(only.children) as HTMLElement[];
      }
      if (kids.length <= maxRows) { setCap(null); return; }
      const tops: number[] = [];
      for (const k of kids) {
        if (!tops.some((t) => Math.abs(t - k.offsetTop) < 2)) tops.push(k.offsetTop);
      }
      tops.sort((a, b) => a - b);
      if (tops.length <= maxRows) { setCap(null); return; }
      const lastVisibleTop = tops[maxRows - 1] ?? 0;
      let bottom = 0;
      for (const k of kids) {
        if (Math.abs(k.offsetTop - lastVisibleTop) < 2) {
          bottom = Math.max(bottom, k.offsetTop + k.offsetHeight);
        }
      }
      const next = bottom > 0 ? bottom : null;
      setCap((prev) => (prev != null && next != null && Math.abs(prev - next) < 1 ? prev : next));
    };
    measure();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    if (ro) {
      ro.observe(el);
      Array.from(el.children).forEach((c) => ro.observe(c));
    }
    window.addEventListener("resize", measure);
    return () => { ro?.disconnect(); window.removeEventListener("resize", measure); };
  }, [expanded, children, maxRows]);
  return (
    <div
      ref={ref}
      data-fold-scroll={expanded ? "expanded" : "collapsed"}
      aria-label={label}
      className={`fold-scroll relative ${expanded ? "touch-pan-y overflow-y-auto overscroll-contain" : ""} ${className}`}
      style={expanded && cap != null ? { maxHeight: cap } : undefined}
    >
      {children}
    </div>
  );
}
// Toggling a fold never scrolls the page (user 2026-12-28): the
// limited area above keeps the panel compact, so 收起 just returns
// to showing one with the view left exactly where it was.
function foldToggleHandler(_open: boolean, toggle: () => void) {
  return () => { toggle(); };
}

const WorkLogBox = function WorkLogBox({ logs, className = "", onClear }: {
  logs: WorkLog[]; className?: string;
  // Resolves to an error message, or null on success.
  onClear?: () => Promise<string | null>;
}) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<"all" | "task" | "status">("all");
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState("");
  const [detail, setDetail] = useState<WorkLog | null>(null);
  const logDetailPresence = useModalPresence(detail, (log) => log.id);
  // Stacking-data fold (user rule 2026-12-28, unified: every fold
  // panel defaults to exactly one item): open box shows only the
  // latest 1 entry; 展开全部 reveals the rest (scroll-capped),
  // 收起 returns to 1 — same fold language as roster/board/memory.
  // One shared expanded state across the 全部/任务/状态 filter tabs
  // (user 2027-01-01): expanding in 全部 keeps 任务 and 状态 expanded
  // when swiped/tapped to, and collapsing in any tab collapses all
  // three — switching tabs never resets it. Exit/background still
  // auto-collapses via useCollapseOnExit below.
  const [expandedAll, setExpandedAll] = useState(false);
  useCollapseOnExit(() => { setOpen(false); setExpandedAll(false); setDetail(null); setConfirmingClear(false); });
  const lastTapRef = useRef<{ id: string; at: number } | null>(null);
  const panelId = useId();
  const shown = filter === "all" ? logs : logs.filter((l) => l.kind === filter);
  const visibleLogs = expandedAll ? shown : shown.slice(0, 1);
  const handleRowClick = (log: WorkLog, clickDetail: number) => {
    if (clickDetail === 0) { setDetail(log); return; }
    const now = Date.now();
    const last = lastTapRef.current;
    if (last && last.id === log.id && now - last.at < 380) {
      lastTapRef.current = null;
      setDetail(log);
    } else {
      lastTapRef.current = { id: log.id, at: now };
    }
  };
  const handleClear = async () => {
    if (!onClear || clearing) return;
    setClearing(true);
    setClearError("");
    const error = await onClear();
    setClearing(false);
    if (error) setClearError(error);
    else setConfirmingClear(false);
  };
  return (
    <div data-fold-anchor="" className={`stable-panel liquid-glass-dark relative overflow-hidden rounded-[18px] ${className}`}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={`工作日志，共 ${logs.length} 条，${open ? "点击收起" : "点击展开"}`}
        onClick={foldToggleHandler(open, () => setOpen(!open))}
        className="fixed-head-band liquid-btn relative flex w-full items-center gap-3 px-[17px] py-3 text-left"
      >
        <span className="relative font-display text-base font-semibold">工作日志</span>
        <LensBadge stable className="rounded-full px-3 py-1 text-xs text-amber-100/90">{logs.length} 条</LensBadge>
        <span aria-hidden="true" className="h-px min-w-3 flex-1 bg-gradient-to-r from-[rgba(201,151,79,0.4)] via-[rgba(201,151,79,0.18)] to-transparent" />
        <span aria-hidden="true" className="icon-glass icon-glass-clear flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/10">
          <svg viewBox="0 0 24 24" className={`h-4 w-4 shrink-0 transition-transform duration-200 ${open ? "rotate-180" : ""}`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="m6 9 6 6 6-6" />
          </svg>
        </span>
      </button>
      {open && (
        <div id={panelId} className="border-t border-white/[0.08] px-3 pb-3 pt-3">
          <div className="mb-2 flex items-center gap-2">
            <GlassTabs stable glassPriority={86}
              aria-label="工作日志过滤"
              size="lg"
              value={filter}
              onValueChange={(v) => { setFilter(v); }}
              highlightClassName="bg-[rgb(28,52,148)]"
              className="border border-white/[0.12] bg-[rgba(24,30,36,0.92)]"
              options={([["all", "全部"], ["task", "任务"], ["status", "状态"]] as const).map(([key, label]) => ({
                value: key,
                "aria-label": `只看${label}日志${filter === key ? "（当前）" : ""}`,
                label,
              }))}
            />
            <span className="hidden text-[11px] text-[var(--dim)] min-[420px]:inline">双击一条查看详情</span>
            <span aria-hidden="true" className="flex-1" />
            {onClear && !confirmingClear && (
              <CappedGlassButton
                stable
                material="tinted"
                disabled={logs.length === 0}
                ariaLabel="一键删除全部工作日志"
                onClick={() => setConfirmingClear(true)}
                className="liquid-btn flex min-h-11 shrink-0 items-center rounded-full border border-red-200/35 bg-[rgba(127,29,29,0.55)] px-3 text-[11px] font-medium text-red-100 disabled:opacity-45"
              >
                一键删除
              </CappedGlassButton>
            )}
          </div>
          {onClear && confirmingClear && (
            <div className="glass-pop mb-2 flex flex-wrap items-center gap-2 rounded-[11px] border border-red-200/40 bg-red-500/[0.16] px-3 py-2" role="alert">
              <p className="min-w-0 flex-1 text-xs text-red-100">
                确定清空全部工作日志？删除后无法恢复。
                {clearError && <span className="block text-red-200">{clearError}</span>}
              </p>
              <GlassButton
                stable
                type="button"
                size="md"
                material="tinted"
                disabled={clearing}
                onClick={handleClear}
                className="shrink-0 bg-[rgb(190,40,40)] text-white"
              >
                {clearing ? "删除中…" : "确认清空"}
              </GlassButton>
              <GlassButton
                stable
                type="button"
                size="md"
                disabled={clearing}
                onClick={() => { setConfirmingClear(false); setClearError(""); }}
                className="shrink-0"
              >
                取消
              </GlassButton>
            </div>
          )}
          {shown.length === 0 ? (
            <p className="px-1 py-3 text-center text-xs text-[var(--dim)]">暂无工作日志</p>
          ) : (
            <>
            <FoldScrollArea expanded={expandedAll} maxRows={3} label="工作日志列表，展开时最多同时显示 3 条，区域内滑动查看其余">
            <ul className="space-y-2 py-1">
              {visibleLogs.map((log) => (
                <li key={log.id}>
                  <button
                    type="button"
                    aria-label={`${log.text}。双击查看详细信息`}
                    onClick={(e) => handleRowClick(log, e.detail)}
                    onDoubleClick={() => setDetail(log)}
                    className="liquid-btn flex w-full items-baseline gap-3 rounded-[11px] px-3 py-3.5 text-left text-xs leading-5"
                  >
                    <span className="w-[74px] shrink-0 tabular-nums text-[var(--dim)]">
                      {new Date(log.createdAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                    </span>
                    <span
                      aria-hidden="true"
                      className="dot-glass h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ ["--dot" as string]: log.kind === "task" ? "#c9974f" : "#38bdf8" }}
                    />
                    <span className="min-w-0 flex-1 truncate text-[var(--text)]/90">{colorizeLogText(log.text)}</span>
                  </button>
                </li>
              ))}
            </ul>
            </FoldScrollArea>
            {shown.length > 1 && (
              <LensFoldButton
                stable
                open={expandedAll}
                onClick={() => setExpandedAll(!expandedAll)}
                label={expandedAll ? "收起" : `展开全部（其余 ${shown.length - 1} 条）`}
                aria={expandedAll ? "收起工作日志，只显示最近 1 条" : `展开全部工作日志，其余 ${shown.length - 1} 条`}
                className="mt-2"
              />
            )}
            </>
          )}
        </div>
      )}
      {logDetailPresence.rendered && (
        <WorkLogDetailModal
          key={logDetailPresence.session}
          log={logDetailPresence.rendered}
          closing={logDetailPresence.closing}
          onClose={() => setDetail(null)}
        />
      )}
    </div>
  );
};

// Full detail for one work-log entry (double-click / double-tap a row):
// untruncated text, exact time, actor, event and the server detail lines.
function WorkLogDetailModal({ log, closing = false, onClose }: { log: WorkLog; closing?: boolean; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  useLayoutEffect(() => {
    // The lock releases the moment the exit starts, so the page is
    // scrollable again while the sheet dematerializes.
    if (closing) return;
    const scrollY = window.scrollY;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
      if (window.scrollY !== scrollY) window.scrollTo(0, scrollY);
    };
  }, [closing]);
  const rows = [
    { label: "类型", value: log.kind === "task" ? "任务日志" : "状态日志" },
    { label: "事件", value: log.event || "—" },
    { label: "操作者", value: ACTOR_LABELS[log.actor] },
    {
      label: "时间",
      value: new Date(log.createdAt).toLocaleString("zh-CN", {
        year: "numeric", month: "numeric", day: "numeric",
        hour: "2-digit", minute: "2-digit", second: "2-digit",
      }),
    },
  ];
  return (
    <div
      className={`fixed inset-0 z-50 flex items-end justify-center px-3 pt-3 pb-safe sm:items-center sm:px-[17px] ${closing ? "pointer-events-none" : ""}`}
      role="dialog" aria-modal="true" aria-hidden={closing || undefined} aria-label={`工作日志详情：${log.title}`}
    >
      <button type="button" aria-label="关闭日志详情" className={`${closing ? "backdrop-out" : "backdrop-in"} absolute inset-0 bg-black/70 backdrop-blur-[2px]`} onClick={onClose} />
      <div data-glass-host="" className={`${closing ? "sheet-out" : "sheet-pop"} liquid-glass-strong relative flex max-h-full min-h-0 w-full max-w-lg flex-col overflow-hidden rounded-[18px]`}>
        <GlassSurfaceLayer priority={100} kind="modal" />
        <div className="min-h-0 overflow-y-auto p-[17px] sm:p-6">
        <div className="modal-head flex items-start gap-3">
          <span
            aria-hidden="true"
            className="dot-glass mt-2 h-2.5 w-2.5 shrink-0 rounded-full"
            style={{ ["--dot" as string]: log.kind === "task" ? "#c9974f" : "#38bdf8" }}
          />
          <div className="min-w-0 flex-1">
            <h2 className="font-display break-words text-lg font-semibold leading-7">{log.title}</h2>
            <p className="text-xs text-[var(--dim)]">{log.event} · {ACTOR_LABELS[log.actor]}</p>
          </div>
          <button
            type="button" onClick={onClose} aria-label="关闭"
            className="liquid-glass icon-glass liquid-btn flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-lg leading-none"
          >
            ×
          </button>
        </div>
        <p className="mt-3 whitespace-pre-wrap break-words rounded-[11px] border border-white/[0.09] bg-black/25 px-[17px] py-3 text-sm leading-6">{log.text}</p>
        {log.detail && log.detail !== log.text && (
          <p className="mt-3 whitespace-pre-wrap break-words rounded-[11px] bg-white/[0.04] px-[17px] py-3 text-sm leading-6 text-[var(--text)]/90">{log.detail}</p>
        )}
        <dl className="mt-[17px] grid grid-cols-2 gap-3">
          {rows.map((r) => (
            <div key={r.label} className="liquid-glass-dark rounded-[11px] px-3 py-3">
              <dt className="text-[11px] tracking-wide text-[var(--dim)]">{r.label}</dt>
              <dd className="mt-0.5 break-words text-sm font-medium">{r.value}</dd>
            </div>
          ))}
        </dl>
        </div>
      </div>
    </div>
  );
}

type MemberStatus = Member["status"];
type TaskStatus = Task["status"];
type Priority = Task["priority"];
// Create/edit form payload （第三批：多依赖 + 交接包 + 回滚点）.
type TaskFormValue = {
  title: string; detail: string; assigneeKey: string | null;
  status: TaskStatus; step: string; stepCurrent: number; stepTotal: number;
  priority: Priority; dependsOnTaskIds: number[];
  rollbackNote: string; handoffNote: string;
  requiresReview: boolean; isKey: boolean;
  acceptanceChecklist: { label: string }[];
};
// Status bubbles: idle blue, thinking orange, working yellow, done
// green, standby purple, recovering/blocked red — one color each,
// never reused for a member theme in the same set.
const STATUS: Record<MemberStatus, { label: string; colorName: string; dot: string; meaning: string }> = {
  idle: { label: "空闲", colorName: "蓝色", dot: "#3b82f6", meaning: "无任务，可接活" },
  working: { label: "工作中", colorName: "黄色", dot: "#eab308", meaning: "真调用技能干活" },
  thinking: { label: "思考中", colorName: "橙色", dot: "#f97316", meaning: "纯文本思考与输出" },
  done: { label: "已完成", colorName: "绿色", dot: "#22c55e", meaning: "已交付，45秒后回空闲" },
  standby: { label: "待命", colorName: "紫色", dot: "#a855f7", meaning: "人工暂停，不自动恢复" },
  recovering: { label: "受阻", colorName: "红色", dot: "#ef4444", meaning: "故障受阻，原因已记录" },
};
const TITLE_ORDER: MemberStatus[] = ["idle", "thinking", "recovering", "working", "standby", "done"];
const LEGEND_ORDER: MemberStatus[] = ["idle", "working", "thinking", "standby", "recovering", "done"];
const SELECTED_BLUE = "#38bdf8";
const STRIP_ORDER = ["gemma", "groq-oss", "sun", "glm", "ms-deepseek", "groq-qwen"];
const ROSTER_ORDER = ["sun", "ms-deepseek", "gemma", "groq-oss", "groq-qwen", "glm"];
const COLUMNS: { key: TaskStatus; label: string }[] = [
  { key: "todo", label: "待办" },
  { key: "doing", label: "进行中" },
  { key: "done", label: "已完成" },
];
const EXECUTION: Record<Task["executionState"], { label: string; color: string }> = {
  pending: { label: "待执行", color: "#f97316" },
  running: { label: "执行中", color: "#eab308" },
  done: { label: "已执行", color: "#22c55e" },
  failed: { label: "执行失败", color: "#ef4444" },
  blocked: { label: "已拦截 · 等待解除", color: "#a855f7" },
  paused: { label: "已暂停 · 待办", color: "#f97316" },
  review: { label: "待人工审核", color: "#38bdf8" },
  gate: { label: "待验收", color: "#fbbf24" },
};
// Priority has exactly two levels (user rule 2026-12-27): 普通 is
// blue, 紧急 is orange — in the selectors, on card badges and on the
// 紧急优先 button alike.
const PRIORITY: Record<Priority, { label: string; color: string; selectedCls: string }> = {
  normal: { label: "普通", color: "#60a5fa", selectedCls: "liquid-deep-blue" },
  urgent: { label: "紧急", color: "#fb923c", selectedCls: "liquid-orange" },
};
const PRIORITY_ORDER: Priority[] = ["normal", "urgent"];

// Deterministic particle fields (seeded, stable across renders and
// scene switches): three depth tiers each for snow, rain and bubbles.
// Snowflake tiers (user spec 2026-12-28): hexagonal flakes in three
// sizes — small 3rpx, medium 6rpx, large 9rpx — with small most
// frequent and large rarest (60% / 30% / 10% of the field, see the
// tier split below). rpx converts on a 750-wide design: the scene
// stage width is the 750rpx design width, so 1rpx = stageWidth/750
// CSS px (phone stage ~358px → ~1.4/2.9/4.3px; desktop stage
// 1104px → ~4.4/8.8/13.2px). No blur tier: the hexagonal shape
// (six branched arms + hexagon core) stays crisp at every size.
const FLAKE_LAYERS = [
  { sizeRpx: 3, vTerm: 1.55, opacityMin: 0.75, opacityMax: 0.95, swayMin: 1.2, swayMax: 2.4 },
  { sizeRpx: 6, vTerm: 2.35, opacityMin: 0.85, opacityMax: 1, swayMin: 2, swayMax: 3.6 },
  { sizeRpx: 9, vTerm: 3.3, opacityMin: 0.9, opacityMax: 1, swayMin: 2.8, swayMax: 5 },
];
// One unified outdoor snowfield for the whole world outside the
// chalet (user spec 2026-12-27): every flake falls left-to-right at
// 45 degrees on the same wind, with natural per-flake size, speed
// and sway — NOT separate per-window trajectories. A flake seen in
// the left window continues behind the wall/curtain between the
// windows (the glass mask occludes it there) and re-emerges in the
// right window on the same 45-degree line, exactly like real snow
// outside one building. Coordinates are percent of the 16:10 scene;
// 45 degrees on screen means dx_px = dy_px, i.e. in percent units
// vx = vy * 10/16. The field spans x -42..84 so trajectories enter
// from above the bookshelf wall and cross both windows.
const SNOW_FIELD = { x0: -42, x1: 84, yTop: -4, yBottom: 40 };
const FLAKES = Array.from({ length: 480 }, (_, i) => {
  const rnd = (s: number) => {
    const u = Math.sin(i * 127.1 + s * 311.7) * 43758.5453;
    return u - Math.floor(u);
  };
  // Frequency: small 60% > medium 30% > large 10%.
  const tier = rnd(2) < 0.6 ? 0 : rnd(2) < 0.9 ? 1 : 2;
  const layer = FLAKE_LAYERS[tier] ?? FLAKE_LAYERS[0]!;
  const x = SNOW_FIELD.x0 + rnd(1) * (SNOW_FIELD.x1 - SNOW_FIELD.x0);
  const y = SNOW_FIELD.yTop + rnd(5) * (SNOW_FIELD.yBottom - SNOW_FIELD.yTop);
  return {
    x, y, tier,
    sizeRpx: layer.sizeRpx,
    vTerm: layer.vTerm * (0.82 + rnd(3) * 0.36),
    vyFactor: 0.55 + rnd(9) * 0.45,
    windJitter: 0.8 + rnd(10) * 0.45,
    phase: rnd(11) * Math.PI * 2,
    swayAmp: layer.swayMin + rnd(12) * (layer.swayMax - layer.swayMin),
    swayFreq: 0.45 + rnd(13) * 0.65,
    rot0: rnd(14) * 360,
    rotSpeed: (rnd(7) < 0.5 ? -1 : 1) * (4 + rnd(8) * 14),
    opacity: layer.opacityMin + rnd(6) * (layer.opacityMax - layer.opacityMin),
  };
});
const RAIN_LAYERS = [
  { lenMin: 10, lenMax: 18, speedMin: 430, speedMax: 630, width: 1, opacityMin: 0.1, opacityMax: 0.22 },
  { lenMin: 18, lenMax: 30, speedMin: 660, speedMax: 910, width: 1.3, opacityMin: 0.16, opacityMax: 0.3 },
  { lenMin: 30, lenMax: 48, speedMin: 960, speedMax: 1320, width: 1.6, opacityMin: 0.22, opacityMax: 0.38 },
];
const RAIN = Array.from({ length: 380 }, (_, i) => {
  const rnd = (s: number) => {
    const u = Math.sin(i * 149.3 + s * 271.9) * 28001.8384;
    return u - Math.floor(u);
  };
  const tier = rnd(2) < 0.55 ? 0 : rnd(2) < 0.87 ? 1 : 2;
  const layer = RAIN_LAYERS[tier] ?? RAIN_LAYERS[0]!;
  return {
    u: -0.08 + rnd(1) * 0.9,
    v: -0.05 + rnd(6) * 0.66,
    len: layer.lenMin + rnd(3) * (layer.lenMax - layer.lenMin),
    speed: layer.speedMin + rnd(4) * (layer.speedMax - layer.speedMin),
    width: layer.width,
    opacity: layer.opacityMin + rnd(5) * (layer.opacityMax - layer.opacityMin),
    jitter: 0.9 + rnd(7) * 0.2,
  };
});
const BUBBLE_LAYERS = [
  { rMin: 1.4, rMax: 2.8, speedMin: 14, speedMax: 24, opacityMin: 0.18, opacityMax: 0.34 },
  { rMin: 2.8, rMax: 4.6, speedMin: 24, speedMax: 38, opacityMin: 0.28, opacityMax: 0.46 },
  { rMin: 4.6, rMax: 7.4, speedMin: 38, speedMax: 56, opacityMin: 0.36, opacityMax: 0.55 },
];
const BUBBLES = Array.from({ length: 96 }, (_, i) => {
  const rnd = (s: number) => {
    const u = Math.sin(i * 173.7 + s * 317.3) * 39847.2917;
    return u - Math.floor(u);
  };
  const tier = rnd(2) < 0.52 ? 0 : rnd(2) < 0.86 ? 1 : 2;
  const layer = BUBBLE_LAYERS[tier] ?? BUBBLE_LAYERS[0]!;
  return {
    u: 0.105 + rnd(1) * 0.665,
    v: 0.08 + rnd(6) * 0.38,
    r: layer.rMin + rnd(3) * (layer.rMax - layer.rMin),
    speed: layer.speedMin + rnd(4) * (layer.speedMax - layer.speedMin),
    opacity: layer.opacityMin + rnd(5) * (layer.opacityMax - layer.opacityMin),
    phase: rnd(7) * Math.PI * 2,
    swayAmp: 2 + rnd(8) * 5,
    swayFreq: 0.7 + rnd(9) * 0.9,
  };
});
const FISH = Array.from({ length: 18 }, (_, i) => {
  const rnd = (s: number) => {
    const u = Math.sin(i * 271.9 + s * 197.3) * 24634.6345;
    return u - Math.floor(u);
  };
  const tier = rnd(2) < 0.45 ? 0 : rnd(2) < 0.82 ? 1 : 2;
  return {
    u: 0.06 + rnd(1) * 0.76,
    v: 0.13 + rnd(6) * 0.27,
    len: ([22, 36, 56][tier] ?? 36) + rnd(3) * ([10, 14, 20][tier] ?? 14),
    speed: ([16, 24, 34][tier] ?? 24) + rnd(4) * 12,
    dir: rnd(5) < 0.62 ? 1 : -1,
    opacity: ([0.34, 0.5, 0.68][tier] ?? 0.5) + rnd(7) * 0.1,
    phase: rnd(8) * Math.PI * 2,
    bobAmp: 2 + rnd(9) * 4,
  };
});
const GOD_RAYS = [
  { u: 0.3, width: 0.055, slant: 0.045, alpha: 0.1, phase: 0 },
  { u: 0.42, width: 0.085, slant: 0.06, alpha: 0.13, phase: 1.7 },
  { u: 0.53, width: 0.05, slant: 0.04, alpha: 0.09, phase: 3.1 },
  { u: 0.63, width: 0.075, slant: 0.055, alpha: 0.11, phase: 4.4 },
  { u: 0.74, width: 0.045, slant: 0.035, alpha: 0.08, phase: 5.6 },
];

// One crisp hexagonal snowflake sprite shared by all three size
// tiers (six branched arms + hexagon core, light blue-white),
// pre-rendered once. The arms span 60 of the 72px sprite, so the
// draw size scales by 72/60 to make the flake itself exactly
// 3/6/9rpx across.
function makeFlakeSprite(): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = 72;
  canvas.height = 72;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  const drawFlake = (c: CanvasRenderingContext2D) => {
    c.translate(36, 36);
    c.strokeStyle = "rgba(216,238,255,0.92)";
    c.lineCap = "round";
    c.lineJoin = "round";
    c.shadowColor = "rgba(170,216,255,0.85)";
    c.shadowBlur = 3;
    for (let k = 0; k < 6; k++) {
      c.save();
      c.rotate((k * Math.PI) / 3);
      c.lineWidth = 3.4;
      c.beginPath();
      c.moveTo(0, -4); c.lineTo(0, -30);
      c.moveTo(0, -19); c.lineTo(-8.5, -27);
      c.moveTo(0, -19); c.lineTo(8.5, -27);
      c.moveTo(0, -11); c.lineTo(-6, -16.5);
      c.moveTo(0, -11); c.lineTo(6, -16.5);
      c.stroke();
      c.restore();
    }
    c.lineWidth = 3;
    c.beginPath();
    for (let k = 0; k < 6; k++) {
      const a = (k * Math.PI) / 3 + Math.PI / 6;
      const x = Math.cos(a) * 6.4;
      const y = Math.sin(a) * 6.4;
      if (k === 0) c.moveTo(x, y);
      else c.lineTo(x, y);
    }
    c.closePath();
    c.stroke();
  };
  drawFlake(ctx);
  return canvas;
}

function GoogleIcon({ size = 20 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" className="shrink-0">
      <path fill="#4285f4" d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z" />
      <path fill="#34a853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z" />
      <path fill="#fbbc05" d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z" />
      <path fill="#ea4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09C6.22 6.86 8.87 4.75 12 4.75z" />
    </svg>
  );
}

// Brand marks for the scene bubble labels only (member cards keep their
// portraits): each company's official mark, complete and uncropped in
// a liquid-glass circular badge.
function BrandIcon({ memberKey, size = 18 }: { memberKey: string; size?: number }) {
  const uid = useId().replace(/:/g, "");
  const markSize = Math.round(size * 0.77);
  const badge = (bg: string, children: ReactNode) => (
    <span
      aria-hidden="true"
      className="icon-glass icon-glass-clear flex shrink-0 items-center justify-center overflow-hidden rounded-full"
      style={{ width: size, height: size, background: bg === "#ffffff" ? "rgba(255,255,255,0.88)" : bg }}
    >
      {children}
    </span>
  );
  const mark = (children: ReactNode) => (
    <svg viewBox="0 0 24 24" aria-hidden="true" style={{ width: markSize, height: markSize }}>{children}</svg>
  );
  switch (memberKey) {
    case "gemma":
      return badge("#ffffff", (
        <span className="flex" style={{ width: markSize, height: markSize }}>
          <GoogleIcon size={markSize} />
        </span>
      ));
    case "ms-deepseek":
      return badge("#ffffff", mark(
        <path fill="#4d6bfe" d="M23.748 4.651c-.254-.124-.364.113-.512.233c-.051.04-.094.09-.137.137c-.372.397-.806.657-1.373.626c-.829-.046-1.537.214-2.163.848c-.133-.782-.575-1.248-1.247-1.548c-.352-.155-.708-.311-.955-.65c-.172-.24-.219-.509-.305-.774c-.055-.16-.11-.323-.293-.35c-.2-.031-.278.136-.356.276c-.313.572-.434 1.202-.422 1.84c.027 1.436.633 2.58 1.838 3.393c.137.094.172.187.129.323c-.082.28-.18.553-.266.833c-.055.179-.137.218-.328.14a5.5 5.5 0 0 1-1.737-1.179c-.857-.828-1.631-1.743-2.597-2.46a12 12 0 0 0-.689-.47c-.985-.957.13-1.743.387-1.836c.27-.098.094-.433-.778-.428c-.872.003-1.67.295-2.687.685a3 3 0 0 1-.465.136a9.6 9.6 0 0 0-2.883-.101c-1.885.21-3.39 1.1-4.497 2.622C.082 8.776-.231 10.854.152 13.02c.403 2.284 1.568 4.175 3.36 5.653c1.857 1.533 3.997 2.284 6.438 2.14c1.482-.085 3.132-.284 4.994-1.86c.47.234.962.328 1.78.398c.629.058 1.235-.031 1.705-.129c.735-.155.684-.836.418-.961c-2.155-1.004-1.682-.595-2.112-.926c1.095-1.295 2.768-3.598 3.284-6.733c.05-.346.115-.834.108-1.114c-.004-.171.035-.238.23-.257a4.2 4.2 0 0 0 1.545-.475c1.397-.763 1.96-2.016 2.093-3.517c.02-.23-.004-.467-.247-.588M11.58 18.168c-2.088-1.642-3.101-2.183-3.52-2.16c-.39.024-.32.472-.234.763c.09.288.207.487.371.74c.114.167.192.416-.113.603c-.673.416-1.842-.14-1.897-.168c-1.361-.801-2.5-1.86-3.301-3.306c-.775-1.393-1.225-2.888-1.299-4.482c-.02-.385.094-.522.477-.592a4.7 4.7 0 0 1 1.53-.038c2.131.311 3.946 1.264 5.467 2.774c.868.86 1.525 1.887 2.202 2.89c.72 1.066 1.494 2.082 2.48 2.915c.348.291.626.513.892.677c-.802.09-2.14.109-3.055-.615zm1.001-6.44a.306.306 0 0 1 .415-.287a.3.3 0 0 1 .113.074a.3.3 0 0 1 .086.214c0 .17-.136.307-.308.307a.303.303 0 0 1-.306-.307m3.11 1.596c-.2.081-.4.151-.591.16a1.25 1.25 0 0 1-.798-.254c-.274-.23-.47-.358-.551-.758a1.7 1.7 0 0 1 .015-.588c.07-.327-.007-.537-.238-.727c-.188-.156-.426-.199-.689-.199a.6.6 0 0 1-.254-.078a.253.253 0 0 1-.114-.358a1 1 0 0 1 .192-.21c.356-.202.767-.136 1.146.016c.352.144.618.408 1.001.782c.392.451.462.576.685.915c.176.264.336.536.446.848c.066.194-.02.353-.25.45" />,
      ));
    case "groq-qwen":
      return badge("#ffffff", mark(
        <>
          <defs>
            <linearGradient id={`qwen-grad-${uid}`} x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#6336e7" />
              <stop offset="100%" stopColor="#6f69f7" />
            </linearGradient>
          </defs>
          <path fill={`url(#qwen-grad-${uid})`} fillRule="evenodd" d="M12.604 1.34c.393.69.784 1.382 1.174 2.075a.18.18 0 0 0 .157.091h5.552c.174 0 .322.11.446.327l1.454 2.57c.19.337.24.478.024.837-.26.43-.513.864-.76 1.3l-.367.658c-.106.196-.223.28-.04.512l2.652 4.637c.172.301.111.494-.043.77-.437.785-.882 1.564-1.335 2.34-.159.272-.352.375-.68.37-.777-.016-1.552-.01-2.327.016a.099.099 0 0 0-.081.05 575.097 575.097 0 0 1-2.705 4.74c-.169.293-.38.363-.725.364-.997.003-2.002.004-3.017.002a.537.537 0 0 1-.465-.271l-1.335-2.323a.09.09 0 0 0-.083-.049H4.982c-.285.03-.553-.001-.805-.092l-1.603-2.77a.543.543 0 0 1-.002-.54l1.207-2.12a.198.198 0 0 0 0-.197 550.951 550.951 0 0 1-1.875-3.272l-.79-1.395c-.16-.31-.173-.496.095-.965.465-.813.927-1.625 1.387-2.436.132-.234.304-.334.584-.335a338.3 338.3 0 0 1 2.589-.001.124.124 0 0 0 .107-.063l2.806-4.895a.488.488 0 0 1 .422-.246c.524-.001 1.053 0 1.583-.006L11.704 1c.341-.003.724.032.9.34zm-3.432.403a.06.06 0 0 0-.052.03L6.254 6.788a.157.157 0 0 1-.135.078H3.253c-.056 0-.07.025-.041.074l5.81 10.156c.025.042.013.062-.034.063l-2.795.015a.218.218 0 0 0-.2.116l-1.32 2.31c-.044.078-.021.118.068.118l5.716.008c.046 0 .08.02.104.061l1.403 2.454c.046.081.092.082.139 0l5.006-8.76.783-1.382a.055.055 0 0 1 .096 0l1.424 2.53a.122.122 0 0 0 .107.062l2.763-.02a.04.04 0 0 0 .035-.02.041.041 0 0 0 0-.04l-2.9-5.086a.108.108 0 0 1 0-.113l.293-.507 1.12-1.977c.024-.041.012-.062-.035-.062H9.2c-.059 0-.073-.026-.043-.077l1.434-2.505a.107.107 0 0 0 0-.114L9.225 1.774a.06.06 0 0 0-.053-.031zm6.29 8.02c.046 0 .058.02.034.06l-.832 1.465-2.613 4.585a.056.056 0 0 1-.05.029.058.058 0 0 1-.05-.029L8.498 9.841c-.02-.034-.01-.052.028-.054l.216-.012 6.722-.012z" />
        </>,
      ));
    case "groq-oss":
      return badge("#ffffff", mark(
        <path fill="#000000" d="M22.282 9.821a6 6 0 0 0-.516-4.91a6.05 6.05 0 0 0-6.51-2.9A6.065 6.065 0 0 0 4.981 4.18a6 6 0 0 0-3.998 2.9a6.05 6.05 0 0 0 .743 7.097a5.98 5.98 0 0 0 .51 4.911a6.05 6.05 0 0 0 6.515 2.9A6 6 0 0 0 13.26 24a6.06 6.06 0 0 0 5.772-4.206a6 6 0 0 0 3.997-2.9a6.06 6.06 0 0 0-.747-7.073M13.26 22.43a4.48 4.48 0 0 1-2.876-1.04l.141-.081l4.779-2.758a.8.8 0 0 0 .392-.681v-6.737l2.02 1.168a.07.07 0 0 1 .038.052v5.583a4.504 4.504 0 0 1-4.494 4.494M3.6 18.304a4.47 4.47 0 0 1-.535-3.014l.142.085l4.783 2.759a.77.77 0 0 0 .78 0l5.843-3.369v2.332a.08.08 0 0 1-.033.062L9.74 19.95a4.5 4.5 0 0 1-6.14-1.646M2.34 7.896a4.5 4.5 0 0 1 2.366-1.973V11.6a.77.77 0 0 0 .388.677l5.815 3.354l-2.02 1.168a.08.08 0 0 1-.071 0l-4.83-2.786A4.504 4.504 0 0 1 2.34 7.872zm16.597 3.855l-5.833-3.387L15.119 7.2a.08.08 0 0 1 .071 0l4.83 2.791a4.494 4.494 0 0 1-.676 8.105v-5.678a.79.79 0 0 0-.407-.667m2.01-3.023l-.141-.085-4.774-2.782a.78.78 0 0 0-.785 0L9.409 9.23V6.897a.07.07 0 0 1 .028-.061l4.83-2.787a4.5 4.5 0 0 1 6.68 4.66zm-12.64 4.135l-2.02-1.164a.08.08 0 0 1-.038-.057V6.075a4.5 4.5 0 0 1 7.375-3.453l-.142.08L8.704 5.46a.8.8 0 0 0-.393.681zm1.097-2.365l2.602-1.5l2.607 1.5v2.999l-2.597 1.5l-2.607-1.5Z" />,
      ));
    case "glm":
      return badge("#ffffff", (
        <svg viewBox="-1 -1 26 26" aria-hidden="true" style={{ width: markSize, height: markSize }}>
          <path fill="#000000" fillRule="evenodd" d="M12.105 2L9.927 4.953H.653L2.83 2h9.276zM23.254 19.048L21.078 22h-9.242l2.174-2.952h9.244zM24 2L9.264 22H0L14.736 2H24z" />
        </svg>
      ));
    default:
      return badge("#ffffff", mark(
        <>
          <defs>
            <linearGradient id={`meta-grad-${uid}`} x1="2" y1="20" x2="22" y2="4" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#0064e1" />
              <stop offset="55%" stopColor="#0073ee" />
              <stop offset="100%" stopColor="#0082fb" />
            </linearGradient>
          </defs>
          <path fill={`url(#meta-grad-${uid})`} d="M6.915 4.03c-1.968 0-3.683 1.28-4.871 3.113C.704 9.208 0 11.883 0 14.449c0 .706.07 1.369.21 1.973a6.624 6.624 0 0 0 .265.86 5.297 5.297 0 0 0 .371.761c.696 1.159 1.818 1.927 3.593 1.927 1.497 0 2.633-.671 3.965-2.444.76-1.012 1.144-1.626 2.663-4.32l.756-1.339.186-.325c.061.1.121.196.183.3l2.152 3.595c.724 1.21 1.665 2.556 2.47 3.314 1.046.987 1.992 1.22 3.06 1.22 1.075 0 1.876-.355 2.455-.843a3.743 3.743 0 0 0 .81-.973c.542-.939.861-2.127.861-3.745 0-2.72-.681-5.357-2.084-7.45-1.282-1.912-2.957-2.93-4.716-2.93-1.047 0-2.088.467-3.053 1.308-.652.57-1.257 1.29-1.82 2.05-.69-.875-1.335-1.547-1.958-2.056-1.182-.966-2.315-1.303-3.454-1.303zm10.16 2.053c1.147 0 2.188.758 2.992 1.999 1.132 1.748 1.647 4.195 1.647 6.4 0 1.548-.368 2.9-1.839 2.9-.58 0-1.027-.23-1.664-1.004-.496-.601-1.343-1.878-2.832-4.358l-.617-1.028a44.908 44.908 0 0 0-1.255-1.98c.07-.109.141-.224.211-.327 1.12-1.667 2.118-2.602 3.358-2.602zm-10.201.553c1.265 0 2.058.791 2.675 1.446.307.327.737.871 1.234 1.579l-1.02 1.566c-.757 1.163-1.882 3.017-2.837 4.338-1.191 1.649-1.81 1.817-2.486 1.817-.524 0-1.038-.237-1.383-.794-.263-.426-.464-1.13-.464-2.046 0-2.221.63-4.535 1.66-6.088.454-.687.964-1.226 1.533-1.533a2.264 2.264 0 0 1 1.088-.285z" />
        </>,
      ));
  }
}

// Shared particle-canvas loop: capped frame rate (24fps viewer lite,
// 30fps phones/coarse pointers, 60fps desktop), dt clamped so a
// hitch never teleports particles. Stage 3 (user 2027-01-01:
// 粒子掉帧降更新率不减数量、遮罩逐像素不变）:
// - Adaptive update rate: the loop measures its own step cost and
//   the real gap between steps. When frames are being dropped
//   (gap well past the intended interval, or the step itself eats
//   over half the frame budget) the update divisor rises 1→2→3 —
//   particles update at 1/2, then 1/3 rate — and recovers step by
//   step after three healthy windows. The particle COUNT never
//   changes (480 flakes / 380 drops / 96 bubbles, drawn exactly as
//   before, same per-drop stroking) and the CSS glass matte is
//   untouched, so occlusion stays per-pixel identical. dt is the
//   real elapsed time (capped 0.15s), so fall/rise speed and the
//   lightning rhythm are unchanged at any divisor — only the
//   update granularity coarsens while the device is struggling.
// - True off-screen pause: the rAF chain stops entirely while the
//   canvas is off-screen or the tab is hidden (previously it kept
//   requesting frames and returning), and restarts on return with
//   no time jump.
function startCanvasLoop(canvas: HTMLCanvasElement, step: (dt: number) => void, count?: number): () => void {
  const coarse = window.matchMedia("(max-width: 820px), (pointer: coarse)").matches;
  const baseInterval = 1000 / (canvas.dataset.lite === "true" ? 24 : coarse ? 30 : 60);
  if (count !== undefined) canvas.dataset.particleCount = String(count);
  let raf = 0;
  let running = true;
  let visible = true;
  let lastStepAt = 0;
  let divisor = 1;
  canvas.dataset.particleDivisor = "1";
  // Adaptive-rate measurement window (24 steps per judgement).
  let winSteps = 0;
  let winGap = 0;
  let winStepMs = 0;
  let goodWindows = 0;
  const judge = () => {
    const intended = baseInterval * divisor;
    const avgGap = winGap / winSteps;
    const avgStep = winStepMs / winSteps;
    canvas.dataset.particleStepMs = (Math.round(avgStep * 10) / 10).toString();
    if (divisor < 3 && (avgGap > intended * 1.45 || avgStep > baseInterval * 0.55)) {
      divisor += 1;
      goodWindows = 0;
      canvas.dataset.particleDivisor = String(divisor);
    } else if (divisor > 1) {
      if (avgGap < intended * 1.12 && avgStep < baseInterval * 0.22) {
        goodWindows += 1;
        if (goodWindows >= 3) {
          divisor -= 1;
          goodWindows = 0;
          canvas.dataset.particleDivisor = String(divisor);
        }
      } else {
        goodWindows = 0;
      }
    }
    winSteps = 0;
    winGap = 0;
    winStepMs = 0;
  };
  const frame = (now: number) => {
    raf = 0;
    if (!running || !visible || document.hidden) return;
    raf = requestAnimationFrame(frame);
    if (lastStepAt && now - lastStepAt < baseInterval * divisor - 1) return;
    const gap = lastStepAt ? now - lastStepAt : baseInterval * divisor;
    const dt = Math.min(0.15, gap / 1000);
    lastStepAt = now;
    const t0 = performance.now();
    step(dt);
    winSteps += 1;
    winGap += gap;
    winStepMs += performance.now() - t0;
    if (winSteps >= 24) judge();
  };
  const start = () => {
    if (!running || raf || !visible || document.hidden) return;
    lastStepAt = 0;
    raf = requestAnimationFrame(frame);
  };
  const stop = () => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  };
  start();
  const io = new IntersectionObserver((entries) => {
    visible = entries.some((e) => e.isIntersecting);
    if (visible) start();
    else stop();
  }, { rootMargin: "96px" });
  io.observe(canvas);
  const onVisibility = () => {
    if (document.hidden) stop();
    else start();
  };
  document.addEventListener("visibilitychange", onVisibility);
  return () => {
    running = false;
    stop();
    io.disconnect();
    document.removeEventListener("visibilitychange", onVisibility);
  };
}

// Particle canvases don't need full retina resolution: cap DPR at 1.5
// on phones (soft particles, no visible change), 2 on desktop.
function canvasDpr(lite = false): number {
  // Viewer weather renders at DPR 1: soft particles, no visible loss,
  // far fewer pixels to composite over the full landscape scene.
  if (lite) return 1;
  const cap = window.innerWidth < 820 ? 1.5 : 2;
  return Math.min(cap, window.devicePixelRatio || 1);
}

// Glass occlusion as a CSS mask on the particle canvas itself
// (2026-12-28 smoothness pass): the same matte file, alpha-identical,
// mapped through the same cover rect as the artwork, but applied by
// the GPU compositor instead of a per-frame offscreen canvas +
// destination-in full-frame composite + full-frame copy back (four
// full-canvas passes per frame on the phone). The canvas stays
// hidden until the matte image has loaded, so no unclipped frame can
// ever cross a frame/mullion/curtain — exactly as before.
function applyGlassMask(canvas: HTMLCanvasElement, matteUrl: string, w: number, h: number) {
  const r = coverRect(w, h);
  const st = canvas.style;
  const img = `url("${matteUrl}")`;
  st.setProperty("mask-image", img);
  st.setProperty("-webkit-mask-image", img);
  st.setProperty("mask-size", `${r.w}px ${r.h}px`);
  st.setProperty("-webkit-mask-size", `${r.w}px ${r.h}px`);
  st.setProperty("mask-position", `${r.x}px ${r.y}px`);
  st.setProperty("-webkit-mask-position", `${r.x}px ${r.y}px`);
  st.setProperty("mask-repeat", "no-repeat");
  st.setProperty("-webkit-mask-repeat", "no-repeat");
  st.setProperty("mask-mode", "alpha");
}

// Canvas snow layer. Snow is an OUTDOOR particle in one unified
// field falling 45 degrees left-to-right across the whole world
// outside (SNOW_FIELD), clipped by the v6 glass matte as a CSS
// mask — the sole occlusion — so the window
// skeleton (arch frame, mullions, transoms, curtains, walls, plants,
// monitor, people, furniture) always cuts flakes exactly like real
// foreground and snow only ever shows through the glass;
// between the windows it passes behind the wall and re-emerges on the
// same 45-degree line. Three hexagonal size tiers (3/6/9rpx,
// 60%/30%/10% frequency): small flakes slow, large flakes faster,
// all crisp. Physics per flake: speed
// eases toward the layer terminal velocity (air drag) with shared
// gusts breathing the whole field, small sway perpendicular to the
// fall line on a unique phase, slow rotation.
// The loop pauses with the tab; under prefers-reduced-motion one
// static frame is drawn.
function SnowLayer({ lite = false }: { lite?: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const flakeSprite = makeFlakeSprite();
    // Glass matte as CSS mask (applyGlassMask): snow alpha is
    // multiplied by matte alpha (glass visibility) by the
    // compositor — flakes are cut by frames, mullions and curtains
    // exactly as with the old destination-in clip. The canvas is
    // hidden until the matte loads, so no unclipped frame can ever
    // cross a frame.
    let matteReady = false;
    const sim = (lite ? FLAKES.filter((_, i) => i % 2 === 0) : FLAKES).map((f) => ({ ...f, vx: 0, vy: f.vTerm * f.vyFactor, rot: f.rot0, age: 10 }));
    let w = 0;
    let h = 0;
    let dpr = 1;
    const resize = () => {
      dpr = canvasDpr(lite);
      w = canvas.clientWidth;
      h = canvas.clientHeight;
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
      applyGlassMask(canvas, chaletGlassMatteUrl, w, h);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    let t = Math.random() * 100;
    const draw = () => {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      // Draw nothing until the glass mask is ready — never an
      // unclipped frame over a frame/curtain/wall, in any mode.
      if (!matteReady) return;
      // Positions map through the object-cover rect (viewer crop), so
      // flakes stay registered with the glass clip at any stage ratio.
      const rect = coverRect(w, h);
      const scale = rect.w / 1104;
      for (const f of sim) {
        // Cull flakes still behind the bookshelf wall / below the
        // sills: same unified trajectory, just not drawn while the
        // mask would hide them anyway.
        if (f.x < 25 || f.x > 85 || f.y < -3 || f.y > 42.5) continue;
        // Small sway perpendicular to the 45-degree fall line.
        const sway = Math.sin(f.phase + t * f.swayFreq) * f.swayAmp * scale;
        const x = rect.x + (f.x / 100) * rect.w - sway * Math.SQRT1_2;
        const y = rect.y + (f.y / 100) * rect.h + sway * Math.SQRT1_2;
        // Direct transform per flake (no save/translate/rotate/
        // restore state stack per flake per frame).
        const rad = (f.rot * Math.PI) / 180;
        const cos = Math.cos(rad) * dpr;
        const sin = Math.sin(rad) * dpr;
        ctx.setTransform(cos, sin, -sin, cos, x * dpr, y * dpr);
        // Recycled flakes fade in over 0.6s so none pops into
        // existence inside the glass at the top of the right pane.
        ctx.globalAlpha = f.opacity * Math.min(1, f.age / 0.6);
        // Exact tier size: 3/6/9rpx on the 750 design width
        // (1rpx = stageWidth/750 px); sprite arms span 60/72.
        const drawSize = f.sizeRpx * (rect.w / 750) * (72 / 60);
        ctx.drawImage(flakeSprite, -drawSize / 2, -drawSize / 2, drawSize, drawSize);
      }
      ctx.globalAlpha = 1;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      // The CSS glass mask cuts every flake by the glass itself:
      // snow only survives where the matte alpha lets it through.
    };
    const matteImg = new Image();
    matteImg.onload = () => {
      matteReady = true;
      canvas.style.visibility = "visible";
      draw();
    };
    matteImg.src = chaletGlassMatteUrl;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      draw();
      return () => ro.disconnect();
    }
    const stopLoop = startCanvasLoop(canvas, (dt) => {
      t += dt;
      // Gusts breathe the whole field's speed together; direction
      // stays 45 degrees left-to-right for every flake.
      const gust = Math.max(0.72, Math.min(1.32,
        1 + 0.16 * Math.sin(t * 0.13) + 0.1 * Math.sin(t * 0.047 + 1.7) + 0.06 * Math.sin(t * 0.31 + 0.5)));
      for (const f of sim) {
        f.vy += (f.vTerm * gust * f.windJitter - f.vy) * (1 - Math.exp(-dt / 0.9));
        // 45 degrees on screen: dx_px = dy_px; percent units scale by
        // the 16:10 aspect, so vx = vy * 10/16 exactly.
        f.vx = f.vy * (10 / 16);
        f.y += f.vy * dt;
        f.x += f.vx * dt;
        f.rot += f.rotSpeed * dt * (0.7 + 0.3 * gust);
        f.age += dt;
        // Recycle at the top of the one outdoor field: entry x is
        // uniform across the whole span, so density stays even and
        // each new flake crosses whichever window its 45-degree line
        // reaches — behind the wall in between, occluded by the mask.
        if (f.y > SNOW_FIELD.yBottom || f.x > SNOW_FIELD.x1 + 2) {
          f.y = SNOW_FIELD.yTop - Math.random() * 3;
          f.x = SNOW_FIELD.x0 + Math.random() * (SNOW_FIELD.x1 - SNOW_FIELD.x0);
          f.vy = f.vTerm * 0.55;
          f.age = 0;
        }
      }
      draw();
    }, sim.length);
    return () => { stopLoop(); ro.disconnect(); };
  }, []);
  return (
    <canvas
      ref={canvasRef}
      data-lite={lite || undefined}
      aria-hidden="true"
      style={{ visibility: "hidden" }}
      className="pointer-events-none absolute inset-0 h-full w-full transform-gpu"
    />
  );
}

// Canvas rain layer for 城市雨夜. Streaks fall from upper-left to
// lower-right at 45° in screen px, gusts swinging the angle ±5° and
// the density in slow waves, like wind-driven sheets of rain. Every
// few seconds a lightning strike flashes outside the glass: a jagged
// bolt with branches, a soft sky glow and rain catching the light,
// flickering in 2-3 quick pulses then gone — drawn on this same
// canvas in the same loop (no extra canvas, timer or per-frame cost
// between strikes; the bolt path is generated once per strike and
// only stroked while it flashes). The canvas is clipped by the v4
// glass matte as a CSS mask, so rain and lightning
// only ever show
// through the window glass and are cut cleanly by every mullion,
// transom, figure and desk — the flash never enters the room.
// Pauses with the tab; one static frame (no lightning) under
// prefers-reduced-motion.
function RainLayer({ lite = false }: { lite?: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    // Glass matte as CSS mask (applyGlassMask), hidden until loaded.
    let matteReady = false;
    const sim = (lite ? RAIN.filter((_, i) => i % 5 < 2) : RAIN).map((d) => ({ ...d }));
    // 380 drops drawn one by one (user rule 2026-12-28: revert the
    // batched-path grouping from the smoothness pass back to
    // per-drop stroking — each drop keeps its own exact opacity
    // and width, two strokes per drop: full streak + brighter head).
    let w = 0;
    let h = 0;
    let dpr = 1;
    const resize = () => {
      dpr = canvasDpr(lite);
      w = canvas.clientWidth;
      h = canvas.clientHeight;
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
      applyGlassMask(canvas, meetingGlassMatteUrl, w, h);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    let t = Math.random() * 100;
    // Lightning state (normalized scene coords, so it scales with the
    // canvas and survives resizes). A strike is a pre-generated bolt
    // path plus 2-3 decaying pulses; between strikes flash() is 0 and
    // nothing extra is drawn. First strike lands a few seconds in so
    // the rainy night reads right away, then one every ~5-10s.
    type BoltPath = { u: number; v: number }[];
    let bolt: { main: BoltPath; branches: BoltPath[]; cx: number; cy: number } | null = null;
    let pulses: { at: number; amp: number }[] = [];
    let strikeStart = -Infinity;
    let strikeDur = 0;
    let elapsed = 0;
    let nextStrike = 2 + Math.random() * 2.5;
    const makeBolt = () => {
      const x0 = 0.08 + Math.random() * 0.56;
      const drift = (Math.random() - 0.5) * 0.12;
      const endV = 0.3 + Math.random() * 0.13;
      const steps = 11 + Math.floor(Math.random() * 5);
      const main: BoltPath = [];
      let offset = 0;
      for (let i = 0; i <= steps; i++) {
        const f = i / steps;
        offset = Math.max(-0.045, Math.min(0.045, offset + (Math.random() - 0.5) * 0.03));
        main.push({
          u: x0 + drift * f + offset * Math.sin(f * Math.PI),
          v: 0.05 + (endV - 0.05) * f,
        });
      }
      const branches: BoltPath[] = [];
      for (const fromF of [0.32 + Math.random() * 0.15, 0.55 + Math.random() * 0.2]) {
        const start = main[Math.floor(fromF * steps)] ?? main[0];
        if (!start) continue;
        const side = Math.random() < 0.5 ? -1 : 1;
        const branch: BoltPath = [{ ...start }];
        let { u, v } = start;
        const n = 4 + Math.floor(Math.random() * 3);
        for (let i = 0; i < n; i++) {
          u += side * (0.014 + Math.random() * 0.022);
          v += 0.02 + Math.random() * 0.018;
          branch.push({ u, v });
        }
        branches.push(branch);
      }
      return { main, branches, cx: x0 + drift * 0.4, cy: 0.15 };
    };
    const startStrike = () => {
      bolt = makeBolt();
      strikeStart = elapsed;
      pulses = [
        { at: 0, amp: 1 },
        { at: 0.1 + Math.random() * 0.07, amp: 0.55 + Math.random() * 0.3 },
      ];
      if (Math.random() < 0.6) {
        pulses.push({ at: 0.22 + Math.random() * 0.1, amp: 0.3 + Math.random() * 0.25 });
      }
      strikeDur = (pulses[pulses.length - 1]?.at ?? 0) + 0.3;
      nextStrike = elapsed + 4.5 + Math.random() * 5.5;
    };
    // Flash intensity 0..1: each pulse attacks instantly and decays
    // fast, so the sky flickers like a real multi-stroke strike
    // without ever strobing at full white.
    const flash = () => {
      if (!bolt) return 0;
      const x = elapsed - strikeStart;
      if (x < 0 || x > strikeDur) return 0;
      let sum = 0;
      for (const p of pulses) {
        const d = x - p.at;
        if (d >= 0) sum += p.amp * Math.exp(-d / 0.055);
      }
      return Math.min(1, sum);
    };
    const draw = () => {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      // Nothing before the glass mask loads — never an unclipped
      // frame over a mullion, figure or wall, in any mode.
      if (w === 0 || h === 0 || !matteReady) return;
      const rect = coverRect(w, h);
      const scale = rect.w / 1104;
      const fl = flash();
      if (fl > 0.01 && bolt) {
        // Sky glow behind the rain, centered on the bolt. Gradient is
        // built only on flash frames (~15 per strike), never between.
        const glow = ctx.createRadialGradient(
          rect.x + bolt.cx * rect.w, rect.y + bolt.cy * rect.h, 0,
          rect.x + bolt.cx * rect.w, rect.y + bolt.cy * rect.h, rect.w * 0.55,
        );
        glow.addColorStop(0, `rgba(196,220,255,${(0.5 * fl).toFixed(3)})`);
        glow.addColorStop(0.45, `rgba(146,182,255,${(0.2 * fl).toFixed(3)})`);
        glow.addColorStop(1, "rgba(146,182,255,0)");
        ctx.fillStyle = glow;
        ctx.fillRect(0, 0, w, h);
        // Bolt: wide faint halo, mid glow, white core — layered
        // strokes instead of shadowBlur, which is costly on phones.
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        const strokePath = (path: BoltPath, width: number, style: string) => {
          ctx.strokeStyle = style;
          ctx.lineWidth = width;
          ctx.beginPath();
          path.forEach((p, i) => {
            const px = rect.x + p.u * rect.w;
            const py = rect.y + p.v * rect.h;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          });
          ctx.stroke();
        };
        for (const branch of bolt.branches) {
          strokePath(branch, Math.max(2.2, 4.2 * scale), `rgba(150,190,255,${(0.16 * fl).toFixed(3)})`);
          strokePath(branch, Math.max(1.1, 1.9 * scale), `rgba(214,233,255,${(0.5 * fl).toFixed(3)})`);
        }
        strokePath(bolt.main, Math.max(3.4, 6.5 * scale), `rgba(150,190,255,${(0.26 * fl).toFixed(3)})`);
        strokePath(bolt.main, Math.max(1.9, 3.2 * scale), `rgba(205,228,255,${(0.62 * fl).toFixed(3)})`);
        strokePath(bolt.main, Math.max(1.05, 1.6 * scale), `rgba(255,255,255,${(0.95 * fl).toFixed(3)})`);
      }
      // Gust angle around the 45° mean, shared by every streak so the
      // whole sheet of rain leans together.
      const angle = Math.PI / 4 + 0.09 * Math.sin(t * 0.21) + 0.05 * Math.sin(t * 0.073 + 1.9);
      const dx = Math.sin(angle);
      const dy = Math.cos(angle);
      // Rain catches the lightning: the whole sheet brightens with
      // the flash, then settles back into the dark.
      const sheet = 0.82 + 0.18 * Math.sin(t * 0.16 + 0.6) + fl * 0.85;
      ctx.lineCap = "round";
      // Per-drop drawing: every one of the 380 drops is stroked
      // individually with its own opacity/width (no batched paths,
      // no alpha quantization).
      for (const d of sim) {
        if (d.u < -0.04 || d.u > 0.82 || d.v < -0.06 || d.v > 0.62) continue;
        const alpha = d.opacity * sheet;
        if (alpha < 0.004) continue;
        const x = rect.x + d.u * rect.w;
        const y = rect.y + d.v * rect.h;
        const len = d.len * scale;
        ctx.strokeStyle = `rgba(196,224,255,${alpha.toFixed(3)})`;
        ctx.lineWidth = Math.max(0.6, d.width * scale);
        ctx.beginPath();
        ctx.moveTo(x - dx * len, y - dy * len);
        ctx.lineTo(x, y);
        ctx.stroke();
        // Brighter head half, like light catching the drop itself.
        ctx.strokeStyle = `rgba(226,242,255,${(alpha * 0.55).toFixed(3)})`;
        ctx.beginPath();
        ctx.moveTo(x - dx * len * 0.45, y - dy * len * 0.45);
        ctx.lineTo(x, y);
        ctx.stroke();
      }
      // The CSS glass mask cuts rain + lightning by the glass.
    };
    const matteImg = new Image();
    matteImg.onload = () => {
      matteReady = true;
      canvas.style.visibility = "visible";
      draw();
    };
    matteImg.src = meetingGlassMatteUrl;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      draw();
      return () => ro.disconnect();
    }
    const stopLoop = startCanvasLoop(canvas, (dt) => {
      t += dt;
      elapsed += dt;
      if (elapsed >= nextStrike) startStrike();
      if (w > 0 && h > 0) {
        const rect = coverRect(w, h);
        const scale = rect.w / 1104;
        const gust = Math.max(0.7, Math.min(1.35,
          1 + 0.2 * Math.sin(t * 0.21) + 0.12 * Math.sin(t * 0.057 + 2.2)));
        const angle = Math.PI / 4 + 0.09 * Math.sin(t * 0.21) + 0.05 * Math.sin(t * 0.073 + 1.9);
        const dx = Math.sin(angle);
        const dy = Math.cos(angle);
        for (const d of sim) {
          const s = d.speed * scale * gust * d.jitter;
          d.u += (s * dx * dt) / rect.w;
          d.v += (s * dy * dt) / rect.h;
          if (d.v > 0.62 || d.u > 0.84) {
            d.v = -0.04 - Math.random() * 0.05;
            d.u = -0.28 + Math.random() * 1.02;
          }
        }
      }
      draw();
    }, sim.length);
    return () => { stopLoop(); ro.disconnect(); };
  }, []);
  return (
    <canvas
      ref={canvasRef}
      data-lite={lite || undefined}
      aria-hidden="true"
      style={{ visibility: "hidden" }}
      className="pointer-events-none absolute inset-0 h-full w-full transform-gpu"
    />
  );
}

// Canvas bubble layer for the undersea dome. Bubbles rise with
// buoyancy and a gentle wobble, fading in above the sill and out
// below the transom. Occlusion is the exact snowfall method
// (SnowLayer): bubbles are clipped by the v5 dome matte as a CSS
// mask (continuous alpha), so a
// bubble crossing a rib, the transom, hanging plants, a figure or
// furniture is cut by the frame itself and fades across its
// feathered edge instead of ghosting over it. Nothing is drawn
// before the matte loads, so no unclipped frame can cross anything.
// Pauses with the tab; one static frame under prefers-reduced-motion.
function BubbleLayer({ lite = false }: { lite?: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    // Glass matte as CSS mask (applyGlassMask): bubble alpha is
    // multiplied by matte alpha by the compositor — bubbles are cut
    // by ribs/transom/plants/figures, continuous alpha, never
    // thresholded to binary. Hidden until the matte loads.
    let matteReady = false;
    const sim = (lite ? BUBBLES.filter((_, i) => i % 2 === 0) : BUBBLES).map((b) => ({ ...b }));
    const fish = (lite ? FISH.filter((_, i) => i % 2 === 0) : FISH).map((f) => ({ ...f }));
    let w = 0;
    let h = 0;
    let dpr = 1;
    // Cached gradients (god-ray wash + fish bodies): rebuilt only
    // when the stage size changes, not every frame.
    let rayGrad: CanvasGradient | null = null;
    let rayGradKey = "";
    const fishGrads = new Map<string, CanvasGradient>();
    const resize = () => {
      dpr = canvasDpr(lite);
      w = canvas.clientWidth;
      h = canvas.clientHeight;
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
      applyGlassMask(canvas, restGlassMatteUrl, w, h);
      fishGrads.clear();
      rayGradKey = "";
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    let t = Math.random() * 100;
    const draw = () => {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      // No matte yet -> draw nothing rather than unclipped bubbles.
      if (w === 0 || h === 0 || !matteReady) return;
      const rect = coverRect(w, h);
      const scale = rect.w / 1104;
      // 幽蓝 god rays slanting down through the water, shimmering
      // slowly. Clipped to the glass below with everything else, so
      // no beam ever crosses a rib, the transom or a figure.
      {
        const key = `${Math.round(rect.y)}|${Math.round(rect.h)}`;
        if (!rayGrad || rayGradKey !== key) {
          rayGradKey = key;
          rayGrad = ctx.createLinearGradient(0, rect.y, 0, rect.y + rect.h * 0.5);
          rayGrad.addColorStop(0, "rgba(150,225,255,1)");
          rayGrad.addColorStop(0.55, "rgba(110,200,250,0.45)");
          rayGrad.addColorStop(1, "rgba(90,180,240,0)");
        }
      }
      for (const ray of GOD_RAYS) {
        const a = ray.alpha * (0.72 + 0.28 * Math.sin(t * 0.35 + ray.phase));
        const x0 = rect.x + ray.u * rect.w;
        const x1 = rect.x + (ray.u + ray.width) * rect.w;
        const dx = ray.slant * rect.w;
        ctx.beginPath();
        ctx.moveTo(x0, rect.y - 4);
        ctx.lineTo(x1, rect.y - 4);
        ctx.lineTo(x1 + dx, rect.y + rect.h * 0.5);
        ctx.lineTo(x0 + dx, rect.y + rect.h * 0.5);
        ctx.closePath();
        ctx.fillStyle = rayGrad;
        ctx.globalAlpha = a;
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      // Fish school swimming outside the glass: silvery-blue bodies,
      // forked tails wiggling, gentle bob. Same glass clip as the
      // bubbles — a fish passing behind a rib or a figure is cut by
      // the frame, never drawn over it.
      for (const f of fish) {
        const len = f.len * scale;
        const x = rect.x + f.u * rect.w;
        const y = rect.y + f.v * rect.h + Math.sin(f.phase + t * 0.9) * f.bobAmp * scale;
        if (f.u < -0.05 || f.u > 0.87) continue;
        const wig = Math.sin(f.phase + t * (5.2 - f.len * 0.03)) * 0.16;
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(f.dir, 1);
        ctx.rotate(wig * 0.35);
        const gradKey = `${Math.round(len)}|${f.opacity.toFixed(3)}`;
        let bodyGrad = fishGrads.get(gradKey);
        if (!bodyGrad) {
          bodyGrad = ctx.createLinearGradient(0, -len * 0.16, 0, len * 0.16);
          bodyGrad.addColorStop(0, `rgba(38,84,140,${f.opacity.toFixed(3)})`);
          bodyGrad.addColorStop(0.45, `rgba(96,150,205,${f.opacity.toFixed(3)})`);
          bodyGrad.addColorStop(1, `rgba(205,232,252,${(f.opacity * 0.92).toFixed(3)})`);
          fishGrads.set(gradKey, bodyGrad);
        }
        // Forked tail, swinging against the body wiggle.
        ctx.beginPath();
        ctx.moveTo(-len * 0.42, 0);
        ctx.lineTo(-len * 0.68, -len * (0.2 + wig));
        ctx.lineTo(-len * 0.6, 0);
        ctx.lineTo(-len * 0.68, len * (0.2 - wig));
        ctx.closePath();
        ctx.fillStyle = `rgba(70,125,185,${(f.opacity * 0.9).toFixed(3)})`;
        ctx.fill();
        // Body: pointed nose, deep mid-body, narrow tail stock.
        ctx.beginPath();
        ctx.moveTo(len * 0.5, 0);
        ctx.quadraticCurveTo(len * 0.18, -len * 0.17, -len * 0.18, -len * 0.1);
        ctx.quadraticCurveTo(-len * 0.4, -len * 0.045, -len * 0.46, 0);
        ctx.quadraticCurveTo(-len * 0.4, len * 0.045, -len * 0.18, len * 0.1);
        ctx.quadraticCurveTo(len * 0.18, len * 0.17, len * 0.5, 0);
        ctx.closePath();
        ctx.fillStyle = bodyGrad;
        ctx.fill();
        // Dorsal fin + eye.
        ctx.beginPath();
        ctx.moveTo(-len * 0.05, -len * 0.13);
        ctx.quadraticCurveTo(len * 0.08, -len * 0.24, len * 0.2, -len * 0.12);
        ctx.closePath();
        ctx.fillStyle = `rgba(52,102,160,${(f.opacity * 0.85).toFixed(3)})`;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(len * 0.34, -len * 0.035, Math.max(0.7, len * 0.028), 0, Math.PI * 2);
        ctx.fillStyle = `rgba(10,26,48,${Math.min(0.9, f.opacity + 0.25).toFixed(3)})`;
        ctx.fill();
        ctx.restore();
      }
      for (const b of sim) {
        const swayX = Math.sin(b.phase + t * b.swayFreq) * b.swayAmp * scale;
        const x = rect.x + b.u * rect.w + swayX;
        const y = rect.y + b.v * rect.h;
        const r = Math.max(0.9, b.r * scale);
        if (b.u < 0.08 || b.u > 0.8 || b.v < 0.04 || b.v > 0.52) continue;
        // Fade in above the sill, out below the transom.
        const fade = Math.min(1, Math.max(0, (0.47 - b.v) / 0.05), Math.max(0, (b.v - 0.07) / 0.045));
        const a = b.opacity * fade;
        if (a <= 0.01) continue;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(165,222,255,${(a * 0.14).toFixed(3)})`;
        ctx.fill();
        ctx.strokeStyle = `rgba(212,242,255,${a.toFixed(3)})`;
        ctx.lineWidth = Math.max(0.7, 1.05 * scale);
        ctx.stroke();
        // Specular highlight upper-left, faint rim light below.
        ctx.beginPath();
        ctx.arc(x - r * 0.38, y - r * 0.42, Math.max(0.6, r * 0.24), 0, Math.PI * 2);
        ctx.fillStyle = `rgba(255,255,255,${(a * 0.9).toFixed(3)})`;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(x, y, r * 0.82, Math.PI * 0.25, Math.PI * 0.72);
        ctx.strokeStyle = `rgba(190,232,255,${(a * 0.45).toFixed(3)})`;
        ctx.lineWidth = Math.max(0.6, 0.9 * scale);
        ctx.stroke();
      }
      // The CSS glass mask cuts beams, fish and bubbles by the
      // glass itself — identical occlusion to the snowfall clip.
    };
    const matteImg = new Image();
    matteImg.onload = () => {
      matteReady = true;
      canvas.style.visibility = "visible";
      draw();
    };
    matteImg.src = restGlassMatteUrl;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      draw();
      return () => ro.disconnect();
    }
    const stopLoop = startCanvasLoop(canvas, (dt) => {
      t += dt;
      if (w > 0 && h > 0) {
        const rect = coverRect(w, h);
        const scale = rect.w / 1104;
        for (const b of sim) {
          b.v -= (b.speed * scale * dt) / rect.h;
          if (b.v < 0.065) {
            // Recycle in (nearly) the same dome section: respawn
            // below the sill at the same u ± a small jitter, fading
            // in as it rises into the glass — never teleporting
            // across a rib into another section.
            b.v = 0.465 + Math.random() * 0.02;
            b.u = Math.min(0.775, Math.max(0.105, b.u + (Math.random() - 0.5) * 0.03));
          }
        }
        for (const f of fish) {
          f.u += (f.dir * f.speed * scale * dt) / rect.w;
          // Wrap around the far side at a fresh depth in the
          // open-water band; the glass clip hides the entry/exit
          // behind the dome edges.
          if (f.u > 0.88) { f.u = -0.04; f.v = 0.13 + Math.random() * 0.27; }
          if (f.u < -0.04) { f.u = 0.88; f.v = 0.13 + Math.random() * 0.27; }
        }
      }
      draw();
    }, sim.length);
    return () => { stopLoop(); ro.disconnect(); };
  }, []);
  return (
    <canvas
      ref={canvasRef}
      data-lite={lite || undefined}
      aria-hidden="true"
      style={{ visibility: "hidden" }}
      className="pointer-events-none absolute inset-0 h-full w-full transform-gpu"
    />
  );
}

export function App() {
  const queryClient = useQueryClient();
  // Landscape viewing mode （观赏） state lives above the query: while
  // viewing, the page behind is hidden (display:none) with its
  // weather canvas unmounted, so the only thing rendering is the
  // office scene itself; the 3s status poll keeps running so pins
  // stay live in the viewer too. Speech state is here too so the
  // viewer callbacks below stay stable.
  const [viewer, setViewer] = useState(false);
  const viewerRef = useRef(false);
  const viewerHistoryRef = useRef(false);
  const viewerTokenRef = useRef(0);
  const viewerScrollRef = useRef(0);
  const [speech, setSpeech] = useState<{ key: string; text: string; nonce: number } | null>(null);
  const speechTimerRef = useRef<number | null>(null);
  const lastSpeechRef = useRef<Record<string, string>>({});
  const office = useQuery({
    queryKey: ["office"],
    // Status mapping reverted to the pre-smoothness version (user
    // rule 2026-12-28, full revert): the snapshot slice structural
    // sharing and every memo isolation the smoothness pass added
    // (SceneStage / strip / pins / roster / rules / board / cards /
    // work log, incl. the rules identity comparator) are removed,
    // and structuralSharing is off — every poll hands React the
    // completely fresh snapshot and the whole page re-renders from
    // it, exactly as before that pass. The flat 3s cadence below
    // and $un's card-before-work rule are unchanged.
    // Standalone perf: structural sharing ON so an unchanged 3s
    // snapshot keeps identity and does not re-render the whole page
    // on the phone; poll cadence and status mapping unchanged.
    queryFn: () => api.getOffice({}),
    // Live status sync (user rule 2026-12-28): the other five AIs'
    // status mapping refreshes every 3 seconds — scene pins, member
    // strip, roster cards, detail and the six-status counts all
    // render from this one authoritative snapshot (server-aggregated
    // from real task events, per-member versioned), polled on a flat
    // 3s cadence in every state （空闲/思考中/工作中/待命/受阻/已完成，
    // viewer included; no slower heartbeat). Server actions also
    // invalidate connected clients immediately, so a change usually
    // lands before the next 3s tick; the poll is the guarantee for
    // events issued from chat / the bridge agent. The one sooner
    // wake is a member in the 45s 已完成 window: poll right at
    // expiry so she flips to 空闲 on time, never later than 3s.
    // Focus/reconnect always re-read the full snapshot.
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    refetchInterval: (query) => {
      const data = query.state.data;
      if (!data) return 3000;
      const expiry = data.members
        .map((m) => m.completionExpiresAt ? Date.parse(m.completionExpiresAt) : 0)
        .filter((t) => t > Date.now())
        .sort((a, b) => a - b)[0];
      if (expiry) return Math.max(600, Math.min(3000, expiry - Date.now() + 150));
      return 3000;
    },
  });
  const [selectedKey, setSelectedKey] = useState<string>("sun");
  const [detailKey, setDetailKey] = useState<string | null>(null);
  // Member-strip tap opens the status-switch sheet for that member
  // (long-press still opens the detail). assignRequest carries a
  // 空闲/已完成/待命/受阻 → 工作中/思考中 switch down to the task board:
  // the board prefills 指派给 and highlights the form.
  const [statusKey, setStatusKey] = useState<string | null>(null);
  const [assignRequest, setAssignRequest] = useState<{
    key: string; name: string; statusLabel: string; nonce: number;
  } | null>(null);
  // 进行中 card → 待办 / 已完成 opens the move-reason sheet for that
  // card (the board twin of the status-switch sheet); other moves go
  // straight.
  const [moveReason, setMoveReason] = useState<{ id: number; kind: "todo" | "done" } | null>(null);
  // Exit-collapse (user 2026-12-28, latest version): fold state is
  // never saved — leaving the space OR switching it to the
  // background (visibilitychange hidden + pagehide / beforeunload)
  // collapses every fold, so coming back lands on the default
  // 只显示一个. Closing the member detail / status sheet /
  // move-reason sheet / viewer inside the space does not collapse.
  useEffect(() => {
    const onLeave = () => collapseAllFolds();
    const onVisibility = () => {
      if (document.visibilityState === "hidden") collapseAllFolds();
    };
    window.addEventListener("pagehide", onLeave);
    window.addEventListener("beforeunload", onLeave);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", onLeave);
      window.removeEventListener("beforeunload", onLeave);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);
  // Current scene, switched ONLY from the 全部区域 liquid-glass
  // popup in the Token浪费中心 title row (no switcher buttons above the scene). Default: 雪山庄园. Pins, statuses, strip, roster and board are shared by
  // all three scenes.
  const [scene, setScene] = useState<SceneKey>("雪山庄园");
  const changeScene = (s: SceneKey) => {
    // User 2027-01-01: switching scene from 全部区域 must NOT
    // auto-recenter — keep the current scroll/view position exactly
    // where it is and only swap the scene content.
    setScene(s);
    setSpeech(null);
  };
  // Landscape viewing mode （观赏）, lightweight redo: double-tap a
  // scene and ONLY the office scene remains, rotated to landscape
  // like a computer screen (theme.css .viewer-rotor). No real
  // fullscreen or orientation-lock request — the shell could stall
  // or refuse those, which made entering feel stuck; the CSS
  // rotation is instant. Entering pushes one history entry, so the
  // phone's side-swipe / back gesture (popstate) exits viewing; the
  // 全部区域 menu's 退出观赏 and Escape go through history.back() to
  // consume that same entry. While viewing, the page behind is
  // hidden; the 3s status poll keeps running (see query above).
  const dismissSpeech = useCallback(() => {
    if (speechTimerRef.current !== null) window.clearTimeout(speechTimerRef.current);
    setSpeech(null);
  }, []);
  const closeViewer = useCallback(() => {
    if (!viewerRef.current) return;
    viewerRef.current = false;
    viewerHistoryRef.current = false;
    setViewer(false);
    dismissSpeech();
    // Refresh once on the way out so the page behind is current.
    void queryClient.invalidateQueries({ queryKey: ["office"] });
    const y = viewerScrollRef.current;
    requestAnimationFrame(() => requestAnimationFrame(() => window.scrollTo(0, y)));
  }, [dismissSpeech, queryClient]);
  const enterViewer = useCallback((s: SceneKey) => {
    if (viewerRef.current) return;
    viewerScrollRef.current = window.scrollY;
    setScene(s);
    dismissSpeech();
    (document.activeElement as HTMLElement | null)?.blur?.();
    viewerRef.current = true;
    viewerTokenRef.current += 1;
    setViewer(true);
    try {
      window.history.pushState({ sceneViewer: true }, "");
      viewerHistoryRef.current = true;
    } catch { viewerHistoryRef.current = false; }
  }, [dismissSpeech]);
  const exitViewer = useCallback(() => {
    if (!viewerRef.current) return;
    if (!viewerHistoryRef.current) { closeViewer(); return; }
    viewerHistoryRef.current = false;
    const token = viewerTokenRef.current;
    window.history.back();
    // If the shell swallows the back navigation and no popstate
    // arrives, close directly rather than trapping the user; the
    // token guard keeps this from closing a fresh re-entry.
    window.setTimeout(() => {
      if (viewerRef.current && viewerTokenRef.current === token) closeViewer();
    }, 400);
  }, [closeViewer]);
  useEffect(() => {
    const onPopState = () => { if (viewerRef.current) closeViewer(); };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [closeViewer]);
  // Speech bubble: tapping any AI in any scene pops a random line from
  // her job/personality pool; auto-dismisses, one at a time.
  const speak = useCallback((m: Member) => {
    const text = pickSpeechLine(m.key, lastSpeechRef.current[m.key] ?? "");
    lastSpeechRef.current[m.key] = text;
    setSpeech({ key: m.key, text, nonce: Date.now() });
    if (speechTimerRef.current !== null) window.clearTimeout(speechTimerRef.current);
    speechTimerRef.current = window.setTimeout(() => setSpeech(null), 5200);
  }, []);
  // Double-tap on empty scene area enters viewing mode; a single tap
  // just dismisses the speech bubble. Pins stop here via closest(button).
  const sceneTapRef = useRef<{ at: number; x: number; y: number } | null>(null);
  const handleSceneEmptyTap = useCallback((e: ReactMouseEvent<HTMLElement>) => {
    const now = Date.now();
    const last = sceneTapRef.current;
    if (last && now - last.at < 380 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 56) {
      sceneTapRef.current = null;
      enterViewer(scene);
    } else {
      sceneTapRef.current = { at: now, x: e.clientX, y: e.clientY };
      dismissSpeech();
    }
  }, [scene, enterViewer, dismissSpeech]);
  const [notice, setNotice] = useState("");
  // Below-fold sections (roster / rules / task board) mount on idle
  // instead of in the first paint (2026-12-28 loading pass): the
  // scene + status strip are the first screen, and rendering the
  // board's form/columns/log up front only delays them. Any touch
  // or scroll mounts them at once, and the idle timeout caps the
  // wait at 700ms, so they are always there before the user can
  // reach them. Placeholders reserve roughly their height.
  const [belowFoldReady, setBelowFoldReady] = useState(false);
  // Horizontal tabs under the member strip (user 2026-12-28): the
  // page below 状态气泡颜色 split into 团队总览 (legend → roster →
  // rules → token waste → channel health) and 任务看板 (board →
  // work log at the very bottom, user 2026-12-28),
  // so neither half needs a long scroll. Both panels stay mounted
  // (board draft + fold states survive a switch); the inactive one
  // is absolutely positioned off to its side and hidden once the
  // slide settles. Tap the tab bar or swipe horizontally — the
  // panels follow the finger and snap on release. Vertical scroll
  // stays native via touch-action: pan-y.
  const [tab, setTab] = useState<0 | 1 | 2>(0);
  const tabRef = useRef<0 | 1 | 2>(0);
  const [tabDragPx, setTabDragPx] = useState<number | null>(null);
  const [tabAnimating, setTabAnimating] = useState(false);
  const tabAnimTimerRef = useRef<number | null>(null);
  // Floating capsule tab bar (user 2026-12-28): no longer a full-width
  // bar stuck to the top — a compact centered liquid-glass capsule
  // that hides while scrolling down, reappears on scroll up or after
  // a short stop, and sits in its original full-size place at the
  // top. Only transform/opacity animate, so no layout ever shifts.
  const [tabBarVisible, setTabBarVisible] = useState(true);
  const [tabBarAtTop, setTabBarAtTop] = useState(true);
  const switchTab = useCallback((next: 0 | 1 | 2) => {
    if (tabRef.current === next) return;
    tabRef.current = next;
    setTab(next);
    setTabBarVisible(true);
    setTabAnimating(true);
    if (tabAnimTimerRef.current !== null) window.clearTimeout(tabAnimTimerRef.current);
    tabAnimTimerRef.current = window.setTimeout(() => setTabAnimating(false), 400);
  }, []);
  const tabSwipeRef = useRef<{ id: number; x: number; y: number; dx: number; active: boolean } | null>(null);
  const suppressTabClickRef = useRef(false);
  const onTabPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "mouse" || !e.isPrimary) return;
    tabSwipeRef.current = { id: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, active: false };
  };
  const onTabPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const swipe = tabSwipeRef.current;
    if (!swipe || swipe.id !== e.pointerId) return;
    const dx = e.clientX - swipe.x;
    const dy = e.clientY - swipe.y;
    if (!swipe.active) {
      if (Math.abs(dx) < 14 || Math.abs(dx) < Math.abs(dy) * 1.4) return;
      swipe.active = true;
    }
    // Rubber-band at the two ends: no panel beyond either side.
    const atEdge = (tabRef.current === 0 && dx > 0) || (tabRef.current === 1 && dx < 0);
    swipe.dx = atEdge ? dx * 0.32 : dx;
    setTabDragPx(swipe.dx);
  };
  const endTabSwipe = (e: ReactPointerEvent<HTMLDivElement>) => {
    const swipe = tabSwipeRef.current;
    if (!swipe || swipe.id !== e.pointerId) return;
    tabSwipeRef.current = null;
    if (!swipe.active) return;
    suppressTabClickRef.current = true;
    window.setTimeout(() => { suppressTabClickRef.current = false; }, 350);
    setTabDragPx(null);
    if (swipe.dx < -56 && tabRef.current < 2) switchTab((tabRef.current + 1) as 0 | 1 | 2);
    else if (swipe.dx > 56 && tabRef.current > 0) switchTab((tabRef.current - 1) as 0 | 1 | 2);
    else {
      // Snap back with the same slide transition.
      setTabAnimating(true);
      if (tabAnimTimerRef.current !== null) window.clearTimeout(tabAnimTimerRef.current);
      tabAnimTimerRef.current = window.setTimeout(() => setTabAnimating(false), 400);
    }
  };
  const tabPanelStyle = (index: 0 | 1 | 2): CSSProperties => {
    const offsetPct = (index - tab) * 100;
    const drag = tabDragPx ?? 0;
    const isActive = index === tab;
    return {
      transform: `translateX(calc(${offsetPct}% + ${drag}px))`,
      transition: tabDragPx !== null ? "none" : "transform 0.38s cubic-bezier(0.32, 0.72, 0.24, 1)",
      visibility: isActive || tabAnimating || tabDragPx !== null ? "visible" : "hidden",
      ...(isActive ? {} : { position: "absolute" as const, inset: "0 0 auto 0" }),
    };
  };
  // Capsule show/hide on scroll: direction is measured from an anchor
  // that only moves when a threshold trips, so slow drags accumulate
  // instead of never reaching a per-frame delta. rAF-throttled, and
  // state only changes on an actual flip (React bails on same value).
  // The page scroller is the SDK root ([data-generated-space-root],
  // fixed + overflow auto), not the window — listen in capture phase
  // and ignore inner fold-area scrollers.
  useEffect(() => {
    let anchorY = 0;
    let pendingY = 0;
    let raf = 0;
    let idleTimer: number | null = null;
    const onScroll = (e: Event) => {
      const t = e.target;
      if (t instanceof HTMLElement && t.hasAttribute("data-generated-space-root")) {
        pendingY = t.scrollTop;
      } else if (t === document) {
        pendingY = window.scrollY;
      } else {
        return;
      }
      if (idleTimer !== null) window.clearTimeout(idleTimer);
      idleTimer = window.setTimeout(() => setTabBarVisible(true), 800);
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        const y = pendingY;
        setTabBarAtTop(y < 140);
        if (y < 140) {
          anchorY = y;
          setTabBarVisible(true);
        } else if (y - anchorY > 28) {
          anchorY = y;
          setTabBarVisible(false);
        } else if (anchorY - y > 12) {
          anchorY = y;
          setTabBarVisible(true);
        }
      });
    };
    window.addEventListener("scroll", onScroll, { passive: true, capture: true });
    return () => {
      window.removeEventListener("scroll", onScroll, { capture: true });
      if (raf) window.cancelAnimationFrame(raf);
      if (idleTimer !== null) window.clearTimeout(idleTimer);
    };
  }, []);
  useEffect(() => {
    if (belowFoldReady) return;
    const ready = () => setBelowFoldReady(true);
    const ric = typeof window.requestIdleCallback === "function"
      ? window.requestIdleCallback(ready, { timeout: 700 })
      : null;
    const timer = ric == null ? window.setTimeout(ready, 350) : null;
    window.addEventListener("pointerdown", ready, { once: true, passive: true });
    window.addEventListener("scroll", ready, { once: true, passive: true });
    return () => {
      if (ric != null && typeof window.cancelIdleCallback === "function") {
        window.cancelIdleCallback(ric);
      }
      if (timer != null) window.clearTimeout(timer);
      window.removeEventListener("pointerdown", ready);
      window.removeEventListener("scroll", ready);
    };
  }, [belowFoldReady]);
  // Idle preload of all three scenes (2026-12-28 smoothness pass,
  // retained cache stage 3): once the first screen has settled,
  // fetch + decode every scene at the exact srcSet tier this
  // viewport would pick — page tier and viewer tier — plus their
  // glass mattes, retained in sceneWarmCache so any switch
  // (including back) paints from a decoded bitmap instead of
  // download-then-decode. Idle-only, never competing with the
  // hero image or the first snapshot.
  useEffect(() => {
    let cancelled = false;
    const warm = () => {
      if (cancelled) return;
      warmSceneImages(SCENE_SIZES);
      warmSceneImages(VIEWER_SIZES);
    };
    const ric = typeof window.requestIdleCallback === "function"
      ? window.requestIdleCallback(warm, { timeout: 2500 })
      : null;
    const timer = ric == null ? window.setTimeout(warm, 1500) : null;
    return () => {
      cancelled = true;
      if (ric != null && typeof window.cancelIdleCallback === "function") {
        window.cancelIdleCallback(ric);
      }
      if (timer != null) window.clearTimeout(timer);
    };
  }, []);
  // Operation feedback floats as a liquid-glass toast at the bottom
  // (the old gold notice line under 状态气泡颜色 was deleted,
  // user rule 2026-12-27); it dismisses itself, tap closes sooner.
  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(""), 4500);
    return () => window.clearTimeout(t);
  }, [notice]);
  const openMember = useCallback((key: string) => { setSelectedKey(key); setDetailKey(key); }, []);
  // Member strip below the scene: a single tap selects the member
  // (selected highlight moves to her), a double-tap opens the
  // liquid-glass status-switch sheet (StatusSwitchModal), and
  // long-press still opens the detail. Scene pins and roster cards keep
  // tap = select only. Nothing auto-focuses an input, so the keyboard
  // appears only when the user taps an input themselves.
  const selectMember = useCallback((key: string) => setSelectedKey(key), []);
  const openStatusSwitch = useCallback((key: string) => { setSelectedKey(key); setStatusKey(key); }, []);
  const handlePinTap = useCallback((m: Member) => { setSelectedKey(m.key); speak(m); }, [speak]);
  const handlePinLongPress = useCallback((m: Member) => openMember(m.key), [openMember]);
  const handleViewerSceneChange = useCallback((s: SceneKey) => { setScene(s); dismissSpeech(); }, [dismissSpeech]);
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["office"] });
  const onError = (e: unknown) => setNotice(e instanceof Error ? e.message : "操作失败，请重试");

  // Status switch from the member-strip sheet. Errors surface inside
  // the sheet (next to its confirm button), so no page notice here.
  const setStatus = useMutation({
    mutationFn: (v: { key: string; status: MemberStatus; bubble: string; reason: string }) =>
      api.setMemberStatus({ key: v.key as never, status: v.status, bubble: v.bubble, reason: v.reason }),
    onSuccess: invalidate,
    onError: () => {},
  });
  const createTask = useMutation({
    mutationFn: (v: TaskFormValue) =>
      api.createTask({ title: v.title, detail: v.detail, assigneeKey: v.assigneeKey as never, status: v.status, step: v.step, stepCurrent: v.stepCurrent, stepTotal: v.stepTotal, priority: v.priority, dependsOnTaskIds: v.dependsOnTaskIds, rollbackNote: v.rollbackNote, handoffNote: v.handoffNote, requiresReview: v.requiresReview, isKey: v.isKey, acceptanceChecklist: v.acceptanceChecklist }),
    onSuccess: (r) => { setNotice(r.message || "任务已加入看板"); invalidate(); },
    onError,
  });
  const updateTask = useMutation({
    mutationFn: (v: TaskFormValue & { id: number }) =>
      api.updateTask({ id: v.id, title: v.title, detail: v.detail, assigneeKey: v.assigneeKey as never, status: v.status, step: v.step, stepCurrent: v.stepCurrent, stepTotal: v.stepTotal, priority: v.priority, dependsOnTaskIds: v.dependsOnTaskIds, rollbackNote: v.rollbackNote, handoffNote: v.handoffNote, requiresReview: v.requiresReview, isKey: v.isKey, acceptanceChecklist: v.acceptanceChecklist }),
    onSuccess: () => { setNotice("任务已保存"); invalidate(); },
    onError,
  });
  // Errors surface where the move started: inside the todo-reason sheet
  // for 进行中 → 待办， as the page notice for direct moves.
  const moveTask = useMutation({
    mutationFn: (v: { id: number; status: TaskStatus; reason: string }) => api.moveTask(v),
    onSuccess: invalidate,
    onError: () => {},
  });
  const deleteTask = useMutation({
    mutationFn: (id: number) => api.deleteTask({ id }),
    onSuccess: () => { setNotice("任务已删除"); invalidate(); },
    onError,
  });
  const clearWorkLog = useMutation({
    mutationFn: () => api.clearWorkLog({}),
    onSuccess: () => { invalidate(); },
    // Failure is shown inside the confirm bar, next to the button.
    onError: () => {},
  });
  const handleClearWorkLog = useCallback(async (): Promise<string | null> => {
    try {
      await clearWorkLog.mutateAsync();
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : "清空失败，请重试";
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clearWorkLog.mutateAsync]);
  const setTaskUrgent = useMutation({
    mutationFn: (id: number) => api.setTaskUrgent({ id }),
    onSuccess: (r) => { setNotice(r.message); invalidate(); },
    onError,
  });
  const reviewTask = useMutation({
    mutationFn: (v: { id: number; decision: "approve" | "reject"; reason: string }) => api.reviewTask(v),
    onSuccess: (r) => { setNotice(r.message); invalidate(); },
    onError: () => {},
  });
  const handleReview = useCallback(async (id: number, decision: "approve" | "reject", reason: string): Promise<string | null> => {
    try {
      await reviewTask.mutateAsync({ id, decision, reason });
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : "审核失败，请重试";
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reviewTask.mutateAsync]);
  // Acceptance gate （地基一）: checklist toggling / item adding /
  // independent review. Errors resolve as messages for the gate
  // sheet, next to the control that started them.
  const setAcceptanceItem = useMutation({
    mutationFn: (v: { id: number; itemId: string; checked: boolean }) => api.setAcceptanceItem(v),
    onSuccess: invalidate,
    onError: () => {},
  });
  const addAcceptanceItem = useMutation({
    mutationFn: (v: { id: number; label: string }) => api.addAcceptanceItem(v),
    onSuccess: invalidate,
    onError: () => {},
  });
  const submitGateReview = useMutation({
    mutationFn: (v: { id: number; reviewer: "groq-oss" | "owner"; decision: "approve" | "reject"; note: string }) => api.submitReview(v),
    onSuccess: (r) => { setNotice(r.message); invalidate(); },
    onError: () => {},
  });
  const handleGateToggle = useCallback(async (id: number, itemId: string, checked: boolean): Promise<string | null> => {
    try { await setAcceptanceItem.mutateAsync({ id, itemId, checked }); return null; }
    catch (e) { return e instanceof Error ? e.message : "勾选失败，请重试"; }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setAcceptanceItem.mutateAsync]);
  const handleGateAdd = useCallback(async (id: number, label: string): Promise<string | null> => {
    try { await addAcceptanceItem.mutateAsync({ id, label }); return null; }
    catch (e) { return e instanceof Error ? e.message : "新增条目失败，请重试"; }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addAcceptanceItem.mutateAsync]);
  const handleSubmitReview = useCallback(async (id: number, reviewer: "groq-oss" | "owner", decision: "approve" | "reject", note: string): Promise<string | null> => {
    try { await submitGateReview.mutateAsync({ id, reviewer, decision, note }); return null; }
    catch (e) { return e instanceof Error ? e.message : "复核失败，请重试"; }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [submitGateReview.mutateAsync]);
  const clearDoneTasks = useMutation({
    mutationFn: () => api.clearDoneTasks({}),
    onSuccess: (r) => { setNotice(`已完成任务已清空（${r.deleted} 项）`); invalidate(); },
    // Failure is shown inside the confirm bar, next to the button.
    onError: () => {},
  });
  const handleClearDoneTasks = useCallback(async (): Promise<string | null> => {
    try {
      await clearDoneTasks.mutateAsync();
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : "清空失败，请重试";
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clearDoneTasks.mutateAsync]);
  const handleCreateTask = useCallback(
    async (v: Parameters<typeof createTask.mutateAsync>[0]) => { await createTask.mutateAsync(v); },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [createTask.mutateAsync],
  );
  const handleUpdateTask = useCallback(
    async (v: Parameters<typeof updateTask.mutateAsync>[0]) => { await updateTask.mutateAsync(v); },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [updateTask.mutateAsync],
  );
  const handleDeleteTask = useCallback((id: number) => deleteTask.mutate(id),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [deleteTask.mutate]);
  const handleUrgentTask = useCallback((id: number) => setTaskUrgent.mutate(id),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [setTaskUrgent.mutate]);
  const handleAssignHandled = useCallback(() => setAssignRequest(null), []);

  const data = office.data;
  const displayMembers: Member[] = data?.members ?? [];
  const selected = displayMembers.find((m) => m.key === selectedKey) ?? displayMembers[0];
  const detailMember = detailKey ? displayMembers.find((m) => m.key === detailKey) : undefined;
  const statusMember = statusKey ? displayMembers.find((m) => m.key === statusKey) : undefined;
  const moveReasonTask = moveReason != null
    ? data?.tasks.find((t) => t.id === moveReason.id)
    : undefined;
  // Exit-animation presence for the App-level popups: the snapshots
  // below stay mounted through the 200ms dematerialize after their
  // close path has run (see useModalPresence). moveKindRef freezes
  // the move direction for the closing snapshot.
  const detailPresence = useModalPresence(detailMember ?? null, (m) => m.key);
  const statusPresence = useModalPresence(statusMember ?? null, (m) => m.key);
  const moveKindRef = useRef<"todo" | "done">("todo");
  if (moveReason) moveKindRef.current = moveReason.kind;
  const movePresence = useModalPresence(
    moveReasonTask ?? null,
    (t) => `${t.id}-${moveKindRef.current}`,
  );
  const noticePresence = useModalPresence(notice || null, () => "notice");
  const renderedDetail = detailPresence.rendered;
  const renderedStatus = statusPresence.rendered;
  const renderedMove = movePresence.rendered;
  // Confirm a status switch from the sheet. Assign flows （空闲等 →
  // 工作中/思考中） close the sheet, prefill the board's 指派给 + column,
  // then smooth-scroll to the assign form once the sheet's scroll lock
  // has released. Resolves to an error message for the sheet, or null.
  const handleStatusSwitch = async (
    member: Member, to: MemberStatus, reason: string, assign: boolean,
  ): Promise<string | null> => {
    const bubble = reason
      ? reason.slice(0, 60)
      : assign
        ? ""
        : to === "idle" ? member.idleBubble
        : to === "standby" ? "暂停待命"
        : to === "done" ? "已完成交付"
        : member.manualBubble;
    // Assign flow （→工作中/思考中） does NOT write a status: no task
    // exists yet, so claiming 工作中/思考中 would be fake. It only
    // jumps to the board; the member's status then follows the real
    // events （排队空闲→收到任务思考中→技能执行工作中→已完成45秒）.
    // From 待命/受阻 the lock is released first (resume), which also
    // claims any queued card at once.
    try {
      if (!assign) {
        await setStatus.mutateAsync({ key: member.key, status: to, bubble, reason });
      } else if (member.status === "standby" || member.status === "recovering") {
        await setStatus.mutateAsync({ key: member.key, status: "idle", bubble: member.idleBubble, reason: "" });
      }
    } catch (e) {
      return e instanceof Error ? e.message : "状态切换失败，请重试";
    }
    setStatusKey(null);
    if (assign) {
      const wasOnBoard = tabRef.current === 1;
      switchTab(1);
      setAssignRequest({
        key: member.key, name: member.name,
        statusLabel: STATUS[to].label,
        nonce: Date.now(),
      });
      setNotice("");
      window.setTimeout(() => {
        document.getElementById("task-assign-form")?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, wasOnBoard ? 90 : 430);
      // The board sits below content-visibility sections whose real
      // heights land as they render during the scroll; if the form
      // ended up off-screen, correct once (only when it is not
      // already in the upper half of the viewport).
      window.setTimeout(() => {
        const form = document.getElementById("task-assign-form");
        if (!form) return;
        const top = form.getBoundingClientRect().top;
        if (top < 0 || top > window.innerHeight * 0.5) {
          form.scrollIntoView({ behavior: "auto", block: "start" });
        }
      }, wasOnBoard ? 750 : 1050);
    } else {
      setNotice(`${member.name} 已切换为「${STATUS[to].label}」${reason ? `，原因已记入状态记录` : ""}`);
    }
    return null;
  };
  // Board moves: 进行中 → 待办 / 已完成 first open the move-reason
  // sheet (same level as the status-switch sheet); every other move
  // goes straight.
  const tasksForMove = data?.tasks;
  const handleMove = useCallback(async (id: number, status: TaskStatus) => {
    const task = tasksForMove?.find((t) => t.id === id);
    if (task?.status === "doing" && (status === "todo" || status === "done")) {
      setMoveReason({ id, kind: status });
      return;
    }
    try {
      await moveTask.mutateAsync({ id, status, reason: "" });
    } catch (e) {
      onError(e);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tasksForMove, moveTask.mutateAsync]);
  // Confirm a 进行中 → 待办 deferral / → 已完成 completion from the
  // sheet. Resolves to an error message for the sheet, or null.
  const handleMoveReasonConfirm = async (task: Task, kind: "todo" | "done", reason: string): Promise<string | null> => {
    try {
      await moveTask.mutateAsync({ id: task.id, status: kind, reason });
    } catch (e) {
      return e instanceof Error ? e.message : kind === "todo" ? "移回待办失败，请重试" : "标记已完成失败，请重试";
    }
    setMoveReason(null);
    if (kind === "todo") {
      setNotice(`「${task.title}」已移回待办${reason ? `，待办原因已记入卡片${task.assigneeKey ? "和状态记录" : ""}` : ""}${task.executionState !== "running" && task.source === "manual" ? "，已暂停自动执行" : ""}`);
    } else {
      setNotice(`「${task.title}」已标记已完成${task.executionState === "running" ? "，执行已终止" : ""}${reason ? `，完成理由已记入卡片${task.assigneeKey ? "和状态记录" : ""}` : ""}`);
    }
    return null;
  };
  const counts: Record<MemberStatus, number> = {
    idle: 0, working: 0, thinking: 0, done: 0, recovering: 0, standby: 0,
  };
  for (const m of displayMembers) counts[m.status]++;

  const showViewer = viewer && !!data;
  return (
    <div className="dark min-h-screen">
      {!showViewer && <SafeAreaTopScrim backgroundColor="var(--bg)" />}
      {/* While viewing, the whole page is display:none — no paint, no
          backdrop blur, no CSS animation — and the scene's weather
          canvas unmounts (paused), so only the landscape office
          scene renders. DOM state (board draft, scroll) survives. */}
      <main className={`mx-auto w-full max-w-6xl px-[17px] pb-12 sm:px-6 ${showViewer ? "hidden" : ""}`}>
        <header className="pb-3 pt-[17px]">
          <h1 className="font-display text-2xl font-semibold tracking-[-0.02em] sm:text-3xl">Agent命运共同体 <span className="text-base font-normal text-[var(--dim)] sm:text-lg">· {scene}</span></h1>
          <div className="mt-3" aria-label="状态汇总">
            <div className="grid grid-cols-3 gap-2 text-xs sm:grid-cols-6 sm:gap-2">
              {TITLE_ORDER.map((status) => (
                <span
                  key={status}
                  data-glass-host=""
                  className="fixed-glass relative flex min-w-0 items-center justify-center gap-2 whitespace-nowrap rounded-full px-2 py-2 sm:px-3"
                  aria-label={data ? `${STATUS[status].label} ${counts[status]} 人` : `${STATUS[status].label} 加载中`}
                >
                  <GlassSurfaceLayer priority={84} kind="count-pill" family="badge" />
                  <Dot status={status} />
                  <span>{STATUS[status].label}</span>
                  <span className="font-semibold tabular-nums">{data ? counts[status] : "–"}</span>
                </span>
              ))}
            </div>
          </div>
        </header>

        {/* The title row + stage render IMMEDIATELY, before the
            first getOffice snapshot lands (2026-12-28 loading
            pass): the artwork download starts in parallel with the
            data request instead of queueing behind it, and the
            pins/strip/board fill in when the snapshot arrives.
            Members is simply empty until then — no fake statuses. */}
        {/* ===== Scene: switched ONLY from the 全部区域 liquid-
             glass popup in the Token浪费中心 title row above — no switcher buttons above the scene.
             Default 雪山庄园; 城市雨夜 (rain + lightning outside
             the glass); 深海之境 (bubbles outside the dome). Same
             six residents, casual irregular seating, pins and statuses in all
             three. */}
        {/* 题字行：全部区域场景选择器与 Token浪费中心 同一行——
            液态玻璃胶囊按钮靠左；题字两侧金线等长（同为 flex-1
            平分剩余宽度）、等粗（同为 h-px）、渐变镜像对称
            （靠题字端同亮、向外同速淡出），弹窗从按钮下方
            左对齐展开，覆在场景图上层，不溢出屏幕。 */}
        <div className="relative z-40 mb-3 mt-1 flex items-center gap-3 sm:gap-[17px]">
          <ScenePicker scene={scene} onSceneChange={changeScene} onViewScene={enterViewer} />
          <span aria-hidden="true" className="h-px min-w-3 flex-1 bg-gradient-to-l from-[rgba(201,151,79,0.55)] via-[rgba(201,151,79,0.28)] to-transparent" />
          <p className="font-display whitespace-nowrap pl-[0.28em] text-center text-sm font-medium tracking-[0.28em] text-amber-100/90 sm:pl-[0.42em] sm:text-base sm:tracking-[0.42em]">Token浪费中心</p>
          <span aria-hidden="true" className="h-px min-w-3 flex-1 bg-gradient-to-r from-[rgba(201,151,79,0.55)] via-[rgba(201,151,79,0.28)] to-transparent" />
        </div>
        <SceneStage
          scene={scene}
          members={displayMembers}
          selectedKey={selected?.key ?? selectedKey}
          speech={speech}
          paused={showViewer}
          onPinTap={handlePinTap}
          onPinLongPress={handlePinLongPress}
          onEmptyTap={handleSceneEmptyTap}
        />

        {office.isPending && (
          <div role="status" aria-label="正在加载" className="mt-3">
            <span className="sr-only">正在点亮壁炉…</span>
            <div aria-hidden="true" className="liquid-glass flex items-center justify-between gap-2 rounded-[18px] px-[17px] py-3">
              {Array.from({ length: 6 }).map((_, i) => (
                <span key={i} className="flex flex-col items-center gap-2">
                  <span className="h-10 w-10 rounded-full bg-white/[0.08] shadow-[inset_0_1px_0_rgba(255,255,255,0.18)] motion-safe:animate-pulse" />
                  <span className="h-2 w-8 rounded-full bg-white/[0.07] motion-safe:animate-pulse" />
                </span>
              ))}
            </div>
            <div aria-hidden="true" className="mx-auto mt-[17px] h-11 w-64 max-w-full rounded-full bg-white/[0.06] shadow-[inset_0_1px_0_rgba(255,255,255,0.16)] motion-safe:animate-pulse" />
            <div aria-hidden="true" className="liquid-glass mt-[17px] space-y-3 rounded-[18px] p-[17px]">
              <span className="block h-3 w-1/3 rounded-full bg-white/[0.08] motion-safe:animate-pulse" />
              <span className="block h-3 w-2/3 rounded-full bg-white/[0.06] motion-safe:animate-pulse" />
              <span className="block h-3 w-1/2 rounded-full bg-white/[0.05] motion-safe:animate-pulse" />
            </div>
          </div>
        )}
        {office.error && (
          <div className="mt-[17px] rounded-[11px] border border-[var(--border)] bg-[var(--surface)] p-6 text-center">
            <p>空间加载失败。</p>
            <CappedGlassButton material="tinted" className="liquid-btn mt-3 min-h-11 rounded-full bg-[rgb(201,151,79)] px-[17px] py-2 font-medium text-[var(--on-accent)] shadow-[inset_0_1px_0_rgba(255,255,255,0.35)]" onClick={() => office.refetch()}>
              重新加载
            </CappedGlassButton>
          </div>
        )}

        {data && selected && (
          <>
            {/* Bottom member strip, like the reference workstation layout.
                Single tap = select that member (selected highlight
                moves to her); double-tap = select + open the
                status-switch sheet (its header avatar then opens the
                full portrait); long-press = detail (unchanged). */}
            <div className="grid grid-cols-6 gap-2 pt-3 sm:gap-3" role="group" aria-label="六名常驻员工状态栏，单击选中，双击切换状态，长按查看详情">
              {[...displayMembers]
                .sort((a, b) => STRIP_ORDER.indexOf(a.key) - STRIP_ORDER.indexOf(b.key))
                .map((m) => (
                <MemberStripButton
                  key={m.key}
                  member={m}
                  selected={m.key === selected.key}
                  onSelect={selectMember}
                  onOpenStatus={openStatusSwitch}
                  onLongPress={openMember}
                />
              ))}
            </div>

            {/* ===== Horizontal tabs (user 2026-12-28): 团队总览 =
                 状态气泡颜色 → 六人名单 → 协作规则 →
                 Token浪费中心 → 通道健康；任务看板 = 新建任务 +
                 三列 → 工作日志（最下面）。The tab bar is a compact
                 floating liquid-glass capsule, centered with edge
                 clearance — it hides on scroll down, floats back on
                 scroll up / stop, and rests full-size at the top
                 (selected tab = deep blue, white text). Panels slide
                 on tap or horizontal swipe, both stay mounted. */}
            <div
              className={`tab-capsule sticky z-30 mx-auto mt-3 flex w-fit max-w-full ${tabBarVisible ? "" : "pointer-events-none"}`}
              style={{
                top: "max(0.625rem, env(safe-area-inset-top))",
                transform: tabBarVisible
                  ? `translateY(0) scale(${tabBarAtTop ? 1 : 0.94})`
                  : "translateY(-190%) scale(0.94)",
                opacity: tabBarVisible ? 1 : 0,
              }}
              aria-hidden={!tabBarVisible}
              inert={!tabBarVisible}
            >
              <GlassTabs glassPriority={100}
                aria-label="团队总览、任务看板与API配置选项卡，可左右滑动切换"
                size="lg"
                value={tab === 0 ? "overview" : tab === 1 ? "board" : "api"}
                onValueChange={(v) => switchTab(v === "overview" ? 0 : v === "board" ? 1 : 2)}
                highlightClassName="bg-[rgb(28,52,148)]"
                className="border border-white/[0.16] bg-[rgba(24,30,36,0.92)] shadow-[inset_0_1px_0_rgba(255,255,255,0.34),0_18px_40px_rgba(0,0,0,0.42)]"
                options={[
                  {
                    value: "overview",
                    "aria-label": `团队总览选项卡${tab === 0 ? "（当前）" : ""}`,
                    label: <span className="flex items-center gap-2 px-2">团队总览</span>,
                  },
                  {
                    value: "board",
                    "aria-label": `任务看板选项卡${tab === 1 ? "（当前）" : ""}`,
                    label: (
                      <span className="flex items-center gap-2 px-2">
                        任务看板
                        {data.tasks.some((t) => t.status !== "done") && (
                          <span className={`rounded-full px-2 py-px text-[11px] font-semibold leading-4 tabular-nums ${tab === 1 ? "bg-white/25 text-white" : "liquid-glass-dark text-amber-100/90"}`}>
                            {data.tasks.filter((t) => t.status !== "done").length}
                          </span>
                        )}
                      </span>
                    ),
                  },
                  {
                    value: "api",
                    "aria-label": `API配置选项卡${tab === 2 ? "（当前）" : ""}`,
                    label: <span className="flex items-center gap-2 px-2">API 配置</span>,
                  },
                ]}
              />
            </div>
            <div
              className="relative touch-pan-y overflow-hidden"
              onPointerDown={onTabPointerDown}
              onPointerMove={onTabPointerMove}
              onPointerUp={endTabSwipe}
              onPointerCancel={endTabSwipe}
              onClickCapture={(e) => {
                if (suppressTabClickRef.current) { e.preventDefault(); e.stopPropagation(); }
              }}
            >
              <div role="tabpanel" aria-label="团队总览" aria-hidden={tab !== 0} style={tabPanelStyle(0)}>
                <StatusLegend />

                {/* ===== Employee roster (exactly six residents) =====
                     Mounted on idle (belowFoldReady); the placeholder
                     reserves its height so nothing jumps. */}
                {belowFoldReady ? (
                  <Roster members={displayMembers} selectedKey={selected.key} onSelect={selectMember} onLongPress={openMember} />
                ) : (
                  <div aria-hidden="true" className="below-fold pt-6"><div className="min-h-[280px]" /></div>
                )}

                {/* ===== Collaboration / routing rules ===== */}
                {belowFoldReady ? (
                  <CollaborationRules members={displayMembers} />
                ) : (
                  <div aria-hidden="true" className="below-fold pt-8"><div className="min-h-[480px]" /></div>
                )}

                {/* ===== Token浪费中心 (real recorded data) ===== */}
                {belowFoldReady ? (
                  <TokenWastePanel members={displayMembers} stats={data.tokenStats} />
                ) : (
                  <div aria-hidden="true" className="below-fold pt-8"><div className="min-h-[480px]" /></div>
                )}

                {/* ===== 通道健康 (real recorded data) ===== */}
                {belowFoldReady && (
                  <ChannelHealthPanel members={displayMembers} health={data.channelHealth} />
                )}
              </div>

              <div role="tabpanel" aria-label="任务看板" aria-hidden={tab !== 1} style={tabPanelStyle(1)}>
                {/* ===== Task board (idle-mounted like the roster) ===== */}
                {!belowFoldReady && (
                  <div aria-hidden="true" className="below-fold pt-[17px]"><div className="min-h-[720px]" /></div>
                )}
                {belowFoldReady && (
                <TaskBoard
                  members={data.members}
                  tasks={data.tasks}
                  defaultAssignee={selected.key}
                  assignRequest={assignRequest}
                  onAssignHandled={handleAssignHandled}
                  creating={createTask.isPending}
                  onCreate={handleCreateTask}
                  onUpdate={handleUpdateTask}
                  onMove={handleMove}
                  onDelete={handleDeleteTask}
                  onClearDone={handleClearDoneTasks}
                  onUrgent={handleUrgentTask}
                  onReview={handleReview}
                  onGateToggle={handleGateToggle}
                  onGateAdd={handleGateAdd}
                  onSubmitReview={handleSubmitReview}
                />
                )}

                {/* ===== 工作日志：任务看板最下面
                     (user 2026-12-28) ===== */}
                {belowFoldReady && (
                  <div className="pt-8">
                    <WorkLogBox logs={data.workLogs} onClear={handleClearWorkLog} />
                  </div>
                )}
              </div>

              <div role="tabpanel" aria-label="API 配置" aria-hidden={tab !== 2} style={tabPanelStyle(2)}>
                {belowFoldReady && <ApiConfigPanel />}
              </div>
            </div>

            {renderedDetail && (
              <MemberDetailModal
                key={detailPresence.session}
                member={renderedDetail}
                closing={detailPresence.closing}
                onClose={() => setDetailKey(null)}
              />
            )}

            {renderedStatus && (
              <StatusSwitchModal
                key={statusPresence.session}
                member={renderedStatus}
                closing={statusPresence.closing}
                busy={setStatus.isPending}
                onClose={() => setStatusKey(null)}
                onConfirm={(to, reason, assign) => handleStatusSwitch(renderedStatus, to, reason, assign)}
              />
            )}

            {renderedMove && (
              <MoveReasonModal
                key={movePresence.session}
                task={renderedMove}
                kind={moveKindRef.current}
                closing={movePresence.closing}
                members={displayMembers}
                busy={moveTask.isPending}
                onClose={() => setMoveReason(null)}
                onConfirm={(reason) => handleMoveReasonConfirm(renderedMove, moveKindRef.current, reason)}
              />
            )}
          </>
        )}
      </main>
      {noticePresence.rendered && (
        <button
          key={noticePresence.session}
          type="button"
          role="status"
          aria-hidden={noticePresence.closing || undefined}
          aria-label={`${noticePresence.rendered}（点按关闭提示）`}
          onClick={() => setNotice("")}
          data-glass-host=""
          className={`liquid-glass-strong ${noticePresence.closing ? "glass-out pointer-events-none" : "glass-pop"} fixed bottom-safe-offset-4 left-1/2 z-40 w-[min(92vw,560px)] -translate-x-1/2 rounded-full px-[17px] py-3 text-center text-sm leading-5 text-[var(--text)]`}
        >
          <GlassSurfaceLayer priority={96} kind="toast" family="strong" />
          <span className="relative">{noticePresence.rendered}</span>
        </button>
      )}
      {showViewer && data && (
        <SceneViewer
          scene={scene}
          members={displayMembers}
          speech={speech}
          onPinTap={speak}
          onEmptyTap={dismissSpeech}
          onSceneChange={handleViewerSceneChange}
          onExit={exitViewer}
        />
      )}
    </div>
  );
}

// ---- Overhead bubble layout: no two bubbles overlap, none covers a
// face (user rule 2026-12-27). Portrait shows the same status bubble
// as the landscape viewer (user rule 2026-12-27): full member name
// (GPT-OSS, never shortened to GPT), bubble above the name pill,
// both centered over her head. The portrait tier only narrows the
// pill a little (icon 16); the bubble may widen to 148px and wrap
// to at most 3 lines (user rule 2026-12-28: long phone bubbles
// must show in full, never truncate — the solver staggers heights
// and clamps boxes inside the stage edges, so wider/taller
// bubbles still never overlap or leave the scene). Every pin is modeled as
// two rects — name pill and status bubble — so the empty corners
// beside the narrower of the two are not counted as overlap; the
// box bottom may only sit at or above her head anchor, never lower,
// so it can never cross her face. A deterministic annealing solver
// nudges boxes sideways/up (no connector stems — deleted
// 2026-12-27) until no pair overlaps. The scene plate is a hard
// obstacle for name pills only; a status bubble may slide under it
// (the plate fades out while covered, see SceneStage) instead of
// shoving its owner far off her head. Verified offline against all
// three scenes x phone/tablet/desktop/viewer widths with all six
// status bubbles open at once.
type PinTier = "A" | "B" | "C" | "D";
function pinTierFor(W: number, H: number, viewer: boolean): PinTier {
  if (W < 540) return "A";
  if (W < 720 || (viewer && H < 520)) return "B";
  if (W < 900) return "C";
  return "D";
}
const PIN_TIER = {
  A: { icon: 16, namePx: 10, suffix: false, status: false, statusPx: 11, bubbleMaxW: 148, bubblePx: 11, gap: 4, padL: 2, padR: 5, pillPy: 6 },
  B: { icon: 20, namePx: 11, suffix: false, status: false, statusPx: 11, bubbleMaxW: 124, bubblePx: 11, gap: 5, padL: 3, padR: 8, pillPy: 6 },
  C: { icon: 24, namePx: 12, suffix: false, status: true, statusPx: 11, bubbleMaxW: 150, bubblePx: 12, gap: 6, padL: 4, padR: 10, pillPy: 6 },
  D: { icon: 30, namePx: 13, suffix: true, status: true, statusPx: 12, bubbleMaxW: 176, bubblePx: 12, gap: 8, padL: 4, padR: 12, pillPy: 6 },
} as const;
function estTextW(s: string, px: number): number {
  let w = 0;
  for (const ch of s) {
    w += ch.charCodeAt(0) > 255 ? px : ch === " " ? px * 0.32 : ch === "·" ? px * 0.5 : px * 0.6;
  }
  return w;
}
function pinShowBubble(member: Member, tier: PinTier, selected: boolean): boolean {
  // Same rule in portrait and landscape: the bubble shows while she
  // is thinking/working (or selected on the page). No bubble text,
  // no bubble: $un's default bubble is empty (the 等你派活 bubble
  // above her was deleted, user rule 2026-12-27), so only a real
  // task/step bubble ever shows over her head.
  void tier;
  return member.bubble.trim() !== ""
    && (selected || member.status === "working" || member.status === "thinking");
}
// One rendered rect of a pin: dy = how far its bottom sits above the
// pin box bottom (0 = name pill, pillH+4 = status bubble).
// plateWgt = how hard the scene plate repels this rect.
type PinRect = { dy: number; w: number; h: number; plateWgt: number };
function estimatePinBox(member: Member, tier: PinTier, selected: boolean): { w: number; h: number; rects: PinRect[] } {
  const t = PIN_TIER[tier];
  const shortName = SHORT_NAMES[member.key] ?? member.name;
  // Full name at every tier and orientation (GPT-OSS stays GPT-OSS).
  const name = t.suffix ? shortName : shortName.split(" · ")[0] ?? shortName;
  const pillW =
    t.padL + t.icon + t.gap + estTextW(name, t.namePx) + t.gap + 8 +
    (t.status ? t.gap + estTextW(STATUS[member.status].label, t.statusPx) : 0) +
    t.padR + 2;
  const pillH = t.icon + t.pillPy + 2;
  const rects: PinRect[] = [{ dy: 0, w: pillW + 5, h: pillH, plateWgt: 20 }];
  const show = pinShowBubble(member, tier, selected);
  if (show) {
    const bubbleW = Math.min(t.bubbleMaxW, estTextW(member.bubble, t.bubblePx) + 18);
    // Wrapped height: up to 3 lines inside the 8px side padding,
    // matching the render (lineHeight bubblePx+4, padding 3px 8px).
    const lines = Math.min(3,
      Math.max(1, Math.ceil(estTextW(member.bubble, t.bubblePx) / Math.max(24, bubbleW - 16))));
    const bubbleH = lines * (t.bubblePx + 4) + 8;
    rects.push({ dy: pillH + 4, w: bubbleW + 4, h: bubbleH, plateWgt: 0.05 });
    return { w: Math.max(pillW + 5, bubbleW + 4), h: pillH + 4 + bubbleH, rects };
  }
  return { w: pillW + 5, h: pillH, rects };
}
type PinBox = { key: string; cx: number; by: number; w: number; h: number; cx0: number; by0: number; rects: PinRect[] };
// items x/y are head anchors in stage PIXELS, already mapped through
// the object-cover rect (pinAnchorPx) — in the landscape viewer the
// cropped artwork puts heads at different stage positions than their
// image percentages, and bubbles must stay over the real heads.
function layoutPins(
  items: { key: string; x: number; y: number; w: number; h: number; rects: PinRect[] }[],
  W: number, H: number, plateW = 72,
  // Hard keep-out rects (stage px): no pill/bubble may cover them.
  // 雪山庄园 passes DeepSeek's monitor so her whole desktop stays
  // visible — only her person overlaps it, never a bubble
  // (user rule 2026-12-28).
  keepOut: { cx: number; by: number; w: number; h: number }[] = [],
): PinBox[] {
  void H;
  const gap = 4;
  // Scene plate (top-left) at its real size (~70px wide, 24 tall at
  // left/top 8; 城市雨夜 carries an extra icon).
  const plate = { cx: 8 + plateW / 2, by: 33, w: plateW, h: 25 };
  const clampBox = (b: PinBox) => {
    const minCx = b.w / 2 + 2, maxCx = W - b.w / 2 - 2;
    b.cx = Math.min(Math.max(b.cx, Math.min(minCx, maxCx)), Math.max(minCx, maxCx));
    const minBy = Math.min(b.h + 2, b.by0);
    b.by = Math.min(Math.max(b.by, minBy), b.by0);
  };
  const natural: PinBox[] = items.map((it) => {
    const b: PinBox = { key: it.key, cx: it.x, by: it.y, w: it.w, h: it.h, cx0: it.x, by0: it.y, rects: it.rects };
    clampBox(b);
    return b;
  });
  const rectOv = (
    aCx: number, aBy: number, ra: PinRect,
    bCx: number, bBy: number, rb: { w: number; h: number },
  ) => {
    const ox = (ra.w + rb.w) / 2 + gap - Math.abs(aCx - bCx);
    const oy = (ra.h + rb.h) / 2 + gap - Math.abs(aBy - ra.dy - ra.h / 2 - (bBy - rb.h / 2));
    return ox > 0 && oy > 0 ? ox * oy : 0;
  };
  const pairOv = (a: PinBox, b: PinBox) => {
    let e = 0;
    for (const ra of a.rects) {
      for (const rb of b.rects) e += rectOv(a.cx, a.by, ra, b.cx, b.by - rb.dy, rb);
    }
    return e;
  };
  const plateOv = (a: PinBox, hardOnly = false) => {
    let e = 0;
    for (const ra of a.rects) {
      if (!hardOnly || ra.plateWgt >= 10) {
        e += rectOv(a.cx, a.by, ra, plate.cx, plate.by, plate) * ra.plateWgt;
      }
      for (const k of keepOut) e += rectOv(a.cx, a.by, ra, k.cx, k.by, k) * 20;
    }
    return e;
  };
  const hardOvOf = (bs: PinBox[], idx: number) => {
    let e = plateOv(bs[idx]!, true);
    for (let j = 0; j < bs.length; j++) if (j !== idx) e += pairOv(bs[idx]!, bs[j]!);
    return e;
  };
  const totalHard = (bs: PinBox[]) => {
    let e = 0;
    for (let i = 0; i < bs.length; i++) {
      e += plateOv(bs[i]!, true);
      for (let j = i + 1; j < bs.length; j++) e += pairOv(bs[i]!, bs[j]!);
    }
    return e;
  };
  if (totalHard(natural) === 0 && natural.every((b) => plateOv(b) === 0)) return natural;
  // Energy: overlap dominates; sideways drift costs far more than
  // lifting straight up, so bubbles stagger heights first and shift
  // sideways only as a last resort. Never swap left/right order vs
  // the heads: crossing bubbles would point at the wrong person.
  const selfCost = (b: PinBox) => {
    const dx = b.cx - b.cx0, lift = b.by0 - b.by;
    return plateOv(b) + (dx / 5) ** 2 + (lift / 22) ** 2
      + ((Math.abs(dx) / 27) ** 4 + (lift / 85) ** 4) * 12;
  };
  const pairCost = (a: PinBox, b: PinBox) =>
    pairOv(a, b) * 10 + ((a.cx0 - b.cx0) * (a.cx - b.cx) < 0 ? 40 : 0);
  const localCost = (bs: PinBox[], idx: number) => {
    let e = selfCost(bs[idx]!);
    for (let j = 0; j < bs.length; j++) if (j !== idx) e += pairCost(bs[idx]!, bs[j]!);
    return e;
  };
  const energy = (bs: PinBox[]) => {
    let e = 0;
    for (let i = 0; i < bs.length; i++) {
      e += selfCost(bs[i]!);
      for (let j = i + 1; j < bs.length; j++) e += pairCost(bs[i]!, bs[j]!);
    }
    return e;
  };
  let seedBase = 2166136261;
  for (const ch of `${W}` + items.map((i) => i.key + i.x + i.y + Math.round(i.w) + i.h).join("|")) {
    seedBase ^= ch.charCodeAt(0);
    seedBase = Math.imul(seedBase, 16777619);
  }
  const anneal = (seedInit: number): PinBox[] => {
    let seed = seedInit;
    const rand = () => {
      seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
      return ((seed >>> 0) % 100000) / 100000;
    };
    const cur = natural.map((b) => ({ ...b }));
    let curE = energy(cur);
    let best = cur.map((b) => ({ ...b })), bestE = curE;
    const ITERS = 50000;
    for (let iter = 0; iter < ITERS; iter++) {
      const t = iter / ITERS;
      const step = 26 * (1 - t) + 1.2;
      const temp = 60 * (1 - t) ** 2 + 0.02;
      const idx = Math.floor(rand() * cur.length);
      const b = cur[idx]!;
      const oldCx = b.cx, oldBy = b.by;
      const before = localCost(cur, idx);
      if (rand() < 0.06) {
        const o = cur[Math.floor(rand() * cur.length)]!;
        const mode = rand();
        if (mode < 0.4) b.cx = o.cx + (rand() < 0.5 ? -1 : 1) * ((b.w + o.w) / 2 + gap);
        else if (mode < 0.8) b.by = o.by - o.h - gap;
        else { b.cx = b.cx0; b.by = b.by0; }
      } else {
        b.cx += (rand() * 2 - 1) * step * 0.55;
        b.by += (rand() * 2 - 1) * step * 0.95;
      }
      clampBox(b);
      const delta = localCost(cur, idx) - before;
      if (delta <= 0 || rand() < Math.exp(-delta / temp)) {
        curE += delta;
        if (curE < bestE) { bestE = curE; best = cur.map((x) => ({ ...x })); }
      } else {
        b.cx = oldCx; b.by = oldBy;
      }
    }
    return best;
  };
  let best = anneal(seedBase);
  for (const seed of [seedBase ^ 0x9e3779b9, seedBase ^ 0x85ebca6b]) {
    const maxDx = Math.max(...best.map((b) => Math.abs(b.cx - b.cx0)));
    if (totalHard(best) === 0 && maxDx <= 34) break;
    const retry = anneal(seed);
    if (energy(retry) < energy(best)) best = retry;
  }
  // Polish: pull each box back toward her head while the layout
  // stays overlap-free and energy does not rise.
  if (totalHard(best) === 0) {
    for (let k = 0; k < 400; k++) {
      for (let i = 0; i < best.length; i++) {
        const b = best[i]!;
        const oldCx = b.cx, oldBy = b.by;
        const before = localCost(best, i);
        b.cx += (b.cx0 - b.cx) * 0.04;
        b.by += (b.by0 - b.by) * 0.04;
        clampBox(b);
        if (hardOvOf(best, i) > 0 || localCost(best, i) > before + 1e-9) {
          b.cx = oldCx; b.by = oldBy;
        }
      }
    }
  }
  return items.map((it) => best.find((b) => b.key === it.key) ?? natural.find((b) => b.key === it.key)!);
}
// Tap speech bubble: searched over the whole stage for a spot that
// overlaps no pin bubble, no face and not the plate, preferring just
// above the speaker's own pin so it visibly belongs to her — in the
// landscape viewer too, where anchors arrive cover-mapped in pixels.
function placeSpeech(
  boxes: PinBox[], anchors: Record<string, { x: number; y: number }>,
  speakerKey: string, W: number, H: number, viewer: boolean, text: string,
  plateW = 72,
  keepOut: { cx: number; by: number; w: number; h: number }[] = [],
): { left: number; top: number; w: number; fontPx: number; linePx: number } {
  const w = viewer ? Math.min(340, W * 0.42) : Math.min(272, W * 0.76);
  const fontPx = viewer ? 15 : W < 480 ? 12.5 : 13;
  const linePx = viewer ? 24 : W < 480 ? 18 : 19;
  const lines = Math.max(1, Math.ceil(estTextW(text, fontPx) / (w - 24)));
  const h = lines * linePx + 12;
  const img = coverRect(W, H);
  const sx = anchors[speakerKey]?.x ?? W / 2;
  const speakerBox = boxes.find((b) => b.key === speakerKey);
  // Ideal spot: centered over her head, sitting right above her pin.
  const targetTop = Math.max(4, (speakerBox ? speakerBox.by - speakerBox.h : (anchors[speakerKey]?.y ?? H / 2)) - h - 6);
  const faces = Object.values(anchors).map((p) => ({
    cx: p.x, by: p.y + 1 + 0.085 * img.h,
    w: Math.max(30, 0.075 * img.w), h: 0.085 * img.h,
  }));
  const plate = { cx: 8 + plateW / 2, by: 33, w: plateW, h: 25 };
  const ov = (cx: number, top: number, o: { cx: number; by: number; w: number; h: number }) => {
    const ox = (w + o.w) / 2 + 4 - Math.abs(cx - o.cx);
    const oy = (h + o.h) / 2 + 4 - Math.abs(top + h / 2 - (o.by - o.h / 2));
    return ox > 0 && oy > 0 ? ox * oy : 0;
  };
  let best = { cx: Math.min(Math.max(sx, w / 2 + 3), W - w / 2 - 3), top: targetTop, score: Infinity };
  for (let cx = w / 2 + 3; cx <= W - w / 2 - 3; cx += 3) {
    for (let top = 4; top <= H - h - 4; top += 3) {
      let score = ov(cx, top, plate) * 20 + ((cx - sx) / 34) ** 2 + ((top - targetTop) / 16) ** 2;
      for (const b of boxes) score += ov(cx, top, b) * 20;
      for (const f of faces) score += ov(cx, top, f) * 20;
      for (const k of keepOut) score += ov(cx, top, k) * 20;
      if (score < best.score) best = { cx, top, score };
    }
  }
  return { left: best.cx - w / 2, top: best.top, w, fontPx, linePx };
}

// DeepSeek's chalet computer (complete monitor frame + stand +
// keyboard, redrawn whole 2026-12-28 after the user reported it
// still looked残缺） in image percentages, as a stage-px keep-out
// rect: pills and speech bubbles route around the WHOLE computer
// so no part of it is ever covered; only her person is in front
// of the desk area (user rule 2026-12-28).
function monitorKeepOut(scene: SceneKey, W: number, H: number): { cx: number; by: number; w: number; h: number }[] {
  if (scene !== "雪山庄园" || W < 10 || H < 10) return [];
  const tl = pinAnchorPx({ x: 58.8, y: 25.2 }, W, H);
  const br = pinAnchorPx({ x: 67.2, y: 41.8 }, W, H);
  return [{ cx: (tl.x + br.x) / 2, by: br.y, w: br.x - tl.x, h: br.y - tl.y }];
}

// One scene stage, shared by the page and the landscape viewing mode:
// base artwork + matte-clipped weather + plate + member pins. In
// viewing mode it fills the (landscape) screen and pins only speak;
// on the page a double-tap on empty scene area enters viewing mode.
// Viewer rendering is deliberately lite: no scene-fade scale
// animation, fewer/slower weather particles at DPR 1,
// and no backdrop blur (theme.css .viewer-lite). `paused` is the page
// stage while viewing: weather unmounts so its canvas loop stops.
const SceneStage = function SceneStage({
  scene, members, selectedKey, speech, viewer = false, paused = false,
  onPinTap, onPinLongPress, onEmptyTap, className = "",
}: {
  scene: SceneKey; members: Member[]; selectedKey: string;
  speech: { key: string; text: string; nonce: number } | null;
  viewer?: boolean;
  paused?: boolean;
  onPinTap: (m: Member) => void;
  onPinLongPress?: (m: Member) => void;
  onEmptyTap?: (e: ReactMouseEvent<HTMLElement>) => void;
  className?: string;
}) {
  // Weather particles start only once the artwork itself has
  // loaded (or after a 900ms fallback), so the canvas loop and the
  // matte decode never compete with the hero image on first load
  // (2026-12-28 loading pass). The viewer enters long after load,
  // so it starts immediately. Once ready it stays ready across
  // scene switches.
  const [weatherReady, setWeatherReady] = useState(viewer);
  useEffect(() => {
    if (weatherReady) return;
    const t = window.setTimeout(() => setWeatherReady(true), 900);
    return () => window.clearTimeout(t);
  }, [weatherReady]);
  const showWeather = !paused && weatherReady;
  // Measured stage size drives the non-overlapping bubble layout.
  // clientWidth/Height, NOT getBoundingClientRect: in the landscape
  // viewer the stage sits inside the 90°-rotated rotor, so the rect
  // is the axis-aligned bounding box with width/height swapped —
  // feeding that to the solver threw every bubble off its owner
  // (user report 2026-12-27). Layout size is rotation-proof.
  const stageRef = useRef<HTMLElement | null>(null);
  const [stageSize, setStageSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth, h = el.clientHeight;
      setStageSize((prev) =>
        Math.abs(prev.w - w) < 0.5 && Math.abs(prev.h - h) < 0.5
          ? prev
          : { w, h },
      );
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const { w: stageW, h: stageH } = stageSize;
  const tier = pinTierFor(stageW, stageH, viewer);
  const layoutKey = [
    scene, Math.round(stageW), Math.round(stageH), viewer ? "v" : "p", tier,
    members.map((m) => `${m.key}:${m.status}:${m.bubble}:${!viewer && m.key === selectedKey ? "*" : ""}`).join("|"),
  ].join("~");
  // Head anchors in stage pixels, mapped through the object-cover
  // crop so bubbles sit over the real heads at any stage ratio
  // (page 16:10 = identity; landscape viewer = cropped artwork).
  const anchors = useMemo(() => {
    const map: Record<string, { x: number; y: number }> = {};
    if (stageW < 10 || stageH < 10) return map;
    for (const m of members) {
      const pos = SCENES[scene].pins[m.key] ?? { x: m.x, y: m.y };
      map[m.key] = pinAnchorPx(pos, stageW, stageH);
    }
    return map;
    // layoutKey covers scene + measured size.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layoutKey]);
  const pinBoxes = useMemo(() => {
    if (stageW < 10 || stageH < 10) return null;
    const items = members.map((m) => {
      const anchor = anchors[m.key] ?? { x: stageW / 2, y: stageH / 2 };
      const size = estimatePinBox(m, tier, !viewer && m.key === selectedKey);
      return { key: m.key, x: anchor.x, y: anchor.y, w: size.w, h: size.h, rects: size.rects };
    });
    return new Map(layoutPins(items, stageW, stageH, scene === "城市雨夜" ? 84 : 72, monitorKeepOut(scene, stageW, stageH)).map((b) => [b.key, b]));
    // layoutKey covers every input that can change the layout.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layoutKey]);
  // A status bubble may slide under the scene plate (portrait top
  // row); the plate fades out while covered so it never clips the
  // bubble text, instead of shoving the bubble off her head.
  const plateDim = useMemo(() => {
    if (!pinBoxes) return false;
    const plateW = scene === "城市雨夜" ? 84 : 72;
    const plateCx = 8 + plateW / 2;
    for (const b of pinBoxes.values()) {
      for (const r of b.rects) {
        if (r.plateWgt >= 10) continue;
        const ox = (r.w + plateW) / 2 - Math.abs(b.cx - plateCx);
        const oy = (r.h + 25) / 2 - Math.abs(b.by - r.dy - r.h / 2 - (33 - 25 / 2));
        if (ox > 0 && oy > 0 && ox * oy > 30) return true;
      }
    }
    return false;
  }, [pinBoxes, scene]);
  const speechPlace = useMemo(() => {
    if (!speech || !pinBoxes || stageW < 10) return null;
    const speaker = members.find((m) => m.key === speech.key);
    if (!speaker) return null;
    const name = (SHORT_NAMES[speaker.key] ?? speaker.name).split(" · ")[0] ?? speaker.name;
    return placeSpeech(
      [...pinBoxes.values()], anchors, speech.key,
      stageW, stageH, viewer, `${name}：${speech.text}`,
      scene === "城市雨夜" ? 84 : 72,
      monitorKeepOut(scene, stageW, stageH),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [speech, pinBoxes, stageW, stageH, viewer, scene]);
  return (
    <section
      ref={stageRef}
      id={viewer ? undefined : "office-scene"}
      aria-label={`${scene}场景${viewer ? "（观赏模式）" : "，双击进入横屏观赏"}`}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest("button")) return;
        onEmptyTap?.(e);
      }}
      className={`relative touch-manipulation overflow-hidden ${viewer ? "h-full w-full" : "aspect-[16/10] w-full scroll-mt-3 rounded-[18px] border border-[#4a3826]/80 shadow-[0_28px_64px_rgba(0,0,0,0.52),inset_0_1px_0_rgba(255,240,214,0.14)]"} ${className}`}
      style={{ background: "linear-gradient(160deg, #2a1e12 0%, #17263e 55%, #241708 100%)" }}
    >
            {/* 320px thumb as instant backdrop while the full tier
                downloads — the scene is recognizable in the first
                frame instead of a blank gradient, then the sharp
                image covers it (same artwork, no layout shift). */}
            <div
              key={scene}
              className={`${viewer ? "viewer-scene-in " : "scene-fade "}absolute inset-0 bg-cover bg-center`}
              style={{ backgroundImage: `url(${SCENES[scene].image.thumb})` }}
            >
              <img
                src={SCENES[scene].image.src}
                srcSet={SCENES[scene].image.srcSet}
                sizes={viewer ? VIEWER_SIZES : SCENE_SIZES}
                width={1280}
                height={800}
                fetchPriority="high"
                decoding="async"
                onLoad={() => setWeatherReady(true)}
                alt={SCENES[scene].alt}
                className="absolute inset-0 h-full w-full object-cover"
              />
              <div className={`pointer-events-none absolute inset-0 bg-gradient-to-t via-transparent ${scene === "城市雨夜" ? "from-black/15 to-black/5" : scene === "深海之境" ? "from-black/20 to-black/5" : "from-black/35 to-black/10"}`} />
              {showWeather && scene === "雪山庄园" && (
                <>
                  {/* Snowfall with depth layers, gusts and sway,
                      clipped by the v6 glass matte inside SnowLayer
                      (CSS mask), so flakes
                      only ever show through the glass and are cut
                      by every frame, mullion and curtain. */}
                  <SnowLayer lite={viewer} />
                  <div className="fire-glow absolute" style={{ right: "0%", top: "42%", width: "8%", height: "16%" }} aria-hidden="true" />
                </>
              )}
              {showWeather && scene === "城市雨夜" && (
                <>
                  {/* Thunderstorm at 45° with occasional lightning,
                      clipped by the v4 glass matte inside RainLayer (CSS mask),
                      so streaks and flashes only ever show through
                      the glass and never cross a frame. */}
                  <RainLayer lite={viewer} />
                </>
              )}
              {showWeather && scene === "深海之境" && (
                <>
                  {/* Bubbles rising in the sea outside the dome,
                      clipped by the v5 dome matte inside BubbleLayer (CSS mask),
                      so they only ever show through the glass and
                      never cross a rib, a figure or the furniture. */}
                  <BubbleLayer lite={viewer} />
                </>
              )}
            </div>
            {/* Fade band into the page background so the artwork
                melts into the member strip below instead of ending
                on a hard edge (page only; viewer stays full-bleed). */}
            {!viewer && (
              <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 z-[5] h-10 bg-gradient-to-t from-[var(--bg)] via-[rgba(16,13,10,0.38)] to-transparent" />
            )}
            {/* Small themed plate naming the current area, top-left. */}
            <ScenePlate key={scene} scene={scene} lite={viewer} dim={plateDim} />
            {members.map((m) => (
              <MemberPin
                // Remount per scene: pins land directly on their new
                // layout instead of sliding across (and through) each
                // other during the position transition.
                key={`${scene}-${m.key}`}
                member={m}
                pos={SCENES[scene].pins?.[m.key]}
                box={pinBoxes?.get(m.key) ?? null}
                tier={tier}
                selected={!viewer && m.key === selectedKey}
                onSelect={onPinTap}
                onLongPress={onPinLongPress ?? onPinTap}
                viewer={viewer}
              />
            ))}
            {/* Speech bubble: placed by search in a spot overlapping
                no pin bubble and no face, preferring the top band
                near the speaker (see placeSpeech). */}
            {speech && speechPlace && (() => {
              const speaker = members.find((m) => m.key === speech.key);
              if (!speaker) return null;
              return (
                <div
                  key={speech.nonce}
                  role="status"
                  className="glass-pop liquid-glass-strong pointer-events-none absolute z-40 rounded-[11px] px-3 py-2 text-left shadow-[0_14px_34px_rgba(0,0,0,0.5)]"
                  style={{
                    left: speechPlace.left,
                    top: speechPlace.top,
                    width: speechPlace.w,
                    borderColor: `${speaker.color}aa`,
                  }}
                >
                  <span
                    className="block text-amber-50"
                    style={{ fontSize: speechPlace.fontPx, lineHeight: `${speechPlace.linePx}px` }}
                  >
                    <span className="font-semibold" style={{ color: speaker.color }}>
                      {(SHORT_NAMES[speaker.key] ?? speaker.name).split(" · ")[0]}：
                    </span>
                    {speech.text}
                  </span>
                </div>
              );
            })()}
    </section>
  );
};

// Landscape viewing mode: only the office scene, for looking, rotated
// to landscape like a computer screen. Exit via the phone's side-swipe
// / back gesture (history entry pushed on enter), Escape, or the menu.
// The 全部区域 button sits top-right; untouched for 3 seconds it docks
// itself to the right edge (a small tab stays visible), tapping the tab
// restores it, and tapping the restored button opens the scene switcher
// (three scenes + exit back to the full page). Tapping any AI pops her
// random speech bubble; tapping empty scene dismisses it.
function SceneViewer({
  scene, members, speech, onPinTap, onEmptyTap, onSceneChange, onExit,
}: {
  scene: SceneKey; members: Member[];
  speech: { key: string; text: string; nonce: number } | null;
  onPinTap: (m: Member) => void;
  onEmptyTap: () => void;
  onSceneChange: (scene: SceneKey) => void;
  onExit: () => void;
}) {
  const [docked, setDocked] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  // Scene-switch title pill (user 2027-01-01: switching inside the
  // landscape viewer showed no visible UI effect). On every switch
  // after entry, the new scene name + subtitle rises centre-bottom
  // over the artwork transition and fades out — the same language
  // as the portrait switch, impossible to miss.
  const [titleScene, setTitleScene] = useState<SceneKey | null>(null);
  const firstSceneRef = useRef(true);
  useEffect(() => {
    if (firstSceneRef.current) { firstSceneRef.current = false; return; }
    setTitleScene(scene);
    const t = window.setTimeout(() => setTitleScene(null), 1700);
    return () => window.clearTimeout(t);
  }, [scene]);
  useCollapseOnExit(() => setMenuOpen(false));
  const menuPresence = useModalPresence(menuOpen ? true : null, () => "viewer-menu");
  const dockTimerRef = useRef<number | null>(null);
  const menuOpenRef = useRef(false);
  menuOpenRef.current = menuOpen;
  const armDock = useCallback(() => {
    if (dockTimerRef.current !== null) window.clearTimeout(dockTimerRef.current);
    dockTimerRef.current = window.setTimeout(() => {
      if (!menuOpenRef.current) setDocked(true);
    }, 3000);
  }, []);
  useEffect(() => {
    armDock();
    // Warm all three scenes at the viewer tier once entry has
    // settled (retained cache; a no-op when the page idle warm-up
    // already decoded them), so switching inside the viewer is
    // instant.
    const warm = window.setTimeout(() => {
      warmSceneImages(VIEWER_SIZES);
    }, 900);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onExit(); };
    document.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(warm);
      if (dockTimerRef.current !== null) window.clearTimeout(dockTimerRef.current);
      document.body.style.overflow = prevOverflow;
      document.removeEventListener("keydown", onKey);
    };
  }, [armDock, onExit]); // scene read once on mount for preload
  const handleDockButton = () => {
    // First tap on the docked tab only restores the button.
    if (docked) { setDocked(false); armDock(); return; }
    setMenuOpen(!menuOpen);
    if (menuOpen) armDock();
    else if (dockTimerRef.current !== null) window.clearTimeout(dockTimerRef.current);
  };
  return (
    <div className="viewer-lite fixed inset-0 z-[70] overflow-hidden bg-black" role="dialog" aria-modal="true" aria-label={`${scene}横屏观赏模式，侧滑返回退出`}>
      <div className="viewer-rotor">
        <SceneStage
          scene={scene}
          members={members}
          selectedKey=""
          speech={speech}
          viewer
          onPinTap={onPinTap}
          onEmptyTap={onEmptyTap}
        />
        {titleScene && (
          <div key={titleScene} aria-hidden="true" className="viewer-title-in pointer-events-none absolute bottom-12 left-1/2 z-40 -translate-x-1/2 rounded-full px-5 py-2.5 text-center shadow-[0_14px_34px_rgba(0,0,0,0.5)]" style={{ background: "linear-gradient(160deg, rgba(18,30,52,0.82), rgba(10,18,36,0.86))", border: "0.5px solid rgba(165,205,255,0.35)", boxShadow: "inset 0 1px 0 rgba(255,255,255,0.32), 0 14px 34px rgba(0,0,0,0.5)" }}>
            <span className="font-display block whitespace-nowrap text-base font-semibold leading-6 text-white">{titleScene}</span>
            <span className="block whitespace-nowrap text-xs leading-4 text-sky-100/85">{SCENES[titleScene].hint}</span>
          </div>
        )}
        <div aria-hidden="true" className="pointer-events-none absolute bottom-3 left-1/2 z-40 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-black/25 px-2.5 py-1.5">
          {SCENE_ORDER.map((key) => (
            <span
              key={key}
              className={`h-1.5 rounded-full transition-all duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] ${key === scene ? "w-6 bg-sky-200" : "w-1.5 bg-white/40"}`}
            />
          ))}
        </div>
        <div
          className="absolute right-3 z-40 transition-transform duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]"
          style={{
            top: "max(0.75rem, env(safe-area-inset-top))",
            transform: docked && !menuOpen ? "translateX(calc(100% - 34px))" : "translateX(0)",
          }}
        >
          <button
            type="button"
            aria-haspopup="listbox"
            aria-expanded={menuOpen}
            aria-label={docked && !menuOpen
              ? "全部区域按钮已贴边隐藏，点击恢复"
              : `全部区域，当前场景${scene}，点开切换场景或退出观赏`}
            onClick={handleDockButton}
            data-glass-host=""
            className={`liquid-glass-strong liquid-btn relative flex items-center gap-2 rounded-full py-2 pl-[17px] pr-2 text-left ${docked && !menuOpen ? "opacity-75" : ""}`}
          >
            <GlassSurfaceLayer priority={90} kind="viewer-dock" family="strong" />
            <span aria-hidden="true" className="icon-glass icon-glass-clear flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white/10">
              <svg viewBox="0 0 24 24" className={`h-4 w-4 shrink-0 transition-transform duration-300 ${docked && !menuOpen ? "rotate-90" : menuOpen ? "rotate-180" : ""}`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="m6 9 6 6 6-6" />
              </svg>
            </span>
            <span className="shrink-0 text-sm font-medium">全部区域</span>
            <span aria-hidden="true" className="h-3 w-px shrink-0 bg-[rgba(255,240,214,0.28)]" />
            <span key={scene} className="viewer-label-in truncate text-sm text-sky-100">{scene} · {SCENES[scene].hint}</span>
          </button>
          {menuPresence.rendered !== null && (
            <div role="listbox" data-glass-host="" aria-label="选择区域场景" aria-hidden={menuPresence.closing || undefined} className={`liquid-glass-strong ${menuPresence.closing ? "glass-out pointer-events-none" : "glass-pop"} absolute right-0 top-full mt-2 w-[min(86vw,340px)] rounded-[18px] p-2`}>
              <GlassSurfaceLayer priority={100} kind="modal" family="modal" />
              {SCENE_ORDER.map((key) => {
                const active = key === scene;
                return (
                  <button
                    key={key}
                    type="button"
                    role="option"
                    aria-selected={active}
                    aria-label={`切换到${key}场景${active ? "（当前）" : ""}`}
                    onClick={() => { setMenuOpen(false); setDocked(false); onSceneChange(key); armDock(); }}
                    className={`liquid-btn flex w-full items-center gap-3 rounded-[11px] border px-3 py-3 text-left ${active ? "border-white/40 bg-white/[0.13] shadow-[inset_0_1px_0_rgba(255,255,255,0.45),inset_0_-8px_14px_rgba(255,255,255,0.06),inset_0_0_0_1px_rgba(255,255,255,0.14),0_6px_16px_rgba(0,0,0,0.25)]" : "border-transparent hover:bg-white/[0.08]"}`}
                  >
                    <span aria-hidden="true" className="icon-glass block h-11 w-[70px] shrink-0 overflow-hidden rounded-[11px] shadow-[0_4px_10px_rgba(0,0,0,0.35)]">
                      <img src={SCENES[key].image.thumb} alt="" loading="lazy" decoding="async" className="h-full w-full rounded-[11px] border border-white/25 object-cover" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-semibold leading-5">{key}</span>
                      <span className="block text-xs leading-4 text-[var(--dim)]">{SCENES[key].hint}</span>
                    </span>
                    {active && (
                      <span aria-hidden="true" className="icon-glass icon-glass-clear flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-amber-100/60 bg-amber-200/25 text-xs font-bold text-amber-50">✓</span>
                    )}
                  </button>
                );
              })}
              <div aria-hidden="true" className="mx-2 my-2 h-px bg-white/[0.09]" />
              <button
                type="button"
                aria-label="退出观赏，恢复全部区域页面"
                onClick={onExit}
                className="liquid-btn flex w-full items-center gap-3 rounded-[11px] border border-transparent px-3 py-3 text-left hover:bg-white/[0.08]"
              >
                <span aria-hidden="true" className="icon-glass icon-glass-clear flex h-11 w-[70px] shrink-0 items-center justify-center rounded-[11px] bg-white/[0.07] text-lg">⤢</span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold leading-5">退出观赏</span>
                  <span className="block text-xs leading-4 text-[var(--dim)]">恢复全部区域页面 · 侧滑返回也可退出</span>
                </span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// Unified member interaction on the scene pins, the member strip and
// the roster cards: single tap/click = onSelect, long-press (550ms,
// movement cancels) = onLongPress, keyboard Enter/Space (click with
// detail 0) = onKeyboardSelect (defaults to onLongPress so keyboard
// users reach the detail; the strip passes onSelect). After a
// long-press fires, the trailing click is suppressed at capture phase
// so it can never also trigger the tap action or a control underneath
// (e.g. in the detail modal that just opened).
const LONG_PRESS_MS = 550;
const LONG_PRESS_MOVE_PX = 16;
const SUPPRESS_CLICK_MAX_MS = 6000;
let suppressClickCleanup: (() => void) | null = null;
function clearClickSuppression() {
  const cleanup = suppressClickCleanup;
  suppressClickCleanup = null;
  cleanup?.();
}
function suppressNextClick(onDone: () => void) {
  clearClickSuppression();
  let released = false;
  let releaseTimer = 0;
  const blockClick = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    cleanup();
  };
  const cleanup = () => {
    window.removeEventListener("click", blockClick, true);
    window.removeEventListener("pointerup", release, true);
    window.removeEventListener("pointercancel", release, true);
    window.clearTimeout(maxTimer);
    window.clearTimeout(releaseTimer);
    if (suppressClickCleanup === cleanup) suppressClickCleanup = null;
    onDone();
  };
  const release = () => {
    if (released) return;
    released = true;
    window.removeEventListener("pointerup", release, true);
    window.removeEventListener("pointercancel", release, true);
    window.addEventListener("click", blockClick, true);
    releaseTimer = window.setTimeout(cleanup, 700);
  };
  const maxTimer = window.setTimeout(cleanup, SUPPRESS_CLICK_MAX_MS);
  window.addEventListener("pointerup", release, true);
  window.addEventListener("pointercancel", release, true);
  suppressClickCleanup = cleanup;
}
// A screenshot / app-switch / blur mid-press must never leave a
// member stuck in the pressing state or fire a stale long-press:
// every mounted useLongPress registers a reset here.
const longPressResets = new Set<() => void>();
let longPressGlobalListeners = false;
function ensureLongPressGlobalListeners() {
  if (longPressGlobalListeners) return;
  longPressGlobalListeners = true;
  const resetAll = (clearSuppression: boolean) => {
    if (clearSuppression) clearClickSuppression();
    longPressResets.forEach((reset) => reset());
  };
  window.addEventListener("pointerdown", (e) => { if (e.isPrimary) resetAll(true); }, true);
  window.addEventListener("blur", () => resetAll(false));
  document.addEventListener("visibilitychange", () => { resetAll(document.visibilityState === "visible"); });
  window.addEventListener("focus", () => resetAll(true));
  window.addEventListener("pageshow", () => resetAll(true));
}
function useLongPress(
  onSelect: () => void,
  onLongPress: () => void,
  onKeyboardSelect: () => void = onLongPress,
) {
  const [pressing, setPressing] = useState(false);
  const timerRef = useRef<number | null>(null);
  const startRef = useRef<{ x: number; y: number; pointerId: number; at: number } | null>(null);
  const firedRef = useRef(false);
  const captureRef = useRef<{ el: HTMLElement; pointerId: number } | null>(null);
  const releaseCapture = useCallback(() => {
    const capture = captureRef.current;
    captureRef.current = null;
    if (!capture) return;
    try {
      if (capture.el.hasPointerCapture(capture.pointerId)) {
        capture.el.releasePointerCapture(capture.pointerId);
      }
    } catch { /* already released */ }
  }, []);
  const cancel = useCallback(() => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
    startRef.current = null;
    setPressing(false);
    releaseCapture();
  }, [releaseCapture]);
  const reset = useCallback(() => {
    cancel();
    firedRef.current = false;
  }, [cancel]);
  useEffect(() => {
    ensureLongPressGlobalListeners();
    longPressResets.add(reset);
    const onWindowPointerEnd = (e: PointerEvent) => {
      if (startRef.current && e.pointerId !== startRef.current.pointerId) return;
      cancel();
    };
    window.addEventListener("pointerup", onWindowPointerEnd, true);
    window.addEventListener("pointercancel", onWindowPointerEnd, true);
    return () => {
      longPressResets.delete(reset);
      window.removeEventListener("pointerup", onWindowPointerEnd, true);
      window.removeEventListener("pointercancel", onWindowPointerEnd, true);
      reset();
    };
  }, [reset, cancel]);
  const fire = () => {
    if (!startRef.current && firedRef.current) return;
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
    startRef.current = null;
    firedRef.current = true;
    setPressing(false);
    try { navigator.vibrate?.(12); } catch { /* unsupported */ }
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    suppressNextClick(() => { firedRef.current = false; });
    onLongPress();
  };
  return {
    pressing,
    handlers: {
      onClick: (e: ReactMouseEvent<HTMLElement>) => {
        if (firedRef.current) {
          firedRef.current = false;
          clearClickSuppression();
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        if (e.detail === 0) { onKeyboardSelect(); return; }
        onSelect();
      },
      onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
        if (!e.isPrimary) return;
        if (e.pointerType === "mouse" && e.button !== 0) return;
        reset();
        clearClickSuppression();
        startRef.current = { x: e.clientX, y: e.clientY, pointerId: e.pointerId, at: Date.now() };
        setPressing(true);
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
          captureRef.current = { el: e.currentTarget, pointerId: e.pointerId };
        } catch { /* capture unsupported */ }
        timerRef.current = window.setTimeout(fire, LONG_PRESS_MS);
      },
      onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
        const start = startRef.current;
        if (!start || e.pointerId !== start.pointerId) return;
        if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > LONG_PRESS_MOVE_PX) cancel();
      },
      onPointerUp: (e: ReactPointerEvent<HTMLElement>) => {
        if (startRef.current && e.pointerId !== startRef.current.pointerId) return;
        cancel();
      },
      onPointerCancel: (e: ReactPointerEvent<HTMLElement>) => {
        if (startRef.current && e.pointerId !== startRef.current.pointerId) return;
        cancel();
      },
      onLostPointerCapture: () => { if (startRef.current) cancel(); },
      onContextMenu: (e: ReactMouseEvent<HTMLElement>) => {
        e.preventDefault();
        const start = startRef.current;
        if (start && Date.now() - start.at > 350) fire();
      },
      onDragStart: (e: ReactMouseEvent<HTMLElement>) => e.preventDefault(),
    },
  };
}

// One cell of the six-member strip under the scene (single tap =
// select her, selected highlight moves; double-tap = select +
// status-switch sheet; long-press = detail, unchanged; keyboard
// activation still opens the sheet directly). The first tap selects
// immediately — no waiting out the double-tap window — and a second
// tap on the same cell within 400ms opens the sheet.
const MemberStripButton = function MemberStripButton({ member, selected, onSelect, onOpenStatus, onLongPress }: {
  member: Member; selected: boolean;
  onSelect: (key: string) => void; onOpenStatus: (key: string) => void;
  onLongPress: (key: string) => void;
}) {
  const lastTapAtRef = useRef(0);
  const handleTap = () => {
    const now = Date.now();
    if (now - lastTapAtRef.current <= 400) {
      lastTapAtRef.current = 0;
      onOpenStatus(member.key);
    } else {
      lastTapAtRef.current = now;
      onSelect(member.key);
    }
  };
  const { pressing, handlers } = useLongPress(
    handleTap,
    () => { lastTapAtRef.current = 0; onLongPress(member.key); },
    () => onOpenStatus(member.key),
  );
  return (
    <button
      type="button"
      {...handlers}
      aria-haspopup="dialog"
      aria-label={`${STRIP_NAMES[member.key] ?? member.name}，${STATUS[member.status].label}${selected ? "，已选中" : ""}。单击选中，双击切换状态，长按查看详情`}
      aria-pressed={selected}
      {...(selected ? { "data-glass-host": "" } : {})}
      className="liquid-glass-dark liquid-btn strip-hit no-press-scale flex min-w-0 touch-pan-y select-none flex-col items-center rounded-[11px] px-0 py-2 [-webkit-touch-callout:none] sm:py-3"
      style={{
        borderColor: pressing || selected ? SELECTED_BLUE : undefined,
        boxShadow: pressing
          ? `0 0 0 1px ${SELECTED_BLUE}99, inset 0 1px 0 rgba(255,255,255,0.20), 0 10px 24px rgba(0,0,0,0.35)`
          : selected
            ? `0 0 0 1px ${SELECTED_BLUE}55, inset 0 1px 0 rgba(255,255,255,0.20), 0 10px 24px rgba(0,0,0,0.35)`
            : undefined,
        // No press scale on the strip (protects tap / double-tap /
        // long-press): brightness + opacity feedback only.
        filter: pressing ? "brightness(1.14)" : undefined,
        opacity: pressing ? 0.94 : undefined,
      }}
    >
      {/* Selected cell only (P0, reserve budget): one lens canvas
          for the whole strip, pointer-events-none, locked for the
          visibility stint, so tap/double-tap/long-press geometry
          and timing are exactly as before. The other five cells
          keep the fixed-colour face — six canvases would eat the
          whole budget, and a fixed face never recolours. */}
      {selected && <GlassSurfaceLayer priority={90} kind="strip" family="fold" optics={{ ...CALIBRATED_GLASS.fold.optics, borderColor: SELECTED_BLUE, borderAlpha: 0.55, borderWidth: 1.5, dark: { tint: CALIBRATED_GLASS.fold.tint, tintColor: "#2a3238", borderColor: SELECTED_BLUE, borderAlpha: 0.55 } }} />}
      <Avatar member={member} size={40} />
      <span className="mt-2 w-full whitespace-nowrap text-center text-[10px] font-medium leading-4 tracking-tight sm:text-sm sm:leading-5 sm:tracking-normal">
        {STRIP_NAMES[member.key] ?? member.name}
      </span>
      <span className="flex items-center gap-1 text-[10px] leading-4 text-[var(--dim)] sm:text-xs">
        <Dot status={member.status} />
        {STATUS[member.status].label}
      </span>
    </button>
  );
};

function Dot({ status }: { status: MemberStatus }) {
  return (
    <span
      aria-hidden="true"
      className="dot-glass inline-block h-2 w-2 shrink-0 rounded-full"
      style={{ ["--dot" as string]: STATUS[status].dot }}
    />
  );
}

function Avatar({ member, size }: { member: Member; size: number }) {
  const portrait = portraitFor(member);
  return (
    <span aria-hidden="true" className="relative block shrink-0" style={{ width: size, height: size }}>
      <span className="icon-glass block h-full w-full overflow-hidden rounded-full shadow-[0_4px_10px_rgba(0,0,0,0.35)]">
        {portrait ? (
          <img
            src={PORTRAITS_SMALL[member.key] ?? portrait}
            srcSet={portraitSrcSet(member.key)}
            sizes={`${size}px`}
            alt=""
            draggable={false}
            loading="lazy"
            decoding="async"
            className="h-full w-full rounded-full object-cover object-[50%_18%]"
            style={{ border: `2px solid ${member.color}` }}
          />
        ) : (
          <span
            className="flex h-full w-full items-center justify-center rounded-full font-semibold text-[#1d1308]"
            style={{ background: `linear-gradient(145deg, ${member.color}, ${member.color}99)`, fontSize: size * 0.42 }}
          >
            {member.initial}
          </span>
        )}
      </span>
      <span
        className="dot-glass absolute -bottom-0.5 -right-0.5 z-[4] h-3 w-3 rounded-full border-2 border-[#211a13]"
        style={{ ["--dot" as string]: STATUS[member.status].dot }}
      />
    </span>
  );
}

// Bubble highlight: fully transparent fill, no backdrop blur — just a thin
// specular sheen along the top edge so the pill reads as liquid glass
// over the artwork without hiding it.
function Gloss() {
  return (
    <>
      <span aria-hidden="true" className="pointer-events-none absolute inset-x-[10%] top-0 h-[45%] rounded-full bg-gradient-to-b from-white/30 to-transparent" />
      <span aria-hidden="true" className="pointer-events-none absolute inset-x-[14%] top-px h-px bg-gradient-to-r from-transparent via-white/80 to-transparent" />
    </>
  );
}

// Small plate naming the current scene area at the scene's top-left, styled
// per theme and kept deliberately small/refined in all three scenes:
// 雪山庄园 = walnut + brass + snow cap (chalet), 城市雨夜 = smoked city-night
// glass with rain streaks, 深海之境 = teal dome glass with waves
// and bubbles.
function ScenePlate({ scene, lite = false, dim = false }: { scene: SceneKey; lite?: boolean; dim?: boolean }) {
  // Fades out while a status bubble slides under it (portrait top
  // row), so the plate never clips bubble text.
  const dimStyle = { opacity: dim ? 0.15 : 1, transition: "opacity 0.3s ease" } as const;
  if (scene === "城市雨夜") {
    return (
      <div className="scene-plate pointer-events-none absolute left-2 top-2 z-20 sm:left-3 sm:top-3" style={dimStyle}>
        <div
          className="icon-glass relative overflow-hidden rounded-[5px] border border-sky-200/50 px-2 py-[3px] shadow-[0_6px_16px_rgba(0,0,0,0.55),inset_0_1px_0_rgba(186,230,253,0.35)]"
          style={{
            background: "linear-gradient(160deg, rgba(23,38,58,0.88), rgba(9,15,26,0.92) 60%, rgba(16,26,42,0.90))",
            ...(lite ? {} : { backdropFilter: "blur(10px) saturate(160%)", WebkitBackdropFilter: "blur(10px) saturate(160%)" }),
          }}
        >
          <span aria-hidden="true" className="pointer-events-none absolute inset-[2px] rounded-[5px] border border-sky-100/25" />
          <span aria-hidden="true" className="pointer-events-none absolute h-[3px] w-[3px] rounded-full shadow-[0_1px_1px_rgba(0,0,0,0.6)] left-[3px] top-[3px] bg-sky-200/80" />
          <span aria-hidden="true" className="pointer-events-none absolute h-[3px] w-[3px] rounded-full shadow-[0_1px_1px_rgba(0,0,0,0.6)] right-[3px] top-[3px] bg-amber-200/90" />
          <span className="relative flex items-center gap-1">
            <svg aria-hidden="true" viewBox="0 0 24 24" className="h-[10px] w-[10px] shrink-0" fill="none" stroke="#bae6fd" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 21V9h5v12M9 21V4h6v17M15 21v-8h5v8" />
              <path d="M11 7.5h.01M11 11h.01M6.5 12.5h.01M17.5 16h.01" stroke="#fcd34d" strokeWidth="2.4" />
            </svg>
            <span className="font-display -mr-[0.14em] whitespace-nowrap text-[10px] font-semibold leading-4 tracking-[0.14em] text-sky-100 [text-shadow:0_1px_3px_rgba(0,0,0,0.9)] sm:text-[11px]">
              城市雨夜
            </span>
            <svg aria-hidden="true" viewBox="0 0 24 24" className="h-[9px] w-[9px] shrink-0" fill="none" stroke="#7dd3fc" strokeWidth="2" strokeLinecap="round">
              <path d="M7 3l-1.6 5M12.5 3L10.9 8M18 3l-1.6 5M7 13l-1.6 5M12.5 13l-1.6 5M18 13l-1.6 5" />
            </svg>
          </span>
        </div>
      </div>
    );
  }
  if (scene === "深海之境") {
    return (
      <div className="scene-plate pointer-events-none absolute left-2 top-2 z-20 sm:left-3 sm:top-3" style={dimStyle}>
        <div
          className="icon-glass relative overflow-hidden rounded-[5px] border border-teal-100/50 px-2 py-[3px] shadow-[0_6px_16px_rgba(0,20,24,0.55),inset_0_1px_0_rgba(204,251,241,0.35)]"
          style={{
            background: "linear-gradient(160deg, rgba(10,74,80,0.88), rgba(6,42,56,0.92) 60%, rgba(8,58,66,0.90))",
            ...(lite ? {} : { backdropFilter: "blur(10px) saturate(160%)", WebkitBackdropFilter: "blur(10px) saturate(160%)" }),
          }}
        >
          <span aria-hidden="true" className="pointer-events-none absolute inset-[2px] rounded-[5px] border border-teal-100/25" />
          <span aria-hidden="true" className="pointer-events-none absolute h-[3px] w-[3px] rounded-full shadow-[0_1px_1px_rgba(0,0,0,0.6)] left-[3px] top-[3px] bg-teal-100/85" />
          <span aria-hidden="true" className="pointer-events-none absolute h-[3px] w-[3px] rounded-full shadow-[0_1px_1px_rgba(0,0,0,0.6)] right-[3px] top-[3px] bg-teal-100/85" />
          <span className="relative flex items-center gap-1">
            <svg aria-hidden="true" viewBox="0 0 24 24" className="h-[10px] w-[10px] shrink-0" fill="none" stroke="#99f6e4" strokeWidth="1.8" strokeLinecap="round">
              <path d="M2.5 15c2.4-2.6 4.8-2.6 7.2 0s4.8 2.6 7.1 0 3.4-2.2 4.7-1" />
              <path d="M2.5 19.5c2.4-2.6 4.8-2.6 7.2 0s4.8 2.6 7.1 0 3.4-2.2 4.7-1" opacity="0.65" />
              <circle cx="7" cy="6" r="1.7" />
              <circle cx="13.5" cy="4" r="1.2" />
              <circle cx="17.5" cy="8" r="0.9" />
            </svg>
            <span className="font-display -mr-[0.14em] whitespace-nowrap text-[10px] font-semibold leading-4 tracking-[0.14em] text-teal-50 [text-shadow:0_1px_3px_rgba(0,0,0,0.9)] sm:text-[11px]">
              深海之境
            </span>
          </span>
        </div>
      </div>
    );
  }
  const brassScrew = "pointer-events-none absolute h-[3px] w-[3px] rounded-full shadow-[0_1px_1px_rgba(0,0,0,0.6)] bg-[radial-gradient(circle_at_35%_30%,#f4dc9e,#b98a3e_55%,#6e4f1c)]";
  return (
    <div className="scene-plate pointer-events-none absolute left-2 top-2 z-20 sm:left-3 sm:top-3" style={dimStyle}>
      {/* Hanging chains up to the scene's top edge */}
      <span aria-hidden="true" className="absolute -top-2 left-[22%] h-2 w-px bg-gradient-to-b from-transparent via-[#c9a45c]/70 to-[#c9a45c]" />
      <span aria-hidden="true" className="absolute -top-2 right-[22%] h-2 w-px bg-gradient-to-b from-transparent via-[#c9a45c]/70 to-[#c9a45c]" />
      <div
        className="icon-glass relative rounded-[5px] border border-[#c9a45c]/80 px-2 py-[3px] shadow-[0_6px_14px_rgba(0,0,0,0.5),inset_0_1px_0_rgba(255,220,160,0.3),inset_0_-6px_9px_rgba(0,0,0,0.5)]"
        style={{
          background: "repeating-linear-gradient(0deg, rgba(0,0,0,0.16) 0 1px, transparent 1px 5px), repeating-linear-gradient(93deg, rgba(255,214,150,0.045) 0 2px, transparent 2px 7px), linear-gradient(165deg, #5a3c20 0%, #3d2812 52%, #2c1a0c 100%)",
        }}
      >
        {/* Snow resting on top of the plate */}
        <span aria-hidden="true" className="absolute -top-[3px] left-[9%] right-[14%] h-[4px] rounded-full bg-gradient-to-b from-white to-white/75 shadow-[0_1px_3px_rgba(0,0,0,0.35)]" />
        <span aria-hidden="true" className="absolute -top-[2px] right-[5%] h-[3px] w-[22%] rounded-full bg-white/85" />
        <span aria-hidden="true" className="pointer-events-none absolute inset-[2px] rounded-[5px] border border-[#e8c87e]/35" />
        <span aria-hidden="true" className={`${brassScrew} left-[3px] top-[3px]`} />
        <span aria-hidden="true" className={`${brassScrew} right-[3px] top-[3px]`} />
        <span aria-hidden="true" className={`${brassScrew} bottom-[3px] left-[3px]`} />
        <span aria-hidden="true" className={`${brassScrew} bottom-[3px] right-[3px]`} />
        <span className="relative flex items-center gap-1">
          <svg aria-hidden="true" viewBox="0 0 24 24" className="h-[10px] w-[10px] shrink-0" fill="none" stroke="#e8c87e" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round">
            <path d="M2.5 19.5 9 7l3.6 5.4L15.8 9l5.7 10.5Z" />
            <path d="M7.4 9.8 9 7l1.7 2.9-1.7-.9Z" fill="#f7e3b0" stroke="none" />
          </svg>
          <span className="font-display -mr-[0.14em] whitespace-nowrap text-[10px] font-semibold leading-4 tracking-[0.14em] text-[#f7e3b0] [text-shadow:0_1px_2px_rgba(0,0,0,0.85)] sm:text-[11px]">
            雪山庄园
          </span>
        </span>
      </div>
    </div>
  );
}

const MemberPin = function MemberPin({ member, pos, box, tier, selected, onSelect, onLongPress, viewer = false }: {
  member: Member; pos?: { x: number; y: number }; box: PinBox | null; tier: PinTier;
  selected: boolean; onSelect: (m: Member) => void; onLongPress: (m: Member) => void; viewer?: boolean;
}) {
  const { pressing, handlers } = useLongPress(() => onSelect(member), () => onLongPress(member));
  const pinX = pos?.x ?? member.x;
  const pinY = pos?.y ?? member.y;
  const t = PIN_TIER[tier];
  const showBubble = pinShowBubble(member, tier, selected);
  const shortName = SHORT_NAMES[member.key] ?? member.name;
  // The layout solver (layoutPins) positions the box bottom at or
  // above her head anchor, nudged sideways/up so no two bubbles
  // overlap and none covers a face. Before the stage is measured,
  // fall back to the anchor itself.
  return (
    <button
      type="button"
      {...handlers}
      aria-label={`${shortName.split(" · ")[0]}，${member.role}，${STATUS[member.status].label}。单击听她说一句话，长按查看详情`}
      aria-pressed={selected}
      // w-max: an absolutely positioned pin near the right edge (Qwen)
      // otherwise gets its shrink-to-fit width capped by the few % of space
      // left of the scene edge on phones, so the pill overflowed its border
      // and the status label was clipped. Explicit max-content width keeps
      // the whole label inside the bubble at every aspect ratio.
      className="group absolute z-10 flex min-h-0 w-max max-w-none touch-pan-y select-none flex-col items-center justify-end [-webkit-touch-callout:none]"
      style={box
        // No slide in the viewer: on enter/rotate the artwork crop
        // jumps instantly, so pins must land on their heads at once
        // instead of gliding in from the unmapped percentage spot.
        ? { left: box.cx, top: box.by, transform: "translate(-50%, -100%)", transition: viewer ? "none" : "left 0.28s ease, top 0.28s ease" }
        : { left: `${pinX}%`, top: `${pinY}%`, transform: "translate(-50%, -100%)" }}
    >
      {showBubble && (
        <span
          className="relative mb-1.5 rounded-[11px] border bg-transparent text-center text-white [text-shadow:0_1px_3px_rgba(0,0,0,0.95),0_0_6px_rgba(0,0,0,0.7)]"
          style={{
            borderColor: STATUS[member.status].dot,
            maxWidth: t.bubbleMaxW,
            fontSize: t.bubblePx,
            lineHeight: `${t.bubblePx + 5}px`,
            padding: "4px 9px",
          }}
        >
          <Gloss />
          <span
            aria-hidden="true"
            className="absolute -bottom-[5px] left-1/2 h-2 w-2 -translate-x-1/2 rotate-45 border-b border-r bg-transparent"
            style={{ borderColor: STATUS[member.status].dot }}
          />
          {/* Long status text wraps to at most 3 lines instead of
              truncating (phone bubbles cut ~48px before this). */}
          <span className="line-clamp-3 break-words">{member.bubble}</span>
        </span>
      )}
      <span
        className={`relative flex shrink-0 origin-bottom items-center whitespace-nowrap overflow-hidden rounded-full border bg-transparent transition [text-shadow:0_1px_3px_rgba(0,0,0,0.95),0_0_6px_rgba(0,0,0,0.7)] ${
          viewer
            ? pressing ? "scale-110" : ""
            : `group-hover:scale-105 ${pressing ? "scale-110" : selected ? "scale-105" : ""}`
        } ${!viewer && member.status === "working" ? "pin-working" : ""}`}
        style={{
          borderColor: pressing || selected ? SELECTED_BLUE : STATUS[member.status].dot,
          gap: t.gap,
          padding: `${t.pillPy / 2}px ${t.padR}px ${t.pillPy / 2}px ${t.padL}px`,
        }}
      >
        <Gloss />
        <BrandIcon memberKey={member.key} size={t.icon} />
        <span className="font-medium leading-none text-white" style={{ fontSize: t.namePx }}>
          {/* Full name in portrait and landscape alike (GPT-OSS,
              never shortened). */}
          {shortName.split(" · ")[0]}
          {t.suffix && shortName.includes(" · ") && (
            <span> · {shortName.split(" · ")[1]}</span>
          )}
        </span>
        <Dot status={member.status} />
        {t.status && (
          <span className="leading-none text-white/85" style={{ fontSize: t.statusPx }}>
            {STATUS[member.status].label}
          </span>
        )}
      </span>
    </button>
  );
};

const StatusLegend = function StatusLegend() {
  const legendMeaning: Record<MemberStatus, string> = {
    idle: "无任务在身，可接新活",
    working: "调用技能实际干活中",
    thinking: "纯文本往来：思考与输出",
    standby: "人工暂停，不自动恢复",
    recovering: "故障受阻，原因已记录",
    done: "已交付，45秒后回空闲",
  };
  return (
    <section aria-label="状态颜色图例" className="liquid-glass-dark relative mt-3 rounded-[18px] p-[17px]">
      <div className="relative">
        <h2 className="font-display text-sm font-semibold">状态气泡颜色</h2>
        <ul className="mt-2 grid gap-x-6 gap-y-2 sm:grid-cols-2">
          {LEGEND_ORDER.map((s) => (
            <li key={s} className="flex items-baseline gap-2 text-xs leading-5">
              <span aria-hidden="true" className="dot-glass h-3 w-3 shrink-0 translate-y-0.5 rounded-full border border-white/40" style={{ ["--dot" as string]: STATUS[s].dot }} />
              <span className="font-medium" style={{ color: STATUS[s].dot }}>
                {STATUS[s].label} · {STATUS[s].colorName}
              </span>
              <span className="text-[var(--dim)]">{legendMeaning[s]}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
};

// 全部区域 scene picker: liquid-glass pill in the Token浪费中心 title
// row (left side) + iOS-style liquid-glass popup dropping below it,
// left-aligned so it never overflows the phone screen. This is the ONLY
// scene switcher. Default 雪山庄园; 城市雨夜 / 深海之境 switch
// the big scene image below.
function ScenePicker({
  scene, onSceneChange, onViewScene,
}: {
  scene: SceneKey; onSceneChange: (scene: SceneKey) => void;
  onViewScene: (scene: SceneKey) => void;
}) {
  const [pickerOpen, setPickerOpen] = useState(false);
  useCollapseOnExit(() => setPickerOpen(false));
  const pickerPresence = useModalPresence(pickerOpen ? true : null, () => "scene-picker");
  const pickerRendered = pickerPresence.rendered !== null;
  // Single click switches scene; double-click / double-tap an option
  // enters fullscreen landscape viewing of that scene. The single
  // action waits 300ms so the second tap can cancel it (touch browsers
  // do not reliably fire dblclick); keyboard activation is immediate.
  const pendingRef = useRef<{ key: SceneKey; timer: number } | null>(null);
  const cancelPending = () => {
    if (pendingRef.current) window.clearTimeout(pendingRef.current.timer);
    pendingRef.current = null;
  };
  useEffect(() => cancelPending, []);
  const handleOptionClick = (key: SceneKey, detail: number) => {
    if (detail === 0) { cancelPending(); setPickerOpen(false); onSceneChange(key); return; }
    if (pendingRef.current?.key === key) {
      cancelPending();
      setPickerOpen(false);
      onViewScene(key);
      return;
    }
    cancelPending();
    const timer = window.setTimeout(() => {
      pendingRef.current = null;
      setPickerOpen(false);
      onSceneChange(key);
    }, 300);
    pendingRef.current = { key, timer };
  };
  useEffect(() => {
    if (!pickerOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setPickerOpen(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [pickerOpen]);
  // Portrait cover mode (user correction 2026-12-28, overrides the
  // compact dropdown): in portrait the popup must cover the office
  // scene EXACTLY — same position and size as the scene, no more,
  // no less. Measure the scene's rect and pin the popup to it with
  // fixed positioning, re-measuring on scroll/resize while open.
  // Landscape/desktop keeps the compact dropdown below the pill.
  const [coverRect, setCoverRect] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  useLayoutEffect(() => {
    if (!pickerRendered) { setCoverRect(null); return; }
    const measure = () => {
      const portrait = window.matchMedia("(orientation: portrait)").matches;
      const el = document.getElementById("office-scene");
      if (!portrait || !el) { setCoverRect(null); return; }
      const r = el.getBoundingClientRect();
      setCoverRect({ left: r.left, top: r.top, width: r.width, height: r.height });
    };
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [pickerRendered]);
  return (
    <div id="scene-picker" className="relative shrink-0">
      <GlassButton
        type="button"
        size="lg"
        aria-haspopup="listbox"
        aria-expanded={pickerOpen}
        aria-label={`全部区域，当前场景${scene}，点开切换场景`}
        onClick={() => setPickerOpen(!pickerOpen)}
        className="max-w-[52vw] !px-3 text-left sm:max-w-none sm:!px-[17px]"
      >
        <span className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 text-sm font-medium">全部区域</span>
          <span aria-hidden="true" className="h-3 w-px shrink-0 bg-[rgba(255,240,214,0.28)]" />
          <span className="truncate text-sm font-normal text-amber-100">
            {scene}
          </span>
          <span aria-hidden="true" className="icon-glass icon-glass-clear flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white/10">
            <svg viewBox="0 0 24 24" className={`h-4 w-4 shrink-0 transition-transform duration-200 ${pickerOpen ? "rotate-180" : ""}`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="m6 9 6 6 6-6" />
            </svg>
          </span>
        </span>
      </GlassButton>
      {pickerRendered && (
        <>
          <button
            type="button"
            aria-label="关闭区域选择"
            aria-hidden={pickerPresence.closing || undefined}
            className={`fixed inset-0 z-30 cursor-default bg-black/10 sm:bg-black/25 ${pickerPresence.closing ? "backdrop-out pointer-events-none" : ""}`}
            onClick={() => { cancelPending(); setPickerOpen(false); }}
          />
          <div
            role="listbox"
            data-glass-host=""
            aria-label="选择区域场景"
            aria-hidden={pickerPresence.closing || undefined}
            style={coverRect ? { left: coverRect.left, top: coverRect.top, width: coverRect.width, height: coverRect.height } : undefined}
            className={coverRect
              ? `liquid-glass-strong ${pickerPresence.closing ? "backdrop-out pointer-events-none" : "backdrop-in"} fixed z-40 flex flex-col gap-2 rounded-[18px] p-2`
              : `liquid-glass-strong ${pickerPresence.closing ? "glass-out pointer-events-none" : "glass-pop"} absolute left-0 top-full z-40 mt-2 w-[min(74vw,280px)] rounded-[18px] p-2 sm:w-[min(92vw,384px)]`}
          >
              <GlassSurfaceLayer priority={100} kind="modal" />
              {SCENE_ORDER.map((key) => {
                const active = key === scene;
                return (
                  <button
                    key={key}
                    type="button"
                    role="option"
                    aria-selected={active}
                    aria-label={`切换到${key}场景${active ? "（当前）" : ""}，双击横屏观赏`}
                    onClick={(e) => handleOptionClick(key, e.detail)}
                    className={`liquid-btn flex w-full items-center gap-3 rounded-[11px] border px-2 py-2 text-left sm:gap-3 sm:rounded-[11px] sm:px-3 sm:py-3 ${coverRect ? "min-h-0 flex-1" : ""} ${
                      active
                        ? "border-white/40 bg-white/[0.13] shadow-[inset_0_1px_0_rgba(255,255,255,0.45),inset_0_-8px_14px_rgba(255,255,255,0.06),inset_0_0_0_1px_rgba(255,255,255,0.14),0_6px_16px_rgba(0,0,0,0.25)]"
                        : "border-transparent hover:bg-white/[0.08]"
                    }`}
                  >
                    <span aria-hidden="true" className={`icon-glass block shrink-0 overflow-hidden rounded-[8px] shadow-[0_4px_10px_rgba(0,0,0,0.35)] sm:rounded-[11px] ${coverRect ? "h-full max-h-16 w-24" : "h-9 w-[54px] sm:h-11 sm:w-[70px]"}`}>
                      <img
                        src={SCENES[key].image.thumb}
                        alt=""
                        loading="lazy"
                        decoding="async"
                        className="h-full w-full rounded-[11px] border border-white/25 object-cover"
                      />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-semibold leading-5">
                        {key}
                      </span>
                      <span className="block text-xs leading-4 text-[var(--dim)]">{SCENES[key].hint}</span>
                    </span>
                    {active && (
                      <span aria-hidden="true" className="icon-glass icon-glass-clear flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-amber-100/60 bg-amber-200/25 text-xs font-bold text-amber-50">
                        ✓
                      </span>
                    )}
                  </button>
                );
              })}
          </div>
        </>
      )}
    </div>
  );
}

const Roster = function Roster({
  members, selectedKey, onSelect, onLongPress,
}: {
  members: Member[]; selectedKey: string;
  onSelect: (key: string) => void; onLongPress: (key: string) => void;
}) {
  const ordered = useMemo(
    () => [...members].sort((a, b) => ROSTER_ORDER.indexOf(a.key) - ROSTER_ORDER.indexOf(b.key)),
    [members],
  );
  // 默认只显示第一个员工（用户要求 2026-12-28）：点展开看全部六人，
  // 再点收起回到只露第一个，与协作调度规则同款折叠。
  const [expanded, setExpanded] = useState(false);
  useCollapseOnExit(() => setExpanded(false));
  const visible = expanded ? ordered : ordered.slice(0, 1);
  return (
    <section aria-label="六人核心员工名单" data-fold-anchor="" className="below-fold pt-6">
      <h2 className="font-display text-lg font-semibold min-[420px]:text-xl">六人核心 · 常驻员工</h2>
      <FoldScrollArea expanded={expanded} label="常驻员工名单，展开时最多同时显示 2 人，区域内滑动查看其余" className="mt-3 grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 lg:grid-cols-3">
        {visible.map((m, i) => (
          <RosterCard
            key={m.key}
            member={m}
            index={i}
            selected={m.key === selectedKey}
            onSelect={onSelect}
            onLongPress={onLongPress}
          />
        ))}
      </FoldScrollArea>
      {ordered.length > 1 && (
        <LensFoldButton
          open={expanded}
          onClick={() => setExpanded((o) => !o)}
          label={expanded ? "收起" : `展开其余 ${ordered.length - 1} 人`}
          aria={expanded ? "收起常驻员工名单，只显示第一个" : `展开常驻员工名单其余 ${ordered.length - 1} 人`}
        />
      )}
    </section>
  );
};

// One roster intro card: tap only selects/highlights, long-press opens the
// detail (see useLongPress); the keyboard never pops on either.
const RosterCard = function RosterCard({
  member: m, index, selected, onSelect, onLongPress,
}: {
  member: Member; index: number; selected: boolean;
  onSelect: (key: string) => void; onLongPress: (key: string) => void;
}) {
  const { pressing, handlers } = useLongPress(() => onSelect(m.key), () => onLongPress(m.key));
  // Card-only display name: drop the "Groq " prefix (GPT-OSS / Qwen).
  // $un's card (01, first in the roster) is the single place on the
  // page showing the model name Muse Spark 1.3; everywhere else —
  // scene pins, member strip, detail, rules, board — stays $un.
  const displayName = m.key === "sun" ? "Muse Spark 1.3" : m.name.replace(/^Groq\s+/, "");
  return (
    <button
      type="button"
      {...handlers}
      aria-label={`查看${displayName}详情，${m.title}，${STATUS[m.status].label}。单击选中，长按查看详情`}
      aria-pressed={selected}
      className="liquid-glass-dark liquid-btn relative touch-pan-y select-none overflow-hidden rounded-[11px] text-left [-webkit-touch-callout:none]"
      style={{
        borderColor: pressing || selected ? SELECTED_BLUE : undefined,
        boxShadow: pressing
          ? `0 0 0 2px ${SELECTED_BLUE}66, inset 0 1px 0 rgba(255,255,255,0.20), 0 10px 24px rgba(0,0,0,0.35)`
          : selected
            ? "inset 0 1px 0 rgba(255,255,255,0.20), 0 10px 24px rgba(0,0,0,0.35)"
            : undefined,
        transform: pressing ? "scale(0.985)" : undefined,
      }}
    >
      <span aria-hidden="true" className="relative block h-[3px]" style={{ background: m.color }} />
      <span className="relative block p-[17px]">
        <span className="flex items-center gap-3">
          <Avatar member={m} size={48} />
          <span className="min-w-0 flex-1">
            <span className="block break-words text-sm font-semibold leading-5">
              <span className="mr-2 text-xs font-medium text-[var(--dim)]">{String(index + 1).padStart(2, "0")}</span>
              {displayName}
            </span>
            <span className="block text-xs font-medium" style={{ color: m.color }}>{m.title}</span>
          </span>
          <span
            className="flex h-fit shrink-0 items-center gap-1 self-center whitespace-nowrap rounded-full border px-2 py-1 text-[11px] leading-none"
            style={{ borderColor: STATUS[m.status].dot, background: `${STATUS[m.status].dot}33` }}
          >
            <Dot status={m.status} /> {STATUS[m.status].label}
          </span>
        </span>
        <span className="mt-2 block break-words text-xs leading-5 text-[var(--dim)]">{m.channel}</span>
        <span className="mt-2 line-clamp-2 block text-xs leading-5 text-[var(--dim)]">{m.duties}</span>
        <span className="mt-2 flex flex-wrap gap-1">
          {m.strengths.slice(0, 3).map((s) => (
            <span key={s} className="liquid-glass rounded-full px-2 py-1 text-[11px] text-amber-100/90">{s}</span>
          ))}
        </span>
      </span>
    </button>
  );
};

const CollaborationRules = function CollaborationRules({ members }: { members: Member[] }) {
  // 默认只露第一条规则（用户要求 2026-12-27）：点展开看全部，
  // 再点收起回到只露一条。
  const [expanded, setExpanded] = useState(false);
  useCollapseOnExit(() => setExpanded(false));
  const byKey = (key: string) => members.find((m) => m.key === key);
  const chip = (key: string, label?: string) => {
    const m = byKey(key);
    if (!m) return null;
    return (
      <span key={key + (label ?? "")} className="liquid-glass inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs">
        {portraitFor(m) ? (
          <span aria-hidden="true" className="icon-glass block h-5 w-5 shrink-0 overflow-hidden rounded-full shadow-[0_2px_5px_rgba(0,0,0,0.35)]">
            <img src={PORTRAITS_SMALL[m.key] ?? portraitFor(m)} alt="" loading="lazy" decoding="async" className="h-full w-full rounded-full object-cover object-[50%_18%]" style={{ border: `1px solid ${m.color}` }} />
          </span>
        ) : (
          <span aria-hidden="true" className="dot-glass h-2 w-2 rounded-full" style={{ ["--dot" as string]: m.color }} />
        )}
        {label ?? m.name}
      </span>
    );
  };
  // Routes by task type only — six posts, mutually exclusive duties, $un is
  // the sole dispatcher. Concise by design; no long explanations.
  const routes: { label: string; steps: ReactNode[]; hint: string }[] = [
    {
      label: "简单任务",
      steps: [chip("sun", "$un · 直接处理"), chip("sun", "$un · 交付")],
      hint: "第一步 $un 直接处理 → 第二步 $un 验收交付；需要专业产出时，$un 先拆解再派给对应岗位。",
    },
    {
      label: "编程任务",
      steps: [chip("ms-deepseek", "DeepSeek · 算法方案"), chip("groq-qwen", "Qwen · 写代码"), chip("groq-oss", "GPT-OSS · 独立挑错"), chip("sun", "$un · 验收交付")],
      hint: "第一步 DeepSeek 出方案 → 第二步 Qwen 按方案实现 → 第三步 GPT-OSS 独立复核挑错 → 第四步 $un 验收交付；改完再交 GPT-OSS 复核。",
    },
    {
      label: "长文任务",
      steps: [chip("groq-qwen", "Qwen · 中文长文理解"), chip("sun", "$un · 验收交付")],
      hint: "第一步 Qwen4-35B-A3B 读懂中文长文档并梳理成文 → 第二步 $un 验收交付；需要按文档落地写代码时，同一任务再接 Qwen 3.8 27B 实现，两个模型先后接力。",
    },
    {
      label: "音频任务",
      steps: [chip("groq-oss", "GPT-OSS · Whisper 语音转写"), chip("sun", "$un · 验收交付")],
      hint: "第一步 Whisper 把录音转成文字 → 第二步 $un 验收交付；转写稿需要核查时，同一任务再接 GPT-OSS 120B 审查。",
    },
    {
      label: "图片任务",
      steps: [chip("glm", "GLM · 看图 / UI / 创意"), chip("sun", "$un · 验收交付")],
      hint: "第一步 GLM 看图检查（UI / 视觉 / 创意）→ 第二步 $un 验收交付。",
    },
    {
      label: "数据任务",
      steps: [chip("gemma", "Gemma · 数据整理 / 统计分析"), chip("sun", "$un · 验收交付")],
      hint: "第一步 $un 把任务拆小 → 第二步 Gemma 逐项整理分析 → 第三步 $un 验收交付。",
    },
    {
      label: "状态映射",
      steps: [chip("sun", "$un · 派任务")],
      hint: "排队未收到 = 空闲气泡注明 → 收到任务起纯文本往来全程 = 思考中（橙，含思考与输出、多轮接力）→ 真调用技能干活（画图/写代码/转写/跑工具）= 工作中（黄，技能结束回思考中输出）→ 交付 = 已完成（绿，45秒后回空闲，期间可直接再派）；调用故障 = 受阻（红），不被其他任务掩盖。双模型同席位都调用时，状态优先呈现第一个模型。成员纯文本答复完必须立即关卡（updateTaskProgress done 一次调用自动移入已完成列、切已完成），不得等整轮构建/交付结束再批量关卡，思考中只覆盖真实纯文本往来时长；重复关卡幂等，不重复记日志。代执行/子代理无看板写权限：执行前必须由主 $un 先为每位成员建卡挂牌，答复后由主 $un 更新进度/关闭，无卡不得调用成员。",
    },
  ];
  return (
    <section aria-label="组织协作规则" data-fold-anchor="" className="below-fold pt-8">
      <h2 className="font-display text-xl font-semibold">协作调度规则</h2>
      <div className="mt-3">
        <FoldScrollArea expanded={expanded} label="协作调度规则，展开时最多同时显示 2 条，区域内滑动查看其余" className="space-y-3">
        {(expanded ? routes : routes.slice(0, 1)).map((r) => (
          <div key={r.label} className="liquid-glass-dark relative rounded-[11px] p-[17px]">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-2">
              <span className="font-display mr-1 text-sm font-semibold text-amber-100">{r.label}</span>
              {r.steps.map((s, i) => (
                <span key={i} className="inline-flex items-center gap-2">
                  {i > 0 && <span aria-hidden="true" className="icon-glass icon-glass-clear flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-white/[0.08] text-[10px] leading-none text-[var(--dim)]">→</span>}
                  {s}
                </span>
              ))}
            </div>
            <p className="mt-2 text-xs leading-5 text-[var(--dim)]">{r.hint}</p>
          </div>
        ))}
        </FoldScrollArea>
        <LensFoldButton
          open={expanded}
          onClick={() => setExpanded((o) => !o)}
          label={expanded ? "收起" : `展开其余 ${routes.length - 1} 条`}
          aria={expanded ? "收起协作调度规则，只显示第一条" : `展开协作调度规则其余 ${routes.length - 1} 条`}
        />
      </div>
    </section>
  );
};

// ===== Token浪费中心 (real data, user rule 2026-12-28) =====
// Per-member aggregate from recorded tool calls + current board /
// status log. The口径说明 text was removed from display (user
// 2026-12-28) — heading and data only; the口径 logic is unchanged.
// Unrecorded token/duration render 未记录 in grey and never enter
// a total — no estimated numbers anywhere.
type TokenStats = Office["tokenStats"];
function formatDurationMs(ms: number | null): string {
  if (ms == null) return "未记录";
  if (ms < 1000) return `${ms}毫秒`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}秒`;
  const min = Math.floor(sec / 60);
  const rest = Math.round(sec % 60);
  return rest ? `${min}分${rest}秒` : `${min}分钟`;
}
const TokenWastePanel = function TokenWastePanel({
  members, stats,
}: {
  members: Member[]; stats: TokenStats;
}) {
  // $un（项目经理）不在 Token浪费中心展示 (user 2026-12-28):
  // 平台不报他的调用/token，整行未记录，直接删行。
  // 折叠默认只显示 GLM（视觉设计师，user 2026-12-28）: GLM 排
  // 第一，其余成员展开时保持原相对顺序。
  const ordered = stats.members
    .filter((s) => s.memberKey !== "sun")
    .sort((a, b) =>
      (a.memberKey === "glm" ? 0 : 1) - (b.memberKey === "glm" ? 0 : 1)
      || ROSTER_ORDER.indexOf(a.memberKey) - ROSTER_ORDER.indexOf(b.memberKey));
  // Stacking fold (user rule 2026-12-28): default only
  // GLM's card, 展开其余 reveals the rest.
  const [expanded, setExpanded] = useState(false);
  useCollapseOnExit(() => setExpanded(false));
  const visible = expanded ? ordered : ordered.slice(0, 1);
  const metric = (label: string, value: string, unrecorded = false) => (
    <span key={label} className="min-w-0">
      <span className="block text-[11px] leading-4 text-[var(--dim)]">{label}</span>
      <span className={`block truncate text-sm font-semibold leading-5 tabular-nums ${unrecorded ? "font-normal text-[var(--dim)]" : ""}`}>
        {value}
      </span>
    </span>
  );
  return (
    <section aria-label="Token浪费中心真实统计" data-fold-anchor="" className="below-fold pt-8">
      <h2 className="font-display text-xl font-semibold">Token浪费中心</h2>
      <FoldScrollArea expanded={expanded} label="Token 统计，展开时最多同时显示 2 人，区域内滑动查看其余" className="mt-3 grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 lg:grid-cols-3">
        {visible.map((s) => {
          const m = members.find((x) => x.key === s.memberKey);
          const waste = s.wasteRate == null
            ? null : `${(s.wasteRate * 100).toFixed(1)}%`;
          return (
            <article
              key={s.memberKey}
              className="liquid-glass-dark relative overflow-hidden rounded-[11px]"
              aria-label={`${s.memberName} Token 统计：调用 ${s.calls} 次，浪费率 ${waste ?? "未记录"}`}
            >
              <span aria-hidden="true" className="relative block h-[3px]" style={{ background: m?.color ?? "var(--accent)" }} />
              <div className="relative p-[17px]">
                <div className="flex items-center gap-3">
                  {m && <Avatar member={m} size={36} />}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold leading-5">{s.memberName}</span>
                    <span className="block text-xs leading-4" style={{ color: m?.color }}>{m?.title}</span>
                  </span>
                  <span className="shrink-0 text-right">
                    <span className="block text-[11px] leading-4 text-[var(--dim)]">浪费率</span>
                    <span className={`block text-base font-semibold leading-5 tabular-nums ${waste == null ? "font-normal text-[var(--dim)]" : s.wasteRate != null && s.wasteRate > 0 ? "text-orange-200" : "text-emerald-200"}`}>
                      {waste ?? "未记录"}
                    </span>
                  </span>
                </div>
                <div className="mt-3 grid grid-cols-4 gap-2">
                  {metric("调用", String(s.calls))}
                  {metric("成功", String(s.success))}
                  {metric("失败", String(s.failed))}
                  {metric("重试", String(s.retry))}
                  {metric("平均时长", formatDurationMs(s.avgDurationMs), s.avgDurationMs == null)}
                  {metric("Token合计", s.tokenTotal == null ? "未记录" : s.tokenTotal.toLocaleString("zh-CN"), s.tokenTotal == null)}
                  {metric("未记录", `${s.tokenUnrecordedCalls} 次`)}
                  {metric("任务完成", String(s.completedTasks))}
                </div>
                <p className="mt-3 border-t border-white/[0.07] pt-2 text-xs leading-5 text-[var(--dim)]">
                  派活 {s.dispatched} · 失败/受阻 {s.failedTasks + s.blockedEvents}
                  {" · "}平均任务时长{" "}
                  <span className={s.avgTaskDurationMs == null ? "text-[var(--dim)]" : "text-[var(--text)]"}>
                    {formatDurationMs(s.avgTaskDurationMs)}
                  </span>
                </p>
              </div>
            </article>
          );
        })}
      </FoldScrollArea>
      {ordered.length > 1 && (
        <LensFoldButton
          open={expanded}
          onClick={() => setExpanded(!expanded)}
          label={expanded ? "收起" : `展开其余 ${ordered.length - 1} 人`}
          aria={expanded ? "收起 Token 统计，只显示 GLM" : `展开 Token 统计其余 ${ordered.length - 1} 人`}
        />
      )}
    </section>
  );
};

// ===== 通道健康 =====
// (user rule 2026-12-28; extension-precedent rule: same liquid
// glass, folding and spacing as Token浪费中心 — stacked
// data folds to a small default, glass popups only, minimal
// explanatory text, phone first). All values are real recorded
// data from getOffice; unrecorded renders 未记录 in grey.
type ChannelHealth = Office["channelHealth"];
const pctText = (n: number | null) =>
  n == null ? "未记录" : `${(n * 100).toFixed(1)}%`;
const timeText = (iso: string | null) => iso
  ? new Date(iso).toLocaleString("zh-CN", {
      month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit",
    })
  : "未记录";
// Every fold toggle is the same P0 lens now — panel folds
// （展开其余X人） and card sub-list folds （展开其余X项） alike, frozen
// while scrolling with a same-colour twin when degraded.
const FoldToggle = function FoldToggle({
  open, onClick, label, aria,
}: {
  open: boolean; onClick: () => void; label: string; aria: string;
}) {
  return <LensFoldButton open={open} onClick={onClick} label={label} aria={aria} />;
};
const metricCell = (label: string, value: string, tone = "") => (
  <span key={label} className="min-w-0">
    <span className="block text-[11px] leading-4 text-[var(--dim)]">{label}</span>
    <span className={`block truncate text-sm font-semibold leading-5 tabular-nums ${tone}`}>
      {value}
    </span>
  </span>
);

// 通道健康：成员健康列表。
// $un 一行删除（与 Token 中心一致，未记录不展示，
// user 2026-12-28）；折叠默认只显示 GLM，其余展开查看，展开时
// 其余成员保持原相对顺序。Quota is always 配额未记录 — no
// invented usage.
// Status colors (user rule 2026-12-28): 严重 red, 警告 yellow,
// 健康 blue; 未记录 stays neutral gray. Member theme colors are
// untouched — this only drives health-status elements.
const HEALTH_LEVEL_META = {
  ok: { label: "健康", color: "#3b82f6", text: "text-blue-200" },
  warn: { label: "警告", color: "#eab308", text: "text-yellow-200" },
  severe: { label: "严重", color: "#ef4444", text: "text-red-200" },
  none: { label: "未记录", color: "rgba(255,255,255,0.25)", text: "text-[var(--dim)]" },
} as const;
const ChannelHealthPanel = function ChannelHealthPanel({
  members, health,
}: {
  members: Member[]; health: ChannelHealth;
}) {
  const [expanded, setExpanded] = useState(false);
  useCollapseOnExit(() => setExpanded(false));
  const ordered = health.members
    .filter((s) => s.memberKey !== "sun")
    .sort((a, b) =>
      (a.memberKey === "glm" ? 0 : 1) - (b.memberKey === "glm" ? 0 : 1)
      || ROSTER_ORDER.indexOf(a.memberKey) - ROSTER_ORDER.indexOf(b.memberKey));
  // Unified fold rule: default exactly one person — GLM.
  const visible = expanded ? ordered : ordered.slice(0, 1);
  const alertCount = ordered.filter(
    (x) => x.level === "warn" || x.level === "severe").length;
  const severeCount = ordered.filter((x) => x.level === "severe").length;
  const okCount = ordered.filter((x) => x.level === "ok").length;
  return (
    <section aria-label="通道健康" data-fold-anchor="" className="below-fold pt-8">
      <h2 className="font-display flex items-center gap-2 text-xl font-semibold leading-7">
        通道健康
        {/* 严重徽章 (user 2027-01-01): vertically centred on the
            通道健康 title, solid pure-red face with white text so
            it reads at a glance. stable = fixed face only, no
            lens grant/revoke, so scrolling never recolours it. */}
        <LensBadge stable={severeCount > 0} className={`self-center rounded-full px-2 py-1 text-[11px] font-normal leading-4 tabular-nums ${severeCount ? "![background:#ff0000] font-semibold !text-white !shadow-none" : alertCount ? "text-yellow-200" : okCount ? "text-blue-200" : "text-[var(--dim)]"}`}>
          {severeCount ? `严重 ${severeCount} 人` : alertCount ? `警告 ${alertCount} 人` : "全部健康"}
        </LensBadge>
      </h2>
      <FoldScrollArea expanded={expanded} label="成员健康，展开时最多同时显示 2 人，区域内滑动查看其余" className="mt-3 grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 lg:grid-cols-3">
        {visible.map((s) => {
          const m = members.find((x) => x.key === s.memberKey);
          const meta = HEALTH_LEVEL_META[s.level];
          return (
            <article
              key={s.memberKey}
              className="liquid-glass-dark relative overflow-hidden rounded-[11px]"
              aria-label={`${s.memberName} 通道健康${meta.label}：成功率 ${pctText(s.successRate)}，重试429率 ${pctText(s.retry429Rate)}`}
            >
              <span aria-hidden="true" className="relative block h-[3px]" style={{ background: meta.color }} />
              <div className="relative p-[17px]">
                <div className="flex items-center gap-3">
                  {m && <Avatar member={m} size={36} />}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold leading-5">{s.memberName}</span>
                    <span className="block truncate text-xs leading-4 text-[var(--dim)]">{s.channel}</span>
                  </span>
                  <span className={`shrink-0 rounded-full px-3 py-1 text-xs font-semibold leading-4 ${s.level === "severe" ? "bg-red-500/25 text-red-100" : s.level === "warn" ? "bg-yellow-500/25 text-yellow-100" : s.level === "ok" ? "bg-blue-500/25 text-blue-100" : "bg-white/[0.07] text-[var(--dim)]"}`}>
                    {meta.label}
                  </span>
                </div>
                <div className="mt-3 grid grid-cols-4 gap-2">
                  {metricCell("成功率", pctText(s.successRate), s.successRate == null ? "font-normal text-[var(--dim)]" : meta.text)}
                  {metricCell("失败率", pctText(s.failureRate), s.failureRate == null ? "font-normal text-[var(--dim)]" : "")}
                  {metricCell("重试/429", pctText(s.retry429Rate), s.retry429Rate == null ? "font-normal text-[var(--dim)]" : s.retry429Rate > 0.05 ? meta.text : "")}
                  {metricCell("调用", String(s.calls))}
                </div>
                <p className="mt-3 border-t border-white/[0.07] pt-2 text-xs leading-5 text-[var(--dim)]">
                  {`成功 ${s.success} · 失败 ${s.failed} · 重试 ${s.retry}`}
                  {" · "}最近失败/重试 {timeText(s.lastFailureAt)}
                  {" · "}{s.quotaNote}
                </p>
                {s.reasons.length > 0 && (
                  <p className={`mt-1 break-words text-xs leading-5 [overflow-wrap:anywhere] ${meta.text}`}>
                    {s.reasons.join("；")}
                  </p>
                )}
                {s.fallbackSuggestion && (
                  <p className={`mt-1 break-words text-xs leading-5 [overflow-wrap:anywhere] ${meta.text}`}>
                    {s.fallbackSuggestion}
                  </p>
                )}
                {s.channels.length > 1 && (
                  <ul className="mt-2 space-y-1 border-t border-white/[0.07] pt-2">
                    {s.channels.map((c) => (
                      <li key={c.toolName} className="flex min-w-0 items-baseline gap-2 text-xs leading-5 text-[var(--dim)]">
                        <span className="min-w-0 flex-1 truncate">{c.toolName}</span>
                        <span className="shrink-0 tabular-nums">
                          {c.calls} 次 · 成功率 {pctText(c.successRate)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </article>
          );
        })}
      </FoldScrollArea>
      {ordered.length > 1 ? (
        <FoldToggle
          open={expanded}
          onClick={() => setExpanded(!expanded)}
          label={expanded ? "收起" : `展开其余 ${ordered.length - 1} 人`}
          aria={expanded ? "收起通道健康，只显示 GLM" : `展开通道健康其余 ${ordered.length - 1} 人`}
        />
      ) : null}
    </section>
  );
};

// ===== Status-switch sheet (member-strip tap) =====
// Real dispatch workflow, not every transition asks for paperwork:
// - 工作中/思考中 → 空闲/待命： stopping work asks why (optional, 跳过
//   button), reason lands in the status-change log.
// - → 受阻： reason REQUIRED (a blocked member with no cause recorded
//   is useless for dispatch); enforced again server-side.
// - 空闲/已完成/待命/受阻 → 工作中/思考中： assign flow — status is set,
//   then the page jumps to the board's assign form with 指派给 prefilled.
// - 工作中 ↔ 思考中， 已完成/待命/受阻 → 空闲： direct, one confirm.
// - → 已完成 only from 工作中/思考中 (nothing to deliver otherwise),
//   with an optional delivery note.
type StatusFlow = "direct" | "reason-optional" | "reason-required" | "assign" | "disabled";
function statusFlow(from: MemberStatus, to: MemberStatus): StatusFlow {
  if (to === from) return "disabled";
  if (to === "recovering") return "reason-required";
  if (to === "working" || to === "thinking") {
    // Activity states come only from real execution events; picking
    // one always jumps to the board to dispatch a real task.
    return "assign";
  }
  if (to === "done") {
    return from === "working" || from === "thinking" ? "reason-optional" : "disabled";
  }
  if (to === "idle") {
    return from === "working" || from === "thinking" ? "reason-optional" : "direct";
  }
  // standby
  return "reason-optional";
}
const STATUS_GRID_ORDER: MemberStatus[] = ["idle", "thinking", "working", "standby", "recovering", "done"];
const REASON_META: Partial<Record<MemberStatus, { label: string; placeholder: string; chips: string[] }>> = {
  idle: {
    label: "停下原因（可选）", placeholder: "如：等待需求确认，先停下",
    chips: ["等待需求确认", "优先级调整", "任务已取消", "暂时休息"],
  },
  standby: {
    label: "待命原因（可选）", placeholder: "如：等待上游结果，暂停派活",
    chips: ["等待上游结果", "渠道限流", "暂停派活", "等待需求确认"],
  },
  recovering: {
    label: "受阻原因（必填）", placeholder: "如：接口报错，无法继续调用",
    chips: ["渠道限流", "接口报错", "等待上游", "需求不明确", "免费额度用完"],
  },
  done: {
    label: "交付说明（可选）", placeholder: "如：结果已交付并验收通过",
    chips: ["已交付并验收", "已提交结果"],
  },
};
function statusFlowHint(member: Member, to: MemberStatus, flow: StatusFlow): string {
  const name = member.name;
  if (flow === "assign") {
    const cleared = member.status === "recovering" ? "受阻解除，" : member.status === "standby" ? "待命解除、恢复派活，" : member.status === "done" ? "已完成可直接再派。" : "";
    return `${cleared}自动跳到任务看板指派区，「指派给」预填 ${name}，新任务进「待办」；加入看板后 ${name} 按真实执行切换状态（排队空闲→收到任务起纯文本往来思考中→调用技能干活工作中→交付已完成45秒）。`;
  }
  if (to === "recovering") return `手动标记受阻后，$un 不得再向 ${name} 发出新调用，已发出的在下一检查点暂停或改派。受阻原因必填，会记入状态记录；切回空闲后恢复派活。`;
  if (to === "standby") return `待命期间 $un 不得向 ${name} 发出新调用。可以写明待命原因记入状态记录，也可以跳过。`;
  if (to === "idle" && flow === "reason-optional") return `让 ${name} 停下当前工作回到空闲。可以写明原因记入状态记录，也可以跳过；看板上的任务卡保留，不会自动删除。`;
  if (to === "idle") return `${name} 直接回到空闲，可继续接任务。`;
  if (to === "done") return `确认 ${name} 当前任务已交付，显示已完成45秒后自动回空闲。可以补一句交付说明记入状态记录，也可以跳过。`;
  if (to === "working") return `${name} 真调用技能干活（画图/写代码/转写/跑工具）时自动显示工作中，不能手动制造。`;
  return `${name} 纯文本往来（收到任务/思考/输出）时自动显示思考中，不能手动制造。`;
}

// Shared chrome for the bottom liquid-glass sheets (status switch,
// todo reason): Escape closes, and body scroll locks without the page
// jumping — the exact scroll position is restored on close.
function useSheetChrome(onClose: () => void, closing = false) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  useLayoutEffect(() => {
    // The lock releases the moment the exit animation starts (the
    // cleanup below restores overflow + scroll position), so the
    // page — and the assign-flow scroll jump — never waits on the
    // 200ms dematerialize.
    if (closing) return;
    const scrollY = window.scrollY;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    if (window.scrollY !== scrollY) window.scrollTo(0, scrollY);
    return () => {
      document.body.style.overflow = prevOverflow;
      if (window.scrollY !== scrollY) window.scrollTo(0, scrollY);
    };
  }, [closing]);
}

function StatusSwitchModal({
  member, busy, closing = false, onClose, onConfirm,
}: {
  member: Member; busy: boolean; closing?: boolean; onClose: () => void;
  // Resolves to an error message to show in the sheet, or null.
  onConfirm: (to: MemberStatus, reason: string, assign: boolean) => Promise<string | null>;
}) {
  const [target, setTarget] = useState<MemberStatus | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  // Tapping the header avatar (left) opens the full portrait over
  // this sheet; closing it returns here. No hint text.
  const [showFullPortrait, setShowFullPortrait] = useState(false);
  useCollapseOnExit(() => setShowFullPortrait(false));
  const portraitPresence = useModalPresence(showFullPortrait ? member : null, (m) => m.key);
  // The assign flow scrolls to the board only after this lock releases.
  useSheetChrome(() => { if (showFullPortrait) setShowFullPortrait(false); else onClose(); }, closing);
  const flow = target ? statusFlow(member.status, target) : null;
  const reasonMeta = target ? REASON_META[target] : undefined;
  const pick = (s: MemberStatus) => { setTarget(s); setReason(""); setError(""); };
  const confirm = async (skipReason = false) => {
    if (!target || !flow || busy) return;
    const r = skipReason ? "" : reason.trim();
    if (flow === "reason-required" && !r) { setError("标记受阻必须填写原因。"); return; }
    setError("");
    const err = await onConfirm(target, flow === "assign" || flow === "direct" ? "" : r, flow === "assign");
    if (err) setError(err);
  };
  const confirmLabel = !target
    ? "确认切换"
    : flow === "assign" ? "去指派任务"
    : target === "recovering" ? "标记受阻"
    : target === "idle" && flow === "reason-optional" ? "确认停下"
    : target === "standby" ? "确认待命"
    : target === "done" ? "确认完成"
    : "确认切换";
  return (
    <div
      className={`fixed inset-0 z-50 flex items-end justify-center px-2 pb-2 sm:items-center sm:p-[17px] ${closing ? "pointer-events-none" : ""}`}
      role="dialog" aria-modal="true" aria-hidden={closing || undefined} aria-label={`切换 ${member.name} 的状态`}
    >
      <button type="button" aria-label="关闭状态切换" className={`${closing ? "backdrop-out" : "backdrop-in"} absolute inset-0 bg-black/70 backdrop-blur-[3px]`} onClick={onClose} />
      <div data-glass-host="" className={`${closing ? "sheet-out" : "sheet-pop"} liquid-glass-strong relative flex max-h-[92dvh] w-full max-w-lg flex-col overflow-hidden rounded-[18px]`}>
        <GlassSurfaceLayer priority={100} kind="modal" />
        {/* Member-color aurora wash behind the header glass. */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-36"
          style={{ background: `radial-gradient(420px 150px at 18% -30%, ${member.color}40, transparent 65%), radial-gradient(360px 140px at 88% -40%, ${STATUS[member.status].dot}30, transparent 65%)` }}
        />
        <div aria-hidden="true" className="relative h-[3px] rounded-t-[18px]" style={{ background: `linear-gradient(90deg, transparent, ${member.color}, ${STATUS[member.status].dot}, transparent)` }} />
        <div className="relative min-h-0 overflow-y-auto p-[17px] pb-safe sm:p-6">
          <div className="modal-head flex items-start gap-3">
            <button
              type="button"
              onClick={() => setShowFullPortrait(true)}
              aria-label={`查看${member.name}完整形象图`}
              className="shrink-0 cursor-zoom-in rounded-full touch-manipulation"
            >
              <Avatar member={member} size={56} />
            </button>
            <div className="min-w-0 flex-1">
              <h2 className="font-display break-words text-xl font-semibold leading-7">{member.name}</h2>
              <p className="text-sm text-[var(--dim)]">{member.title}</p>
              {/* No 「当前·状态」 capsule in the title area (user
                  2026-12-28): the current status is shown only by
                  the thick border on its status card below. */}
              {member.bubble && (
                <p className="mt-2 min-w-0 truncate text-xs text-[var(--dim)]">“{member.bubble}”</p>
              )}
            </div>
            <button
              type="button" onClick={onClose} aria-label="关闭"
              className="liquid-glass icon-glass liquid-btn flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-lg leading-none"
            >
              ×
            </button>
          </div>

          <p className="mt-[17px] text-xs font-medium tracking-wide text-[var(--dim)]">切换为</p>
          <div className="mt-2 grid grid-cols-3 gap-2" role="group" aria-label="选择新状态">
            {STATUS_GRID_ORDER.map((s) => {
              const isCurrent = s === member.status;
              const disabled = statusFlow(member.status, s) === "disabled";
              const active = target === s;
              return (
                <button
                  key={s} type="button" disabled={disabled} aria-pressed={active}
                  aria-label={isCurrent
                    ? `${STATUS[s].label}，当前状态`
                    : disabled
                      ? `${STATUS[s].label}，当前不可切换`
                      : `切换为${STATUS[s].label}，${STATUS[s].meaning}`}
                  onClick={() => pick(s)}
                  className="liquid-btn relative flex h-[84px] flex-col items-start gap-1 rounded-[11px] border px-3 py-3 text-left disabled:cursor-not-allowed disabled:opacity-45"
                  style={{
                    // Current status (user 2026-12-28): no 「当前」
                    // capsule — the current card itself carries a
                    // thick theme-color border; others stay hairline.
                    borderWidth: isCurrent ? 3 : 1,
                    borderColor: active || isCurrent ? STATUS[s].dot : "rgba(255,240,214,0.14)",
                    background: active
                      ? `linear-gradient(155deg, ${STATUS[s].dot}38, rgba(255,255,255,0.05) 60%, ${STATUS[s].dot}1f)`
                      : isCurrent
                        ? `linear-gradient(155deg, ${STATUS[s].dot}26, rgba(255,255,255,0.04) 60%, ${STATUS[s].dot}14)`
                        : "linear-gradient(155deg, rgba(255,246,230,0.07), rgba(255,255,255,0.025) 55%, rgba(255,246,230,0.04))",
                    boxShadow: active
                      ? `inset 0 1px 0 rgba(255,255,255,0.28), 0 0 0 1px ${STATUS[s].dot}66, 0 10px 24px rgba(0,0,0,0.32)`
                      : isCurrent
                        ? `inset 0 1px 0 rgba(255,255,255,0.22), 0 0 0 1px ${STATUS[s].dot}80, 0 0 18px ${STATUS[s].dot}40, 0 6px 16px rgba(0,0,0,0.22)`
                        : "inset 0 1px 0 rgba(255,255,255,0.14), 0 6px 16px rgba(0,0,0,0.22)",
                  }}
                >
                  <span className="flex w-full items-center gap-2">
                    <span aria-hidden="true" className="dot-glass h-3 w-3 shrink-0 rounded-full" style={{ ["--dot" as string]: STATUS[s].dot }} />
                    <span className="whitespace-nowrap text-sm font-semibold leading-5">{STATUS[s].label}</span>
                  </span>
                  {active && !isCurrent && (
                    <span aria-hidden="true" className="icon-glass icon-glass-clear absolute right-2 top-2 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold text-white" style={{ background: `${STATUS[s].dot}cc` }}>✓</span>
                  )}
                  <span className="line-clamp-2 text-[11px] leading-4 text-[var(--dim)]">{STATUS[s].meaning}</span>
                </button>
              );
            })}
          </div>

          {target && flow ? (
            <div key={target} className="glass-pop liquid-glass-dark mt-3 rounded-[11px] p-[17px]">
              <p className="text-sm leading-6">
                <Dot status={member.status} /> {STATUS[member.status].label}
                <span aria-hidden="true" className="mx-2 text-[var(--dim)]">→</span>
                <Dot status={target} /> <span className="font-semibold">{STATUS[target].label}</span>
              </p>
              <p className="mt-1 text-sm leading-6 text-[var(--dim)]">{statusFlowHint(member, target, flow)}</p>
              {(flow === "reason-optional" || flow === "reason-required") && reasonMeta && (
                <div className="mt-3">
                  <label className="mb-2 block text-xs font-medium text-[var(--dim)]" htmlFor="status-reason">{reasonMeta.label}</label>
                  <GlassInput glassPriority={100}
                    id="status-reason" aria-label={reasonMeta.label} {...FIELDS.setMemberStatus.reason} value={reason}
                    onChange={(e) => { setReason(e.target.value); setError(""); }}
                    placeholder={reasonMeta.placeholder}
                    size="lg" clearable={false} className="w-full"
                  />
                  <div className="mt-2 flex flex-wrap gap-2">
                    {reasonMeta.chips.map((chip) => (
                      <button
                        key={chip} type="button" aria-label={`原因：${chip}`} aria-pressed={reason === chip}
                        onClick={() => { setReason(chip); setError(""); }}
                        className="liquid-glass liquid-btn rounded-full px-3 py-1 text-xs"
                        style={reason === chip ? { borderColor: "rgba(222,178,110,0.8)", background: "rgba(201,151,79,0.22)" } : undefined}
                      >
                        {chip}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {error && <p role="alert" className="mt-3 text-sm text-red-300">{error}</p>}
            </div>
          ) : null}

          <div className="mt-[17px] flex gap-2">
            <GlassButton glassPriority={100}
              type="button" size="lg" onClick={onClose} disabled={busy}
              className="shrink-0"
            >
              取消
            </GlassButton>
            {flow === "reason-optional" && (
              <GlassButton glassPriority={100}
                type="button" size="lg" onClick={() => void confirm(true)} disabled={busy}
                aria-label="跳过原因，直接切换"
                className="shrink-0 text-amber-100"
              >
                跳过
              </GlassButton>
            )}
            <GlassButton glassPriority={100}
              type="button" size="lg" material="tinted" onClick={() => void confirm(false)}
              disabled={!target || busy || (flow === "reason-required" && !reason.trim())}
              aria-label={target ? `${confirmLabel}：${member.name} 切换为${STATUS[target].label}` : "先选择新状态"}
              className={`min-w-0 flex-1 font-semibold ${
                !target
                  ? "bg-[rgba(84,99,114,0.55)] text-[var(--dim)]"
                  : target === "recovering"
                    ? "bg-[rgb(190,40,40)] text-white"
                    : "bg-[rgb(201,151,79)] text-[var(--on-accent)]"
              }`}
            >
              {busy ? "切换中…" : flow === "assign" ? `${confirmLabel} →` : confirmLabel}
            </GlassButton>
          </div>
        </div>
      </div>
      {portraitPresence.rendered && portraitFor(portraitPresence.rendered) && (
        <FullPortraitOverlay
          key={portraitPresence.session}
          member={portraitPresence.rendered}
          closing={portraitPresence.closing}
          onClose={() => setShowFullPortrait(false)}
        />
      )}
    </div>
  );
}

// ===== Move-reason sheet (进行中 card → 待办 / 已完成） =====
// The board twin of the status-switch sheet, same liquid-glass level:
// shelving or manually completing a task that is already 进行中 asks
// why (optional, 跳过 button, quick chips), the reason lands on the
// card and in the status-change log. Shelving a manual card that is
// not already running pauses auto-execution until it returns to
// 进行中. Manually completing TERMINATES execution at once (claim
// cancelled, late writebacks rejected) — the hint says so plainly.
const TODO_REASON_CHIPS = ["等待上游结果", "优先级调整", "需求待确认", "先做更急的", "需要补充资料", "暂时搁置"];
const DONE_REASON_CHIPS = ["已验收通过", "结果已确认", "手动完成", "已线下处理", "不再需要", "重复任务"];
function moveReasonHint(task: Task, kind: "todo" | "done", assigneeName: string | null): string {
  const recorded = assigneeName ? "记在卡片上和状态记录里" : "记在卡片上";
  if (kind === "done") {
    if (task.executionState === "running") {
      return `这张卡正在执行中：标记已完成会立即终止执行、取消领取，之后执行结果不会再写回卡片（已发出的外部调用本身无法瞬间撤回）。完成理由会${recorded}，也可以跳过。`;
    }
    return `标记已完成后，派活桥不会再领取这张卡。完成理由会${recorded}，也可以跳过。`;
  }
  if (task.executionState === "running") {
    return `这张卡正在执行中：已发出的调用无法瞬间停止，执行完结果仍会写回卡片（完成移到「已完成」，失败回到「待办」）。移回待办只是先把卡片放回待办列，待办原因会${recorded}，也可以跳过；想真正停下，请把${assigneeName ?? "成员"}的状态切到待命/受阻。`;
  }
  if (task.source === "manual") {
    return `移回待办后暂停自动执行，派活桥不会再领取这张卡；之后移到「进行中」才会重新发出。待办原因会${recorded}，也可以跳过。`;
  }
  return `移回待办后，$un 在下一检查点暂停或改派这张卡。待办原因会${recorded}，也可以跳过。`;
}

function MoveReasonModal({
  task, kind, members, busy, closing = false, onClose, onConfirm,
}: {
  task: Task; kind: "todo" | "done"; members: Member[]; busy: boolean; closing?: boolean; onClose: () => void;
  // Resolves to an error message to show in the sheet, or null.
  onConfirm: (reason: string) => Promise<string | null>;
}) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  useSheetChrome(onClose, closing);
  const assignee = members.find((m) => m.key === task.assigneeKey);
  const assigneeName = task.assigneeKey === "all" ? "协同处理" : assignee?.name ?? null;
  const accent = assignee?.color ?? "#c9974f";
  const isDone = kind === "done";
  const targetLabel = isDone ? "已完成" : "待办";
  const targetColor = isDone ? "#22c55e" : "#f97316";
  const reasonLabel = isDone ? "完成理由（可选）" : "待办原因（可选）";
  const chips = isDone ? DONE_REASON_CHIPS : TODO_REASON_CHIPS;
  const confirm = async (skipReason = false) => {
    if (busy) return;
    setError("");
    const err = await onConfirm(skipReason ? "" : reason.trim());
    if (err) setError(err);
  };
  return (
    <div
      className={`fixed inset-0 z-50 flex items-end justify-center px-2 pb-2 sm:items-center sm:p-[17px] ${closing ? "pointer-events-none" : ""}`}
      role="dialog" aria-modal="true" aria-hidden={closing || undefined} aria-label={isDone ? `把「${task.title}」标记已完成` : `把「${task.title}」移回待办`}
    >
      <button type="button" aria-label={isDone ? "关闭标记已完成" : "关闭移回待办"} className={`${closing ? "backdrop-out" : "backdrop-in"} absolute inset-0 bg-black/70 backdrop-blur-[3px]`} onClick={onClose} />
      <div data-glass-host="" className={`${closing ? "sheet-out" : "sheet-pop"} liquid-glass-strong relative flex max-h-[92dvh] w-full max-w-lg flex-col overflow-hidden rounded-[18px]`}>
        <GlassSurfaceLayer priority={100} kind="modal" />
        {/* Assignee-color aurora wash behind the header glass, warming
            from 进行中 orange toward 待办 yellow. */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-36"
          style={{ background: `radial-gradient(420px 150px at 18% -30%, ${accent}40, transparent 65%), radial-gradient(360px 140px at 88% -40%, ${isDone ? "rgba(34,197,94,0.20)" : "rgba(234,179,8,0.20)"}, transparent 65%)` }}
        />
        <div aria-hidden="true" className="relative h-[3px] rounded-t-[18px]" style={{ background: `linear-gradient(90deg, transparent, #eab308, ${targetColor}, transparent)` }} />
        <div className="relative min-h-0 overflow-y-auto p-[17px] pb-safe sm:p-6">
          <div className="modal-head flex items-start gap-3">
            {assignee ? (
              <Avatar member={assignee} size={56} />
            ) : task.assigneeKey === "all" ? (
              <span aria-hidden="true" className="flex shrink-0 -space-x-3 pt-2">
                {members.slice(0, 6).map((m) => (
                  <span key={m.key} className="icon-glass block h-10 w-10 overflow-hidden rounded-full shadow-[0_3px_9px_rgba(0,0,0,0.38)]">
                    {PORTRAITS[m.key]
                      ? <img src={PORTRAITS_SMALL[m.key] ?? PORTRAITS[m.key]} alt="" decoding="async" className="h-full w-full rounded-full object-cover object-[50%_18%]" style={{ border: `1.5px solid ${m.color}` }} />
                      : <span className="flex h-full w-full items-center justify-center rounded-full text-sm font-semibold text-[#1d1308]" style={{ background: m.color }}>{m.initial}</span>}
                  </span>
                ))}
              </span>
            ) : (
              <span aria-hidden="true" className="icon-glass icon-glass-clear flex h-14 w-14 shrink-0 items-center justify-center rounded-full font-display text-xl font-semibold text-amber-100" style={{ background: isDone ? "rgba(34,197,94,0.22)" : "rgba(234,179,8,0.22)" }}>{isDone ? "成" : "待"}</span>
            )}
            <div className="min-w-0 flex-1">
              <h2 className="font-display break-words text-xl font-semibold leading-7">{isDone ? "标记已完成" : "移回待办"}</h2>
              <p className="break-words text-sm leading-6 text-[var(--text)]/90">{task.title}</p>
              <p className="mt-2 flex flex-wrap items-center gap-2">
                <span className="liquid-glass inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs font-medium" style={{ borderColor: "rgba(234,179,8,0.6)", background: "rgba(234,179,8,0.15)" }}>
                  <span aria-hidden="true" className="dot-glass h-2.5 w-2.5 shrink-0 rounded-full" style={{ ["--dot" as string]: "#eab308" }} />
                  当前 · 进行中
                </span>
                <span className="text-xs text-[var(--dim)]">
                  {assigneeName ? `${assigneeName}${assignee ? ` · ${assignee.title}` : " · 全体工作人员"}` : "未指派"}
                  {" · "}{EXECUTION[task.executionState].label}
                </span>
              </p>
            </div>
            <button
              type="button" onClick={onClose} aria-label="关闭"
              className="liquid-glass icon-glass liquid-btn flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-lg leading-none"
            >
              ×
            </button>
          </div>

          <div className="glass-pop liquid-glass-dark mt-[17px] rounded-[11px] p-[17px]">
            <p className="text-sm leading-6">
              <span aria-hidden="true" className="dot-glass mr-1 inline-block h-2.5 w-2.5 rounded-full align-middle" style={{ ["--dot" as string]: "#eab308" }} />
              进行中
              <span aria-hidden="true" className="mx-2 text-[var(--dim)]">→</span>
              <span aria-hidden="true" className="dot-glass mr-1 inline-block h-2.5 w-2.5 rounded-full align-middle" style={{ ["--dot" as string]: targetColor }} />
              <span className="font-semibold">{targetLabel}</span>
            </p>
            <p className="mt-1 text-sm leading-6 text-[var(--dim)]">{moveReasonHint(task, kind, assigneeName)}</p>
            <div className="mt-3">
              <label className="mb-2 block text-xs font-medium text-[var(--dim)]" htmlFor="move-reason">{reasonLabel}</label>
              <GlassInput glassPriority={100}
                id="move-reason" aria-label={reasonLabel} {...FIELDS.moveTask.reason} value={reason}
                onChange={(e) => { setReason(e.target.value); setError(""); }}
                placeholder={isDone ? "如：已验收通过，手动收尾" : "如：等待上游结果，先放一放"}
                size="lg" clearable={false} className="w-full"
              />
              <div className="mt-2 flex flex-wrap gap-2">
                {chips.map((chip) => (
                  <button
                    key={chip} type="button" aria-label={`${isDone ? "完成理由" : "待办原因"}：${chip}`} aria-pressed={reason === chip}
                    onClick={() => { setReason(chip); setError(""); }}
                    className="liquid-glass liquid-btn rounded-full px-3 py-1 text-xs"
                    style={reason === chip ? { borderColor: "rgba(222,178,110,0.8)", background: "rgba(201,151,79,0.22)" } : undefined}
                  >
                    {chip}
                  </button>
                ))}
              </div>
            </div>
            {error && <p role="alert" className="mt-3 text-sm text-red-300">{error}</p>}
          </div>

          <div className="mt-[17px] flex gap-2">
            <GlassButton glassPriority={100}
              type="button" size="lg" onClick={onClose} disabled={busy}
              className="shrink-0"
            >
              取消
            </GlassButton>
            <GlassButton glassPriority={100}
              type="button" size="lg" onClick={() => void confirm(true)} disabled={busy}
              aria-label={isDone ? "跳过完成理由，直接标记已完成" : "跳过待办原因，直接移回待办"}
              className="shrink-0 text-amber-100"
            >
              跳过
            </GlassButton>
            <GlassButton glassPriority={100}
              type="button" size="lg" material="tinted" onClick={() => void confirm(false)} disabled={busy}
              aria-label={isDone ? `确认把「${task.title}」标记已完成` : `确认把「${task.title}」移回待办`}
              className="min-w-0 flex-1 bg-[rgb(201,151,79)] font-semibold text-[var(--on-accent)]"
            >
              {busy ? "移动中…" : isDone ? "确认已完成" : "确认移回待办"}
            </GlassButton>
          </div>
        </div>
      </div>
    </div>
  );
}

// Complete uncropped portrait, full-screen. Opened by double-tapping
// the detail header portrait or tapping the avatar inside the
// status-switch sheet; tapping anywhere (or Escape) closes it.
function FullPortraitOverlay({ member, closing = false, onClose }: { member: Member; closing?: boolean; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div
      className={`${closing ? "backdrop-out pointer-events-none" : "backdrop-in"} fixed inset-0 z-[60] flex items-center justify-center bg-black`}
      role="dialog" aria-modal="true" aria-hidden={closing || undefined} aria-label={`${member.name} 完整形象图`}
    >
      <button
        type="button"
        onClick={onClose}
        aria-label="关闭完整图"
        className="flex h-full w-full cursor-zoom-out items-center justify-center"
      >
        <img
          src={portraitFor(member)}
          decoding="async"
          alt={`${member.name} 的完整形象立绘`}
          className={`${closing ? "glass-out" : ""} max-h-[100dvh] max-w-full object-contain`}
        />
      </button>
      <button
        type="button"
        onClick={onClose}
        aria-label="关闭完整图"
        className="liquid-glass icon-glass liquid-btn absolute right-3 top-3 z-10 flex h-11 w-11 items-center justify-center rounded-full text-xl leading-none text-white"
        style={{ marginTop: "env(safe-area-inset-top)" }}
      >
        ×
      </button>
    </div>
  );
}

// Real model channel per resident (user 2026-12-28): every AI's
// long-press 个人简介 names the actual free channel + model she is
// really called through — no generic roster line.
const REAL_MODEL_CHANNELS: Record<string, string> = {
  sun: "Muse Spark 1.3（Meta Muse 平台）",
  "ms-deepseek": "ModelScope 魔搭 · DeepSeek-V4.1-Flash",
  "groq-qwen": "Groq · Qwen 3.8 27B + ModelScope 魔搭 · Qwen4-35B-A3B",
  glm: "智谱 · GLM-4.6V-Flash",
  "groq-oss": "Groq · GPT-OSS 120B + Whisper",
  gemma: "Cloudflare Workers AI · Gemma 4 26B",
};

function MemberDetailModal({
  member, closing = false, onClose,
}: {
  member: Member; closing?: boolean; onClose: () => void;
}) {
  // Double-tapping the detail header portrait opens the complete,
  // uncropped portrait full-screen; a single tap does nothing
  // (anti-mistouch, user 2026-12-27). No hint text.
  const [showFullPortrait, setShowFullPortrait] = useState(false);
  useCollapseOnExit(() => setShowFullPortrait(false));
  const portraitPresence = useModalPresence(showFullPortrait ? member : null, (m) => m.key);
  const lastPortraitTapRef = useRef(0);
  const handlePortraitTap = () => {
    const now = Date.now();
    if (now - lastPortraitTapRef.current < 380) {
      lastPortraitTapRef.current = 0;
      setShowFullPortrait(true);
    } else {
      lastPortraitTapRef.current = now;
    }
  };
  // Nothing here auto-focuses: any focus carried in from the
  // long-pressed member is dropped on mount, so the keyboard never
  // pops just because the sheet opened.
  useEffect(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (showFullPortrait) setShowFullPortrait(false);
      else onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose, showFullPortrait]);
  // The detail opens at the TOP of the screen and the page behind it must
  // not jump: lock body scroll while remembering the exact scroll
  // position, restore it if the lock itself shifts the page, and put it
  // back on close — long-pressing a member never scrolls the page.
  useLayoutEffect(() => {
    // Release the lock as the exit starts; the page behind is
    // usable while the sheet dematerializes.
    if (closing) return;
    const scrollY = window.scrollY;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    if (window.scrollY !== scrollY) window.scrollTo(0, scrollY);
    return () => {
      document.body.style.overflow = prevOverflow;
      if (window.scrollY !== scrollY) window.scrollTo(0, scrollY);
    };
  }, [closing]);
  // Dual-model seats have a long channel line: it gets the full row
  // width instead of half. No 当前状态 row here (deleted by user
  // rule 2026-12-28): 岗位独占一行，状态只在立绘标题旁显示。
  const rows: { label: string; value: string; wide?: boolean }[] = [
    { label: "岗位", value: member.title, wide: true },
    // Real channel for every member (user 2026-12-28), not just $un.
    { label: "真实模型通道", value: REAL_MODEL_CHANNELS[member.key] ?? member.channel, wide: true },
    ...(member.currentTaskTitle
      ? [{ label: member.status === "done" ? "刚交付任务" : "当前任务", value: member.currentTaskTitle, wide: true }]
      : []),
    ...(member.status === "recovering" && member.errorMessage
      ? [{
          label: "故障记录",
          value: `${member.errorCode ? `${member.errorCode} · ` : ""}${member.errorMessage}${member.errorAt ? `（${new Date(member.errorAt).toLocaleString("zh-CN")}）` : ""}`,
          wide: true,
        }]
      : []),
  ];
  return (
    <div
      className={`fixed inset-0 z-50 flex items-start justify-center px-5 sm:px-[17px] ${closing ? "pointer-events-none" : ""}`}
      style={{ paddingTop: "max(0.75rem, env(safe-area-inset-top))" }}
      role="dialog" aria-modal="true" aria-hidden={closing || undefined} aria-label={`${member.name} 员工详情`}
    >
      <button type="button" aria-label="关闭详情" className={`${closing ? "backdrop-out" : "backdrop-in"} absolute inset-0 bg-black/70 backdrop-blur-[2px]`} onClick={onClose} />
      <div data-glass-host="" className={`${closing ? "glass-out" : "glass-pop"} liquid-glass-strong profile-sheet relative flex max-h-[calc(100dvh-1.5rem)] w-full max-w-md flex-col overflow-hidden rounded-[18px]`}>
        {/* Flat optics + profile-sheet: no rim light columns down the edges. */}
        <GlassSurfaceLayer priority={100} kind="modal" soft />
        <div className="min-h-0 overflow-y-auto">
        <div aria-hidden="true" className="h-[3px]" style={{ background: member.color }} />
        {portraitFor(member) && (
          <div className="relative h-40 overflow-hidden sm:h-48">
            <button
              type="button"
              onClick={handlePortraitTap}
              onDoubleClick={() => setShowFullPortrait(true)}
              onContextMenu={(e) => e.preventDefault()}
              aria-label={`双击查看${member.name}完整形象图`}
              className="absolute inset-0 block h-full w-full cursor-zoom-in touch-manipulation select-none [-webkit-touch-callout:none]"
            >
              <img
                draggable={false}
                src={portraitFor(member)}
                srcSet={portraitSrcSet(member.key)}
                sizes="(max-width: 640px) 88vw, 448px"
                decoding="async"
                alt={`${member.name} 的形象立绘`}
                className="h-full w-full object-cover object-[50%_16%]"
              />
              <span aria-hidden="true" className="absolute inset-0 bg-gradient-to-t from-[var(--surface)] via-transparent to-black/25" />
            </button>
            <div className="pointer-events-none absolute bottom-2.5 left-3.5 right-24">
              <h2 className="font-display break-words text-xl font-semibold leading-7 text-white drop-shadow-[0_2px_8px_rgba(0,0,0,0.8)]">{member.name}</h2>
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-amber-100 drop-shadow-[0_1px_6px_rgba(0,0,0,0.9)]">
                <span>{member.title}</span>
                <span className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap">
                  <Dot status={member.status} /> {STATUS[member.status].label}
                </span>
              </p>
            </div>
            <button
              type="button" onClick={onClose} aria-label="关闭"
              className="liquid-glass icon-glass liquid-btn absolute right-3 top-3 z-10 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-lg leading-none text-white"
            >
              ×
            </button>
          </div>
        )}
        <div className="p-4 pb-safe sm:p-5">
          {!portraitFor(member) && (
            <div className="modal-head flex items-start gap-3">
              <Avatar member={member} size={54} />
              <div className="min-w-0 flex-1">
                <h2 className="font-display break-words text-xl font-semibold leading-7" style={{ color: member.color }}>{member.name}</h2>
                <p className="text-sm text-[var(--dim)]">{member.title}</p>
              </div>
              <button
                type="button" onClick={onClose} aria-label="关闭"
                className="liquid-glass icon-glass liquid-btn flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-lg leading-none"
              >
                ×
              </button>
            </div>
          )}

          {/* Personal quote: the static per-post motto, never the live
              status bubble ($un's bubble is empty by rule, and task
              bubbles repeat across members). */}
          <p className="mt-2.5 rounded-[11px] border px-3 py-2 text-sm text-amber-50" style={{ borderColor: STATUS[member.status].dot, background: `${STATUS[member.status].dot}2e` }}>“{member.motto}”</p>

          {/* 岗位独占一行（用户 2026-12-28：当前状态气泡已删）。 */}
          <dl className="mt-3 grid grid-cols-2 gap-2.5">
            {rows.map((r) => (
              <div key={r.label} className={`liquid-glass-dark h-full rounded-[11px] px-3 py-2.5 ${r.wide ? "col-span-2" : ""}`}>
                <dt className="text-[11px] tracking-wide text-[var(--dim)]">{r.label}</dt>
                <dd className="mt-0.5 break-words text-sm font-medium leading-5">{r.value}</dd>
              </div>
            ))}
          </dl>

          <h3 className="font-display mt-3.5 text-[15px] font-semibold">职责</h3>
          <p className="mt-1 text-sm leading-6 text-[var(--dim)]">{member.duties}</p>

          <h3 className="font-display mt-3.5 text-[15px] font-semibold">擅长任务</h3>
          <div className="mt-2 flex flex-wrap gap-2">
            {member.strengths.map((s) => (
              <span key={s} className="liquid-glass rounded-full px-3 py-1 text-xs" style={{ borderColor: `${member.color}99`, color: member.color }}>{s}</span>
            ))}
          </div>

        </div>
        </div>
      </div>
      {portraitPresence.rendered && portraitFor(portraitPresence.rendered) && (
        <FullPortraitOverlay
          key={portraitPresence.session}
          member={portraitPresence.rendered}
          closing={portraitPresence.closing}
          onClose={() => setShowFullPortrait(false)}
        />
      )}
    </div>
  );
}

// Assignee picker: liquid-glass pill + iOS-style liquid-glass popup, same
// standard as the 全部区域 scene picker above. Options: 协同处理
// (all six staff together), 智能派活, then each resident with portrait
// and status. No 未指派 option (user 2026-12-28): every task is
// assigned to someone; a legacy unassigned card edited here defaults
// to 智能派活. Left colour identifier (user 2027-01-01: 左边应该
// 是一个负数像素的阴影）: not a solid bar — the member's theme
// colour as a soft inset shadow band down the left edge (negative
// spread, so it glows and fades instead of ending in a hard edge).
// It lives on its own overlay element above the lens canvas: the
// kit clears the host's own background/border/shadow when the
// canvas draws, which is what made the old host box-shadow bar
// vanish mid-scroll; an overlay the kit does not own cannot.
function AssigneePicker({
  id, value, members, tasks, onChange,
}: {
  id: string; value: string; members: Member[]; tasks: Task[]; onChange: (v: string) => void;
}) {
  const [open, setOpen] = useState(false);
  useCollapseOnExit(() => setOpen(false));
  const pickerPresence = useModalPresence(open ? true : null, () => "assignee-picker");
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);
  const selected = members.find((m) => m.key === value);
  const label = value === "all" ? "协同处理" : selected ? `${selected.name} · ${selected.title}` : "智能派活 · 选最空闲";
  // 智能派活（用户 2027-01-01 定，取代优先 Gemma）：六人完全平等，
  // 按最空闲分配——手动待命/受阻不派，负载最低优先，其次空闲状态
  // 优先于思考/工作中，平局轮转给最久没接到活的人。服务端
  // resolveAutoAssignee 同规则，这里只做预览（服务端平局到最后
  // 仍完全相同时随机，预览取轮转序第一位）。
  const statusRank = (s: Member["status"]) => (s === "idle" ? 0 : s === "done" ? 1 : 2);
  const lastAssignedAt = new Map<string, number>();
  for (const t of tasks) {
    if (!t.assigneeKey || t.assigneeKey === "all" || t.assigneeKey === "auto") continue;
    const at = Date.parse(t.startedAt ?? t.createdAt) || 0;
    if (at > (lastAssignedAt.get(t.assigneeKey) ?? 0)) lastAssignedAt.set(t.assigneeKey, at);
  }
  const autoPick = members
    .filter((m) => !m.manualOverride)
    .sort((a, b) =>
      (a.autoBlocked || a.status === "recovering" ? 1 : 0) - (b.autoBlocked || b.status === "recovering" ? 1 : 0)
      || a.load - b.load
      || statusRank(a.status) - statusRank(b.status)
      || (lastAssignedAt.get(a.key) ?? 0) - (lastAssignedAt.get(b.key) ?? 0))[0];
  // 指派给按主题色红橙黄绿蓝紫排：Gemma 红、GLM 橙、DeepSeek 黄、
  // GPT-OSS 绿、$un 蓝、Qwen 紫。协同处理头像组和纵排成员列表同序。
  const COLLAB_ORDER = ["gemma", "glm", "ms-deepseek", "groq-oss", "sun", "groq-qwen"];
  const orderedMembers = [
    ...COLLAB_ORDER.flatMap((k) => members.filter((m) => m.key === k)),
    ...members.filter((m) => !COLLAB_ORDER.includes(m.key)),
  ];
  const collabMembers = orderedMembers.slice(0, 6);
  // Every option is the same 72px tall so the popup can show exactly
  // three and scroll the rest (user rule 2026-12-28).
  const optionCls = (active: boolean) =>
    `liquid-btn relative flex h-[72px] w-full items-center gap-3 rounded-[11px] border py-3 pl-4 pr-3 text-left ${
      active
        ? "border-white/40 bg-white/[0.13] shadow-[inset_0_1px_0_rgba(255,255,255,0.45),inset_0_-8px_14px_rgba(255,255,255,0.06),inset_0_0_0_1px_rgba(255,255,255,0.14),0_6px_16px_rgba(0,0,0,0.25)]"
        : "border-transparent hover:bg-white/[0.08]"
    }`;
  const check = (
    <span aria-hidden="true" className="icon-glass icon-glass-clear flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-amber-100/60 bg-amber-200/25 text-xs font-bold text-amber-50">✓</span>
  );
  // Left inset shadow: one member = their theme colour glowing
  // in from the left edge; 智能派活 = the current least-loaded
  // member's colour (grey when nobody can take work). Negative
  // spread (-8px / -3px) keeps it a shadow, never a solid bar;
  // the overlay sits above the lens canvas and below the
  // content, so scrolling, grant changes and the 3s poll can
  // neither clear nor recolour it.
  // 协同处理 (user 2027-01-01: 彩虹那里不太好看）: NOT six
  // hard-cut shadow segments — one vertical gradient through
  // the six theme colours in assign order （红橙黄绿蓝紫）,
  // centres evenly spaced so neighbours melt into each other,
  // each colour desaturated toward the glass grey and held
  // translucent so the band glows instead of shouting. A
  // horizontal mask gives it the same falloff as the single
  // member's negative-spread shadow: strongest at the left
  // edge, gone by ~26px, never crossing the row.
  const colorShadow = (colors: string[]) => {
    if (colors.length > 1) {
      const soft = (c: string) => `color-mix(in srgb, ${c} 58%, rgba(138,151,165,0.55))`;
      const stops = colors.flatMap((c, i) => {
        const centre = ((i + 0.5) / colors.length) * 100;
        const edge = i === 0 ? [`${soft(c)} 0%`] : i === colors.length - 1 ? [`${soft(c)} 100%`] : [];
        return i === 0
          ? [...edge, `${soft(c)} ${centre.toFixed(1)}%`]
          : i === colors.length - 1
            ? [`${soft(c)} ${centre.toFixed(1)}%`, ...edge]
            : [`${soft(c)} ${centre.toFixed(1)}%`];
      });
      const mask = "linear-gradient(to right, #000 0px, rgba(0,0,0,0.72) 4px, rgba(0,0,0,0.36) 10px, rgba(0,0,0,0.12) 17px, transparent 26px)";
      return (
        <span aria-hidden="true" className="pointer-events-none absolute inset-0 z-[1] overflow-hidden rounded-[inherit]">
          <span
            className="absolute inset-x-0 -inset-y-2"
            style={{
              background: `linear-gradient(to bottom, ${stops.join(", ")})`,
              filter: "blur(2px)",
              maskImage: mask,
              WebkitMaskImage: mask,
            }}
          />
        </span>
      );
    }
    return (
      <span aria-hidden="true" className="pointer-events-none absolute inset-0 z-[1] flex flex-col overflow-hidden rounded-[inherit]">
        {colors.map((c, i) => (
          // The shadow carrier stretches past the segment top and
          // bottom and is clipped by it: negative spread shrinks
          // the shadow rect vertically too, which would otherwise
          // paint top/bottom bands across the whole option.
          <span key={i} className="relative min-h-0 flex-1 overflow-hidden">
            <span
              className="absolute inset-x-0 -inset-y-10"
              style={{ boxShadow: `inset 12px 0 14px -8px ${c}, inset 4px 0 7px -3px ${c}` }}
            />
          </span>
        ))}
      </span>
    );
  };
  const triggerColors = value === "all"
    ? collabMembers.map((m) => m.color)
    : selected
      ? [selected.color]
      : [autoPick?.color ?? "#66727c"];
  return (
    <div className={`relative ${open ? "z-50" : ""}`}>
      <button
        type="button" id={id}
        data-glass-host=""
        aria-haspopup="listbox" aria-expanded={open}
        aria-label={`指派给，当前${label}，点开选择指派对象`}
        onClick={() => setOpen(!open)}
        className="fixed-glass liquid-btn relative flex w-full items-center gap-2 rounded-[11px] py-2 pl-4 pr-2 text-left text-sm"
      >
        <GlassSurfaceLayer priority={88} kind="picker-trigger" family="fold" />
        {colorShadow(triggerColors)}
        {value === "all" ? (
          <span aria-hidden="true" className="relative z-[2] flex shrink-0 -space-x-2">
            {collabMembers.map((m) => (
              <span key={m.key} className="icon-glass block h-6 w-6 overflow-hidden rounded-full shadow-[0_2px_6px_rgba(0,0,0,0.35)]">
                {PORTRAITS[m.key]
                  ? <img src={PORTRAITS_SMALL[m.key] ?? PORTRAITS[m.key]} alt="" loading="lazy" decoding="async" className="h-full w-full rounded-full object-cover object-[50%_18%]" style={{ border: `1.5px solid ${m.color}` }} />
                  : <span className="flex h-full w-full items-center justify-center rounded-full text-[10px] font-semibold text-[#1d1308]" style={{ background: m.color }}>{m.initial}</span>}
              </span>
            ))}
          </span>
        ) : selected && PORTRAITS[selected.key] ? (
          <span aria-hidden="true" className="icon-glass relative z-[2] block h-6 w-6 shrink-0 overflow-hidden rounded-full shadow-[0_2px_6px_rgba(0,0,0,0.35)]">
            <img src={PORTRAITS_SMALL[selected.key] ?? PORTRAITS[selected.key]} alt="" loading="lazy" decoding="async" className="h-full w-full rounded-full object-cover object-[50%_18%]" style={{ border: `1.5px solid ${selected.color}` }} />
          </span>
        ) : null}
        {selected ? (
          // 名字一行、职位一行（双职位各自一行）：GPT/Qwen 的长名字+
          // 双工程师职位不再挤成一行被截断。
          <span className="relative z-[2] min-w-0 flex-1">
            <span className="block truncate leading-5" style={{ color: selected.color }}>{selected.name}</span>
            {selected.title.split(" / ").map((t) => (
              <span key={t} className="block truncate text-xs leading-4 text-[var(--dim)]">{t}</span>
            ))}
          </span>
        ) : (
          <span className="relative z-[2] min-w-0 flex-1 truncate">{label}</span>
        )}
        <span aria-hidden="true" className="icon-glass icon-glass-clear flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white/10">
          <svg viewBox="0 0 24 24" className={`h-4 w-4 shrink-0 transition-transform duration-200 ${open ? "rotate-180" : ""}`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="m6 9 6 6 6-6" />
          </svg>
        </span>
      </button>
      {pickerPresence.rendered !== null && (
        <>
          <button type="button" aria-label="关闭指派选择" aria-hidden={pickerPresence.closing || undefined} className={`fixed inset-0 z-30 cursor-default bg-black/25 ${pickerPresence.closing ? "backdrop-out pointer-events-none" : ""}`} onClick={() => setOpen(false)} />
          {/* Anchored dropdown at the field's own level (user
              2026-12-28: the old fixed-centered popup sank below
              the form — fixed inside the glass form's
              backdrop-filter box is relative to the form, not the
              viewport). Hangs directly under 指派给; on phones it
              is centred on the page with symmetric margins (user
              2027-01-01: right-aligned 92vw hung off the left
              edge), on desktop right-aligned with the field.
              Exactly three 72px options visible, the rest scroll.
              The wrapper carries the centring transform so the
              panel's own pop animation never fights it. */}
          <div className="absolute left-1/2 top-full z-40 mt-2 w-[min(calc(100vw-34px),340px)] -translate-x-1/2 sm:left-auto sm:right-0 sm:translate-x-0">
          <div role="listbox" data-glass-host="" aria-label="选择指派对象" aria-hidden={pickerPresence.closing || undefined} className={`liquid-glass-strong ${pickerPresence.closing ? "glass-out pointer-events-none" : "glass-pop"} flex max-h-[232px] w-full flex-col overflow-hidden rounded-[18px]`}>
            <GlassSurfaceLayer priority={100} kind="modal" />
            <div className="min-h-0 overflow-y-auto overscroll-contain p-2">
            <button type="button" role="option" aria-selected={value === "all"} aria-label={`指派给协同处理，全体工作人员一起处理${value === "all" ? "（当前）" : ""}`}
              onClick={() => { setOpen(false); onChange("all"); }} className={optionCls(value === "all")}>
              {colorShadow(collabMembers.map((m) => m.color))}
              <span aria-hidden="true" className="relative z-[2] flex shrink-0 -space-x-2 pl-1">
                {collabMembers.map((m) => (
                  <span key={m.key} className="icon-glass block h-8 w-8 overflow-hidden rounded-full shadow-[0_3px_8px_rgba(0,0,0,0.35)]">
                    {PORTRAITS[m.key]
                      ? <img src={PORTRAITS_SMALL[m.key] ?? PORTRAITS[m.key]} alt="" loading="lazy" decoding="async" className="h-full w-full rounded-full object-cover object-[50%_18%]" style={{ border: `1.5px solid ${m.color}` }} />
                      : <span className="flex h-full w-full items-center justify-center rounded-full text-xs font-semibold text-[#1d1308]" style={{ background: m.color }}>{m.initial}</span>}
                  </span>
                ))}
              </span>
              <span className="relative z-[2] min-w-0 flex-1">
                <span className="block text-sm font-semibold leading-5">协同处理</span>
                <span className="block text-xs leading-4 text-[var(--dim)]">全体工作人员一起处理，按岗位分工</span>
              </span>
              {value === "all" && check}
            </button>
            <button type="button" role="option" aria-selected={value === "auto"} aria-label={`智能派活，按六人里最空闲的分配${autoPick ? `，当前最空闲是${autoPick.name}，负载${autoPick.load}` : "，当前全体待命或受阻"}${value === "auto" ? "（当前）" : ""}`}
              onClick={() => { setOpen(false); onChange("auto"); }} className={optionCls(value === "auto")}>
              {colorShadow([autoPick?.color ?? "#66727c"])}
              <span aria-hidden="true" className="icon-glass icon-glass-clear relative z-[2] flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white/10 text-base">⚖</span>
              <span className="relative z-[2] min-w-0 flex-1">
                <span className="block text-sm font-semibold leading-5">智能派活</span>
                <span className="block text-xs leading-4 text-[var(--dim)]">按六人里最空闲的分配{autoPick ? `，当前最空闲 ${autoPick.name}（负载 ${autoPick.load}）` : "，当前全体待命/受阻"}</span>
              </span>
              {value === "auto" && check}
            </button>
            {orderedMembers.map((m) => {
              const active = value === m.key;
              return (
                <button key={m.key} type="button" role="option" aria-selected={active}
                  aria-label={`指派给${m.name}，${m.title}，${STATUS[m.status].label}${active ? "（当前）" : ""}`}
                  onClick={() => { setOpen(false); onChange(m.key); }} className={optionCls(active)}>
                  {colorShadow([m.color])}
                  <span aria-hidden="true" className="icon-glass relative z-[2] block h-10 w-10 shrink-0 overflow-hidden rounded-full shadow-[0_3px_8px_rgba(0,0,0,0.35)]">
                    {PORTRAITS[m.key]
                      ? <img src={PORTRAITS_SMALL[m.key] ?? PORTRAITS[m.key]} alt="" loading="lazy" decoding="async" className="h-full w-full rounded-full object-cover object-[50%_18%]" style={{ border: `1.5px solid ${m.color}` }} />
                      : <span className="flex h-full w-full items-center justify-center rounded-full text-sm font-semibold text-[#1d1308]" style={{ background: m.color }}>{m.initial}</span>}
                  </span>
                  {/* 名字一行、职位分行（双工程师职位各占一行，不再挤
                      状态）；状态气泡固定在职位右边、整行 align-items
                      center 垂直居中，负载小字在气泡下方。 */}
                  <span className="relative z-[2] min-w-0 flex-1">
                    <span className="block text-sm font-semibold leading-5" style={{ color: m.color }}>{m.name}</span>
                    {m.title.split(" / ").map((t) => (
                      <span key={t} className="block text-xs leading-4 text-[var(--dim)]">{t}</span>
                    ))}
                  </span>
                  {/* 气泡本身垂直居中（align-items center）；负载小字
                      绝对定位在气泡正下方，不把气泡顶离中心。 */}
                  <span className="relative z-[2] flex shrink-0 items-center self-center">
                    <span
                      className="inline-flex items-center gap-2 whitespace-nowrap rounded-full border px-2 py-1 text-[11px] font-medium leading-4"
                      style={{
                        borderColor: `${STATUS[m.status].dot}66`,
                        background: `${STATUS[m.status].dot}1f`,
                        color: "var(--text)",
                      }}
                    >
                      <Dot status={m.status} /> {STATUS[m.status].label}
                    </span>
                    <span className="absolute left-1/2 top-full mt-1 -translate-x-1/2 whitespace-nowrap text-[10px] leading-3 text-[var(--dim)]">负载 {m.load}</span>
                  </span>
                  {active && check}
                </button>
              );
            })}
            </div>
          </div>
          </div>
        </>
      )}
    </div>
  );
}

// Dependency picker （第三批多依赖）: same liquid-glass popup
// standard as the assignee picker — every popup in the space
// wears this glass, never a native select. Multi-select: this
// card waits until ALL chosen tasks are 已完成 before the
// dispatch bridge claims it; tapping toggles without closing,
// 无依赖 clears the set and runs by priority.
function DependencyPicker({
  id, value, options, onChange,
}: {
  id: string; value: number[]; options: Task[]; onChange: (v: number[]) => void;
}) {
  const [open, setOpen] = useState(false);
  useCollapseOnExit(() => setOpen(false));
  const pickerPresence = useModalPresence(open ? true : null, () => "dependency-picker");
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);
  // Only 待办/进行中 tasks can be depended on (user 2026-12-28):
  // 已完成 tasks never appear as options. Filtered at render from
  // the live-polled options, so a task that completes while the
  // popup is open drops out immediately.
  const visibleOptions = options.filter((t) => t.status !== "done");
  const selected = visibleOptions.filter((t) => value.includes(t.id));
  const label = value.length === 0
    ? "无依赖"
    : value.length === 1 && selected[0]
      ? `依赖「${selected[0].title}」`
      : `依赖 ${value.length} 个任务（全部完成才执行）`;
  const toggle = (taskId: number) => {
    onChange(value.includes(taskId)
      ? value.filter((v) => v !== taskId)
      : [...value, taskId].slice(0, 20));
  };
  // Fixed 56px rows so the popup shows 无依赖 + exactly three
  // dependency options and scrolls the rest (user 2026-12-28).
  const optionCls = (active: boolean) =>
    `liquid-btn flex h-[56px] w-full items-center gap-3 rounded-[11px] border px-3 py-2 text-left ${
      active
        ? "border-white/40 bg-white/[0.13] shadow-[inset_0_1px_0_rgba(255,255,255,0.45),inset_0_-8px_14px_rgba(255,255,255,0.06),inset_0_0_0_1px_rgba(255,255,255,0.14),0_6px_16px_rgba(0,0,0,0.25)]"
        : "border-transparent hover:bg-white/[0.08]"
    }`;
  const check = (
    <span aria-hidden="true" className="icon-glass icon-glass-clear flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-amber-100/60 bg-amber-200/25 text-xs font-bold text-amber-50">✓</span>
  );
  return (
    <div className={`relative ${open ? "z-50" : ""}`}>
      <button
        type="button" id={id}
        data-glass-host=""
        aria-haspopup="listbox" aria-expanded={open}
        aria-label={`依赖任务，当前${label}，点开多选要等哪些任务全部完成后再执行`}
        onClick={() => setOpen(!open)}
        className="fixed-glass liquid-btn relative flex min-h-11 w-full items-center gap-2 rounded-[11px] py-2 pl-3 pr-2 text-left text-sm"
      >
        <GlassSurfaceLayer priority={88} kind="picker-trigger" family="fold" />
        <span aria-hidden="true" className="icon-glass icon-glass-clear flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white/10 text-[11px]">⛓</span>
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {value.length > 1 && (
          <span className="liquid-glass-dark shrink-0 rounded-full px-2 py-1 text-[11px] tabular-nums text-amber-100/90">{value.length}</span>
        )}
        <span aria-hidden="true" className="icon-glass icon-glass-clear flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white/10">
          <svg viewBox="0 0 24 24" className={`h-4 w-4 shrink-0 transition-transform duration-200 ${open ? "rotate-180" : ""}`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="m6 9 6 6 6-6" />
          </svg>
        </span>
      </button>
      {pickerPresence.rendered !== null && (
        <>
          <button type="button" aria-label="关闭依赖选择" aria-hidden={pickerPresence.closing || undefined} className={`fixed inset-0 z-30 cursor-default bg-black/25 ${pickerPresence.closing ? "backdrop-out pointer-events-none" : ""}`} onClick={() => setOpen(false)} />
          <div role="listbox" data-glass-host="" aria-multiselectable="true" aria-label="选择依赖任务（可多选，全部完成才执行）" aria-hidden={pickerPresence.closing || undefined} className={`liquid-glass-strong ${pickerPresence.closing ? "glass-out pointer-events-none" : "glass-pop"} absolute left-0 right-0 top-full z-40 mt-2 rounded-[18px] p-2`}>
            <GlassSurfaceLayer priority={100} kind="modal" />
            {/* 无依赖 + three 56px dependency rows visible, rest scroll. */}
            <div className="max-h-[224px] overflow-y-auto overscroll-contain">
            <button type="button" role="option" aria-selected={value.length === 0} aria-label={`无依赖，不等任何任务，按优先级直接执行${value.length === 0 ? "（当前）" : ""}`}
              onClick={() => { onChange([]); setOpen(false); }} className={optionCls(value.length === 0)}>
              <span aria-hidden="true" className="icon-glass icon-glass-clear flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white/10 text-sm text-[var(--dim)]">—</span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold leading-5">无依赖</span>
                <span className="block text-xs leading-4 text-[var(--dim)]">不等任何任务，按优先级直接执行</span>
              </span>
              {value.length === 0 && check}
            </button>
            {visibleOptions.map((t) => {
              const active = value.includes(t.id);
              return (
                <button key={t.id} type="button" role="option" aria-selected={active}
                  aria-label={`${active ? "取消依赖" : "依赖"}「${t.title}」${active ? "（已选）" : ""}`}
                  onClick={() => toggle(t.id)} className={optionCls(active)}>
                  <span aria-hidden="true" className="icon-glass icon-glass-clear flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/10 text-sm">⛓</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold leading-5">{t.title}</span>
                    <span className="block text-xs leading-4 text-[var(--dim)]">
                      {t.status === "doing" ? "进行中" : "待办"}
                      {t.parallelLevel > 0 ? ` · 第 ${t.parallelLevel} 层` : ""}
                    </span>
                  </span>
                  {active && check}
                </button>
              );
            })}
            {visibleOptions.length === 0 && (
              <p className="px-3 py-2 text-xs leading-5 text-[var(--dim)]">现在没有待办或进行中的任务可选。</p>
            )}
            </div>
            <CappedGlassButton priority={100} material="tinted" ariaLabel={`完成依赖选择，已选 ${value.length} 个`}
              onClick={() => setOpen(false)}
              className="liquid-btn mt-2 min-h-11 w-full rounded-full bg-[rgb(28,52,148)] px-[17px] py-2 text-sm font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.35)]">
              完成（已选 {value.length} 个）
            </CappedGlassButton>
          </div>
        </>
      )}
    </div>
  );
}

const TaskBoard = function TaskBoard({
  members, tasks, defaultAssignee, assignRequest, onAssignHandled, creating, onCreate, onUpdate, onMove, onDelete, onClearDone, onUrgent, onReview, onGateToggle, onGateAdd, onSubmitReview,
}: {
  members: Member[]; tasks: Task[]; defaultAssignee: string;
  // Set when the status sheet switched a member to 工作中/思考中: prefill
  // 指派给, banner + glow on the form until submitted/dismissed.
  assignRequest: { key: string; name: string; statusLabel: string; nonce: number } | null;
  onAssignHandled: () => void;
  creating: boolean;
  onCreate: (v: TaskFormValue) => Promise<void>;
  onUpdate: (v: TaskFormValue & { id: number }) => Promise<void>;
  onMove: (id: number, status: TaskStatus) => void;
  onDelete: (id: number) => void;
  // Resolves to an error message, or null on success.
  onClearDone: () => Promise<string | null>;
  onUrgent: (id: number) => void;
  onReview: (id: number, decision: "approve" | "reject", reason: string) => Promise<string | null>;
  onGateToggle: (id: number, itemId: string, checked: boolean) => Promise<string | null>;
  onGateAdd: (id: number, label: string) => Promise<string | null>;
  onSubmitReview: (id: number, reviewer: "groq-oss" | "owner", decision: "approve" | "reject", note: string) => Promise<string | null>;
}) {
  const [title, setTitle] = useState("");
  const [detail, setDetail] = useState("");
  const [step, setStep] = useState("");
  const [stepCurrent, setStepCurrent] = useState("0");
  const [stepTotal, setStepTotal] = useState("0");
  const [assignee, setAssignee] = useState<string>(defaultAssignee);
  const [priority, setPriority] = useState<Priority>("normal");
  const [dependsOn, setDependsOn] = useState<number[]>([]);
  const [handoffNote, setHandoffNote] = useState("");
  const [rollbackNote, setRollbackNote] = useState("");
  const [requiresReview, setRequiresReview] = useState(false);
  const [isKey, setIsKey] = useState(false);
  const [checklistText, setChecklistText] = useState("");
  const [error, setError] = useState("");
  const [assigneeTouched, setAssigneeTouched] = useState(false);
  const effectiveAssignee = assigneeTouched ? assignee : defaultAssignee;
  // Status-sheet assign jump: prefill 指派给 with the tapped member and
  // glow the form. New tasks always land in 待办 (no 放入 selector).
  const [assignGlow, setAssignGlow] = useState(false);
  const assignNonceRef = useRef(0);
  useEffect(() => {
    if (!assignRequest || assignRequest.nonce === assignNonceRef.current) return;
    assignNonceRef.current = assignRequest.nonce;
    setAssignee(assignRequest.key);
    setAssigneeTouched(true);
    setAssignGlow(true);
    const t = window.setTimeout(() => setAssignGlow(false), 2600);
    return () => window.clearTimeout(t);
  }, [assignRequest]);
  // Board columns auto-collapse (user rule 2026-12-27, unified
  // 2026-12-28: every fold defaults to one): each column shows
  // only its first 1 card, with an expand/collapse control naming
  // the hidden count. Columns expand independently; default is
  // collapsed.
  const [expandedCols, setExpandedCols] = useState<Record<TaskStatus, boolean>>({
    todo: false, doing: false, done: false,
  });
  // 岗位指派说明默认隐藏（用户要求 2026-12-27）：长按「任务看板」
  // 标题行展开，再长按或点按收起；点按在收起状态下不展开。
  // 长按计时在手指移动（滚动）或 pointercancel 时取消，不误触
  // 滚动；标题行 select-none + 禁 contextmenu，不误触选字/长按菜单。
  const [guideOpen, setGuideOpen] = useState(false);
  // The acceptance-gate sheet lives at board level (not inside the
  // card): approving can move the card to 已完成 and remount it in
  // another column, which must not cut the sheet's exit animation.
  const [gateTaskId, setGateTaskId] = useState<number | null>(null);
  const gateTask = gateTaskId != null ? tasks.find((t) => t.id === gateTaskId) : undefined;
  const gatePresence = useModalPresence(gateTask ?? null, (t) => String(t.id));
  useCollapseOnExit(() => {
    setExpandedCols({ todo: false, doing: false, done: false });
    setGuideOpen(false);
    setConfirmingClearDone(false);
    setGateTaskId(null);
  });
  const guidePressRef = useRef<{ timer: number; x: number; y: number; longPressed: boolean; moved: boolean } | null>(null);
  useEffect(() => () => {
    if (guidePressRef.current) window.clearTimeout(guidePressRef.current.timer);
  }, []);
  const guidePointerDown = (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    if (guidePressRef.current) window.clearTimeout(guidePressRef.current.timer);
    const press = { timer: 0, x: e.clientX, y: e.clientY, longPressed: false, moved: false };
    press.timer = window.setTimeout(() => {
      press.longPressed = true;
      setGuideOpen((o) => !o);
    }, 500);
    guidePressRef.current = press;
  };
  const guidePointerMove = (e: ReactPointerEvent) => {
    const press = guidePressRef.current;
    if (!press || press.longPressed) return;
    if (Math.hypot(e.clientX - press.x, e.clientY - press.y) > 12) {
      press.moved = true;
      window.clearTimeout(press.timer);
    }
  };
  const guidePointerUp = () => {
    const press = guidePressRef.current;
    if (!press) return;
    window.clearTimeout(press.timer);
    guidePressRef.current = null;
    // 长按已切换过状态，松手不再当点按处理；短按只在展开时收起。
    if (!press.longPressed && !press.moved && guideOpen) setGuideOpen(false);
  };
  const guidePointerCancel = () => {
    const press = guidePressRef.current;
    if (!press) return;
    window.clearTimeout(press.timer);
    guidePressRef.current = null;
  };
  // 已完成列一键删除：二次确认后清空整列（与状态记录的一键删除同款）。
  const [confirmingClearDone, setConfirmingClearDone] = useState(false);
  const [clearingDone, setClearingDone] = useState(false);
  const [clearDoneError, setClearDoneError] = useState("");
  const handleClearDone = async () => {
    if (clearingDone) return;
    setClearingDone(true);
    setClearDoneError("");
    const error = await onClearDone();
    setClearingDone(false);
    if (error) setClearDoneError(error);
    else setConfirmingClearDone(false);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) { setError("先写任务标题，再加入看板。"); return; }
    const cur = Number(stepCurrent) || 0;
    const tot = Number(stepTotal) || 0;
    const effectiveKey = isKey;
    const checklist = checklistText.split("\n").map((l) => l.trim()).filter(Boolean)
      .slice(0, 30).map((label) => ({ label }));
    if (effectiveKey && checklist.length === 0) { setError("关键任务必须先写验收清单（每行一项），关卡前逐项勾选并复核。"); return; }
    setError("");
    try {
      await onCreate({ title: title.trim(), detail: detail.trim(), assigneeKey: effectiveAssignee || null, status: "todo", step: step.trim(), stepCurrent: cur, stepTotal: tot, priority, dependsOnTaskIds: dependsOn, rollbackNote: rollbackNote.trim(), handoffNote: handoffNote.trim(), requiresReview, isKey: effectiveKey, acceptanceChecklist: checklist });
    } catch {
      setError("加入失败，输入已保留，请看页面上方提示后重试。");
      return;
    }
    setTitle(""); setDetail(""); setStep(""); setStepCurrent("0"); setStepTotal("0");
    setPriority("normal"); setDependsOn([]); setHandoffNote(""); setRollbackNote(""); setRequiresReview(false);
    setIsKey(false); setChecklistText("");
    onAssignHandled();
  };

  const inputCls = "haze-input w-full rounded-[11px] px-[17px] py-3 text-sm outline-none placeholder:text-white/45";

  return (
    <section aria-label="任务看板" className="pt-6">
      <div
        className="flex touch-pan-y select-none items-center gap-[17px] [-webkit-touch-callout:none]"
        role="button" tabIndex={0} aria-expanded={guideOpen} aria-label="任务看板"
        onPointerDown={guidePointerDown} onPointerMove={guidePointerMove}
        onPointerUp={guidePointerUp} onPointerCancel={guidePointerCancel}
        onContextMenu={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setGuideOpen((o) => !o); }
        }}
      >
        <h2 className="font-display text-xl font-semibold">任务看板</h2>
        <span aria-hidden="true" className="h-px min-w-3 flex-1 bg-gradient-to-r from-[rgba(201,151,79,0.5)] via-[rgba(201,151,79,0.22)] to-transparent" />
        <LensBadge variant="haze" className="rounded-full px-3 py-1 text-xs tabular-nums">共 {tasks.length} 项</LensBadge>
      </div>

      <form
        id="task-assign-form" onSubmit={submit}
        className={`liquid-glass-dark relative mt-[17px] flex scroll-mt-[17px] flex-col gap-[17px] rounded-[18px] p-[17px] text-left ${assignGlow ? "assign-glow" : ""}`}
      >
        {assignRequest && (
          <div className="glass-pop flex items-center gap-3 rounded-[11px] border border-[rgba(222,178,110,0.45)] bg-[rgba(201,151,79,0.14)] px-[17px] py-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.20)]" role="status">
            <p className="min-w-0 flex-1 text-sm leading-5">
              正在为 <span className="font-semibold text-amber-100">{assignRequest.name}</span> 指派任务
              <span className="text-[var(--dim)]">（指派给已预填，加入看板后按真实执行切换状态）</span>
            </p>
            <button
              type="button" onClick={onAssignHandled} aria-label="关闭指派提示"
              className="liquid-glass icon-glass liquid-btn flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-base leading-none"
            >
              ×
            </button>
          </div>
        )}
        <div className="grid gap-[17px] sm:grid-cols-[1fr_220px]">
          <div>
            <label className="mb-2 block text-xs text-[var(--dim)]" htmlFor="task-title">任务标题 *</label>
            <GlassInput id="task-title" aria-label="任务标题" {...FIELDS.createTask.title} size="lg" clearable={false} value={title} onChange={(e) => setTitle(e.target.value)} className="w-full" />
          </div>
          <div>
            <span className="mb-2 block text-xs text-[var(--dim)]">指派给</span>
            <AssigneePicker
              id="task-assignee" value={effectiveAssignee} members={members} tasks={tasks}
              onChange={(v) => { setAssignee(v); setAssigneeTouched(true); }}
            />
          </div>
        </div>
        {guideOpen && (
          <p className="liquid-glass-dark glass-pop rounded-[11px] px-[17px] py-3 text-xs leading-5 text-[var(--dim)]">按岗位指派：统筹找 $un，方案找 DeepSeek，实现与中文长文找 Qwen（代码用 Qwen 3.8 27B、长文用 Qwen4-35B-A3B，同一任务可先后接力），审查与语音转写找 GPT-OSS（审查用 GPT-OSS 120B、转写用 Whisper），视觉找 GLM，数据找 Gemma；需要全体一起上就选「协同处理」，拿不准就选「智能派活」（六人平等，按当前最空闲分配：负载最低、空闲优先，平局轮转，手动待命/受阻不派）。加入看板后按优先级自动调用对应 AI 执行，结果写回卡片；待命/受阻的成员不会被调用。</p>
        )}
        <div className="flex items-center gap-[17px]">
          <span className="w-12 shrink-0 text-xs font-medium text-[var(--dim)]">优先级</span>
          <GlassTabs
            aria-label="任务优先级"
            size="lg"
            value={priority}
            onValueChange={(v) => setPriority(v)}
            highlightClassName={priority === "urgent" ? "bg-[rgb(217,84,8)]" : "bg-[rgb(28,52,148)]"}
            className="min-w-0 flex-1 border border-white/[0.12] bg-[rgba(24,30,36,0.92)] [&>*]:flex-1"
            options={PRIORITY_ORDER.map((p) => ({
              value: p,
              "aria-label": `优先级${PRIORITY[p].label}${priority === p ? "（当前）" : ""}`,
              label: (
                <span className="flex items-center gap-2" style={priority === p ? undefined : { color: PRIORITY[p].color }}>
                  <span aria-hidden="true" className="dot-glass h-2 w-2 shrink-0 rounded-full" style={{ ["--dot" as string]: PRIORITY[p].color }} />
                  {PRIORITY[p].label}
                </span>
              ),
            }))}
          />
        </div>
        <div
          className={`flex min-h-[104px] w-full items-center gap-[17px] rounded-[11px] border p-[17px] text-left sm:min-h-[92px] ${requiresReview ? "border-[rgba(147,178,216,0.45)] bg-[rgba(84,99,114,0.42)] shadow-[inset_0_1px_0_rgba(255,255,255,0.24),0_10px_24px_rgba(0,0,0,0.28)]" : "border-white/[0.12] bg-white/[0.045] shadow-[inset_0_1px_0_rgba(255,255,255,0.13)]"}`}
        >
          <span aria-hidden="true" className={`icon-glass icon-glass-clear flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-base ${requiresReview ? "liquid-deep-blue text-white" : "bg-white/10 text-[var(--dim)]"}`}>✓</span>
          <div className="min-w-0 flex-1 [&>div]:w-full [&>div]:justify-between [&>span>div]:w-full [&>span>div]:justify-between [&_label]:min-w-0 [&_label]:flex-1">
            <NamedGlassSwitch
              label="人工审核节点"
              description={requiresReview ? "已开启：通过审核才算完成" : "执行完先等你审核，通过才算完成"}
              color="rgb(40,66,138)"
              checked={requiresReview}
              onChange={setRequiresReview}
            />
          </div>
        </div>
        <div
          className={`flex min-h-[104px] w-full items-center gap-[17px] rounded-[11px] border p-[17px] text-left sm:min-h-[92px] ${isKey ? "border-[rgba(216,190,147,0.45)] bg-[rgba(96,94,86,0.40)] shadow-[inset_0_1px_0_rgba(255,255,255,0.24),0_10px_24px_rgba(0,0,0,0.28)]" : "border-white/[0.12] bg-white/[0.045] shadow-[inset_0_1px_0_rgba(255,255,255,0.13)]"}`}
        >
          <span aria-hidden="true" className={`icon-glass icon-glass-clear flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-base ${isKey ? "liquid-accent text-[var(--on-accent)]" : "bg-white/10 text-[var(--dim)]"}`}>⚑</span>
          <div className="min-w-0 flex-1 [&>div]:w-full [&>div]:justify-between [&>span>div]:w-full [&>span>div]:justify-between [&_label]:min-w-0 [&_label]:flex-1">
            <NamedGlassSwitch
              label="关键任务 · 验收门禁"
              description={isKey ? "已开启：清单全勾 + 复核通过才关卡" : "手动开启才标关键；不开直接由 GPT 复核"}
              color="rgb(178,140,84)"
              checked={isKey}
              onChange={setIsKey}
            />
          </div>
        </div>
        {isKey && (
          <div>
            <label className="mb-2 block text-xs text-[var(--dim)]" htmlFor="task-checklist">验收清单（每行一项，关卡前逐项勾选）</label>
            <textarea id="task-checklist" value={checklistText} rows={3} maxLength={4000}
              onChange={(e) => setChecklistText(e.target.value)}
              placeholder={"如：结果逐项对清单交代\n数据来源可核对\n无未记录冒充已记录"}
              className={`${inputCls} resize-y`} />
          </div>
        )}
        <div>
          <label className="mb-2 block text-xs text-[var(--dim)]" htmlFor="task-depends">依赖任务（可选，可多选，全部完成后再执行）</label>
          <DependencyPicker id="task-depends" value={dependsOn} options={tasks} onChange={setDependsOn} />
        </div>
        <div className="grid gap-[17px] sm:grid-cols-2">
          <div>
            <label className="mb-2 block text-xs text-[var(--dim)]" htmlFor="task-handoff">交接包（可选）</label>
            <textarea id="task-handoff" {...FIELDS.createTask.handoffNote} value={handoffNote} rows={2}
              onChange={(e) => setHandoffNote(e.target.value)}
              placeholder="目标 / 已完成 / 待办 / 风险"
              className={`${inputCls} resize-y`} />
          </div>
          <div>
            <label className="mb-2 block text-xs text-[var(--dim)]" htmlFor="task-rollback">回滚点（可选）</label>
            <textarea id="task-rollback" {...FIELDS.createTask.rollbackNote} value={rollbackNote} rows={2}
              onChange={(e) => setRollbackNote(e.target.value)}
              placeholder="出问题时如何恢复到安全状态"
              className={`${inputCls} resize-y`} />
          </div>
        </div>
        <div>
          <label className="mb-2 block text-xs text-[var(--dim)]" htmlFor="task-detail">备注（可选）</label>
          <GlassInput glassPriority={80} id="task-detail" aria-label="备注（可选）" {...FIELDS.createTask.detail} size="lg" clearable={false} value={detail} onChange={(e) => setDetail(e.target.value)} placeholder="补充背景、验收标准…" className="w-full" />
        </div>
        {/* Step-progress row deleted from display (user 2027-01-01):
            only status + task name show; backend step records stay. */}
        {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
        <GlassButton
          type="submit"
          size="lg"
          material="tinted"
          disabled={creating}
          className="w-full self-start bg-[rgb(28,52,148)] text-white sm:w-auto sm:!px-8"
        >
          {creating ? "加入中…" : "加入看板"}
        </GlassButton>
      </form>

      <div className="mt-[17px] grid gap-[17px] text-left md:grid-cols-3">
        {COLUMNS.map((col) => {
          const colTasks = tasks.filter((t) => t.status === col.key);
          const expanded = expandedCols[col.key];
          // 三列折叠时都只露 1 张（统一折叠规则 2026-12-28）。
          const collapsedLimit = 1;
          const visibleTasks = expanded ? colTasks : colTasks.slice(0, collapsedLimit);
          const hiddenCount = colTasks.length - visibleTasks.length;
          return (
            <div key={col.key} data-fold-anchor="" className={`board-column board-column-${col.key} ${col.key === "done" ? "stable-panel " : ""}relative rounded-[18px] p-[17px]`}>
              <div aria-hidden="true" className="mb-[17px] h-[3px] rounded-full" style={{ background: `linear-gradient(90deg, ${col.key === "todo" ? "rgba(168,85,247,0.55)" : col.key === "doing" ? "rgba(249,115,22,0.55)" : "rgba(34,197,94,0.55)"}, rgba(255,255,255,0.10) 42%, transparent 78%)` }} />
              <h3 className="font-display flex flex-wrap items-center justify-between gap-x-2 gap-y-2 text-base font-semibold">
                <span className="flex shrink-0 items-center gap-2 whitespace-nowrap">
                  <span aria-hidden="true" className="dot-glass h-3 w-3 shrink-0 rounded-full" style={{ ["--dot" as string]: col.key === "todo" ? "#a855f7" : col.key === "doing" ? "#f97316" : "#22c55e" }} />
                  <span className="leading-none">{col.label}</span>
                </span>
                <span className="flex shrink-0 items-center gap-2">
                  <LensBadge stable={col.key === "done"} variant="haze" className="rounded-full px-3 py-1 text-xs font-normal tabular-nums">{colTasks.length} 项</LensBadge>
                  {col.key === "done" && !confirmingClearDone && (
                    <CappedGlassButton
                      stable
                      material="tinted"
                      disabled={colTasks.length === 0}
                      ariaLabel="一键删除全部已完成任务"
                      onClick={() => setConfirmingClearDone(true)}
                      className="liquid-btn flex min-h-11 shrink-0 items-center rounded-full border border-red-200/35 bg-[rgba(127,29,29,0.55)] px-3 text-xs font-medium text-red-100 disabled:opacity-45"
                    >
                      <span className="flex items-center gap-2">
                        <svg viewBox="0 0 24 24" aria-hidden="true" className="h-3.5 w-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M3 6h18" /><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" /><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" /><path d="M10 11v6" /><path d="M14 11v6" />
                        </svg>
                        一键删除
                      </span>
                    </CappedGlassButton>
                  )}
                </span>
              </h3>
              {col.key === "done" && confirmingClearDone && (
                <div className="glass-pop mt-[17px] flex flex-wrap items-center gap-2 rounded-[11px] border border-red-200/40 bg-red-500/[0.16] px-[17px] py-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.18)]" role="alert">
                  <p className="min-w-0 flex-1 text-sm text-red-100">确定清空全部已完成任务？删除后无法恢复。{clearDoneError && <span className="block text-red-200">{clearDoneError}</span>}</p>
                  <GlassButton
                    stable
                    type="button" size="md" material="tinted"
                    disabled={clearingDone}
                    onClick={handleClearDone}
                    className="shrink-0 bg-[rgb(190,40,40)] font-medium text-white"
                  >
                    {clearingDone ? "删除中…" : "确认清空"}
                  </GlassButton>
                  <GlassButton
                    stable
                    type="button" size="md"
                    disabled={clearingDone}
                    onClick={() => { setConfirmingClearDone(false); setClearDoneError(""); }}
                    className="shrink-0"
                  >
                    取消
                  </GlassButton>
                </div>
              )}
              <div className="mt-[17px]">
                {colTasks.length === 0 && <p className="haze-empty rounded-[11px] px-[17px] py-8 text-center text-sm">暂无任务</p>}
                <FoldScrollArea expanded={expanded} label={`${col.label}列任务，展开时最多同时显示 2 张，区域内滑动查看其余`} className="space-y-[17px]">
                {visibleTasks.map((t) => (
                  <TaskCard key={t.id} stable={col.key === "done"} task={t} members={members} allTasks={tasks} onUpdate={onUpdate} onMove={onMove} onDelete={onDelete} onUrgent={onUrgent} onReview={onReview} onOpenGate={setGateTaskId} />
                ))}
                </FoldScrollArea>
                {colTasks.length > collapsedLimit && (
                  <LensFoldButton
                    stable={col.key === "done"}
                    open={expanded}
                    onClick={() => setExpandedCols((prev) => ({ ...prev, [col.key]: !prev[col.key] }))}
                    label={expanded ? "收起" : `展开其余 ${hiddenCount} 项`}
                    aria={expanded
                      ? `收起${col.label}列，只显示前${collapsedLimit}项`
                      : `展开${col.label}列其余 ${hiddenCount} 项`}
                    className="mt-[17px]"
                  />
                )}
              </div>
            </div>
          );
        })}
      </div>

      {gatePresence.rendered && (
        <GateModal
          key={gatePresence.session}
          task={gatePresence.rendered}
          closing={gatePresence.closing}
          onClose={() => setGateTaskId(null)}
          onGateToggle={onGateToggle}
          onGateAdd={onGateAdd}
          onSubmitReview={onSubmitReview}
        />
      )}
    </section>
  );
};

// Acceptance-gate sheet （地基一）: checklist toggling + independent
// review in one liquid-glass popup, same sheet precedent as the
// status-switch / move-reason sheets. Reviewer is GPT seat or the
// owner only; reject requires a note and sends the card back to
// 进行中 with the checklist kept.
function GateModal({ task, closing = false, onClose, onGateToggle, onGateAdd, onSubmitReview }: {
  task: Task;
  closing?: boolean;
  onClose: () => void;
  onGateToggle: (id: number, itemId: string, checked: boolean) => Promise<string | null>;
  onGateAdd: (id: number, label: string) => Promise<string | null>;
  onSubmitReview: (id: number, reviewer: "groq-oss" | "owner", decision: "approve" | "reject", note: string) => Promise<string | null>;
}) {
  const [reviewer, setReviewer] = useState<"groq-oss" | "owner">("groq-oss");
  const [note, setNote] = useState("");
  const [newItem, setNewItem] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  useLayoutEffect(() => {
    if (closing) return;
    const scrollY = window.scrollY;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
      if (window.scrollY !== scrollY) window.scrollTo(0, scrollY);
    };
  }, [closing]);
  const checked = task.acceptanceChecklist.filter((i) => i.checked).length;
  const total = task.acceptanceChecklist.length;
  const inputCls = "haze-input w-full rounded-[11px] px-[17px] py-3 text-sm outline-none placeholder:text-white/45";
  const run = async (key: string, fn: () => Promise<string | null>) => {
    if (busy) return;
    setBusy(key); setError("");
    const err = await fn();
    setBusy("");
    if (err) setError(err);
    return err;
  };
  return (
    <div className={`fixed inset-0 z-50 flex items-end justify-center px-3 pt-3 pb-safe sm:items-center sm:px-[17px] ${closing ? "pointer-events-none" : ""}`}
      role="dialog" aria-modal="true" aria-hidden={closing || undefined} aria-label={`验收与复核：${task.title}`}>
      <button type="button" aria-label="关闭验收弹窗" className={`${closing ? "backdrop-out" : "backdrop-in"} absolute inset-0 bg-black/70 backdrop-blur-[2px]`} onClick={onClose} />
      <div data-glass-host="" className={`${closing ? "sheet-out" : "sheet-pop"} liquid-glass-strong relative flex max-h-full min-h-0 w-full max-w-lg flex-col overflow-hidden rounded-[18px]`}>
        <GlassSurfaceLayer priority={100} kind="modal" />
        <div className="min-h-0 overflow-y-auto p-[17px] sm:p-6">
        <div className="modal-head flex items-start gap-3">
          <span aria-hidden="true" className="icon-glass liquid-accent flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-base text-[var(--on-accent)]">⚑</span>
          <div className="min-w-0 flex-1">
            <h2 className="font-display break-words text-lg font-semibold leading-7">{task.isKey ? "验收门禁" : "GPT 复核"}</h2>
            <p className="break-words text-xs leading-5 text-[var(--dim)] [overflow-wrap:anywhere]">{task.title}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="关闭"
            className="liquid-glass icon-glass liquid-btn flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-lg leading-none">×</button>
        </div>

        {task.isKey && (<>
        <p className="mt-3 text-sm font-semibold">验收清单 {checked}/{total}</p>
        {total === 0 && <p className="mt-2 text-xs leading-5 text-red-200">尚未设验收清单，先在下方补条目。</p>}
        <ul className="mt-2 space-y-2">
          {task.acceptanceChecklist.map((item) => (
            <li key={item.id}>
              <button type="button" disabled={busy !== ""}
                aria-pressed={item.checked}
                aria-label={`${item.checked ? "取消勾选" : "勾选"}验收条目：${item.label}`}
                onClick={() => void run(`item-${item.id}`, () => onGateToggle(task.id, item.id, !item.checked))}
                className={`liquid-btn flex min-h-11 w-full items-start gap-3 rounded-[11px] border px-3 py-3 text-left text-sm leading-5 disabled:opacity-60 ${item.checked ? "border-amber-200/50 bg-amber-500/[0.18]" : "border-white/[0.12] bg-white/[0.045] hover:bg-white/[0.07]"}`}>
                <span aria-hidden="true" className={`icon-glass mt-0.5 flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[5px] text-[11px] ${item.checked ? "liquid-accent font-bold text-[var(--on-accent)]" : "border border-white/25 bg-black/30 text-transparent"}`}>✓</span>
                <span className="min-w-0 flex-1 break-words [overflow-wrap:anywhere]">
                  {item.label}
                  {item.checked && item.checkedBy && <span className="block text-xs text-[var(--dim)]">{item.checkedBy}已勾选</span>}
                </span>
              </button>
            </li>
          ))}
        </ul>
        <div className="mt-3 flex gap-2">
          <label className="sr-only" htmlFor={`gate-new-item-${task.id}`}>新增验收条目</label>
          <GlassInput glassPriority={100} id={`gate-new-item-${task.id}`} value={newItem} maxLength={160}
            onChange={(e) => setNewItem(e.target.value)} placeholder="补一条验收条目"
            size="lg" clearable={false} className="min-w-0 flex-1" />
          <GlassButton glassPriority={100} type="button" size="lg" disabled={busy !== "" || !newItem.trim()}
            aria-label="新增验收条目"
            onClick={() => {
              void (async () => {
                const err = await run("add", () => onGateAdd(task.id, newItem.trim()));
                if (!err) setNewItem("");
              })();
            }}
            className="shrink-0">新增</GlassButton>
        </div>
        </>)}

        <div className={`${task.isKey ? "mt-[17px] border-t border-white/[0.08] pt-[17px]" : "mt-3"}`}>
          <p className="text-sm font-semibold">{task.isKey ? "独立复核" : "直接复核（未标关键，不走门禁清单）"}
            {task.gateReviewStatus === "approved" && <span className="ml-2 text-xs font-medium text-emerald-200">已通过{task.gateReviewer ? ` · ${task.gateReviewer}` : ""}</span>}
            {task.gateReviewStatus === "rejected" && <span className="ml-2 text-xs font-medium text-red-200">已退回 {task.gateRejectCount} 次{task.gateRejectCount >= 3 ? " · 高危" : ""}</span>}
          </p>
          <GlassTabs glassPriority={100}
            aria-label="复核人"
            size="lg"
            value={reviewer}
            onValueChange={(v) => setReviewer(v)}
            highlightClassName="bg-[rgb(28,52,148)]"
            className="mt-3 w-full border border-white/[0.12] bg-[rgba(24,30,36,0.92)] [&>*]:flex-1"
            options={([["groq-oss", "GPT 席复核"], ["owner", "主人复核"]] as const).map(([key, label]) => ({
              value: key,
              "aria-label": `复核人：${label}${reviewer === key ? "（当前）" : ""}`,
              label,
            }))}
          />
          <label className="sr-only" htmlFor={`gate-note-${task.id}`}>复核说明</label>
          <textarea id={`gate-note-${task.id}`} value={note} rows={2} maxLength={500}
            onChange={(e) => setNote(e.target.value)}
            placeholder="复核说明（退回必填，会带给执行者返工）"
            className={`${inputCls} mt-3 resize-y`} />
          {task.gateMissing.length > 0 && (
            <p className="mt-2 text-xs leading-5 text-amber-100/85">还缺：{task.gateMissing.join("；")}</p>
          )}
          {error && <p role="alert" className="mt-2 text-sm text-red-300">{error}</p>}
          <div className="mt-3 flex gap-2">
            <GlassButton glassPriority={100} type="button" size="lg" material="tinted" disabled={busy !== ""}
              aria-label={`复核通过「${task.title}」`}
              onClick={() => {
                void (async () => {
                  const err = await run("approve", () => onSubmitReview(task.id, reviewer, "approve", note.trim()));
                  if (!err) onClose();
                })();
              }}
              className="min-w-0 flex-1 bg-[rgb(16,122,87)] font-semibold text-white">
              {busy === "approve" ? "提交中…" : "✓ 复核通过"}
            </GlassButton>
            <GlassButton glassPriority={100} type="button" size="lg" material="tinted" disabled={busy !== ""}
              aria-label={`复核退回「${task.title}」返工`}
              onClick={() => {
                void (async () => {
                  if (!note.trim()) { setError("复核退回必须填写说明。"); return; }
                  const err = await run("reject", () => onSubmitReview(task.id, reviewer, "reject", note.trim()));
                  if (!err) onClose();
                })();
              }}
              className="min-w-0 flex-1 bg-[rgb(150,45,45)] font-medium text-red-50">
              {busy === "reject" ? "退回中…" : "退回返工"}
            </GlassButton>
          </div>
        </div>
        </div>
      </div>
    </div>
  );
}

const TaskCard = function TaskCard({
  task, members, allTasks, onUpdate, onMove, onDelete, onUrgent, onReview, onOpenGate, stable = false,
}: {
  task: Task; members: Member[]; allTasks: Task[]; stable?: boolean;
  onUpdate: (v: TaskFormValue & { id: number }) => Promise<void>;
  onMove: (id: number, status: TaskStatus) => void;
  onDelete: (id: number) => void;
  onUrgent: (id: number) => void;
  onReview: (id: number, decision: "approve" | "reject", reason: string) => Promise<string | null>;
  onOpenGate: (id: number) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [title, setTitle] = useState(task.title);
  const [detail, setDetail] = useState(task.detail);
  const [step, setStep] = useState(task.step);
  const [stepCurrent, setStepCurrent] = useState(String(task.stepCurrent));
  const [stepTotal, setStepTotal] = useState(String(task.stepTotal));
  const [assignee, setAssignee] = useState(
    task.assigneeKey === "all" || task.assigneeKey === "auto" || (task.assigneeKey && members.some((m) => m.key === task.assigneeKey)) ? task.assigneeKey : "auto",
  );
  const [priority, setPriority] = useState<Priority>(task.priority);
  const [dependsOn, setDependsOn] = useState<number[]>(task.dependsOnTaskIds);
  const [handoffNote, setHandoffNote] = useState(task.handoffNote);
  const [rollbackNote, setRollbackNote] = useState(task.rollbackNote);
  const [requiresReview, setRequiresReview] = useState(task.requiresReview);
  const [isKey, setIsKey] = useState(task.isKey);
  const [checklistText, setChecklistText] = useState(
    task.acceptanceChecklist.map((i) => i.label).join("\n"));
  // Unified fold rule: card sub-lists default to one item.
  const [checklistExpanded, setChecklistExpanded] = useState(false);
  const [depsExpanded, setDepsExpanded] = useState(false);
  const [toolCallsExpanded, setToolCallsExpanded] = useState(false);
  useCollapseOnExit(() => {
    setChecklistExpanded(false);
    setDepsExpanded(false);
    setToolCallsExpanded(false);
    setConfirmDelete(false);
  });
  const [rejecting, setRejecting] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewError, setReviewError] = useState("");
  const [error, setError] = useState("");
  const assigneeMember = members.find((m) => m.key === task.assigneeKey);
  const inputCls = "haze-input w-full rounded-[11px] px-3 py-2 text-sm outline-none placeholder:text-white/45";
  // Bottom actions: fixed 44px capsule height (never stretched
  // tall by the row), equal width, label centred as one group —
  // user 2027-01-01 phone screenshot had tall ellipses with the
  // arrow badge on the rim. Face is .task-action-btn (theme.css),
  // same dark translucent family as the card, scroll-stable.
  const btnCls = "task-action-btn liquid-btn flex h-11 min-w-0 flex-1 basis-0 items-center justify-center gap-1 whitespace-nowrap rounded-full px-1 text-[13px] leading-none";

  if (editing) {
    return (
      <form
        className="liquid-glass-strong rounded-[11px] p-[17px] text-left" style={{ borderColor: "rgba(217,144,63,0.55)" }}
        onSubmit={async (e: FormEvent) => {
          e.preventDefault();
          if (!title.trim()) { setError("任务标题不能为空。"); return; }
          const cur = Number(stepCurrent) || 0;
          const tot = Number(stepTotal) || 0;
          try {
            const effectiveKey = isKey;
            const checklist = checklistText.split("\n").map((l) => l.trim()).filter(Boolean)
              .slice(0, 30).map((label) => ({ label }));
            if (effectiveKey && checklist.length === 0) { setError("关键任务必须有验收清单（每行一项）。"); return; }
            await onUpdate({ id: task.id, title: title.trim(), detail: detail.trim(), assigneeKey: assignee || null, status: task.status, step: step.trim(), stepCurrent: cur, stepTotal: tot, priority, dependsOnTaskIds: dependsOn, rollbackNote: rollbackNote.trim(), handoffNote: handoffNote.trim(), requiresReview, isKey: effectiveKey, acceptanceChecklist: checklist });
          } catch {
            setError("保存失败，输入已保留，请看页面上方提示后重试。");
            return;
          }
          setEditing(false);
        }}
      >
        <label className="sr-only" htmlFor={`edit-title-${task.id}`}>任务标题</label>
        <input id={`edit-title-${task.id}`} {...FIELDS.updateTask.title} value={title} onChange={(e) => setTitle(e.target.value)} className={inputCls} />
        <label className="sr-only" htmlFor={`edit-detail-${task.id}`}>备注</label>
        <input id={`edit-detail-${task.id}`} {...FIELDS.updateTask.detail} value={detail} onChange={(e) => setDetail(e.target.value)} placeholder="备注（可选）" className={`${inputCls} mt-2`} />
        <div className="mt-2">
          <AssigneePicker id={`edit-assignee-${task.id}`} value={assignee} members={members} tasks={allTasks} onChange={setAssignee} />
        </div>
        {/* Step-progress row deleted from display (user 2027-01-01);
            existing backend values are preserved on save. */}
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="text-[11px] text-[var(--dim)]">优先级</span>
          {PRIORITY_ORDER.map((p) => (
            <button key={p} type="button" aria-pressed={priority === p}
              aria-label={`优先级${PRIORITY[p].label}${priority === p ? "（当前）" : ""}`}
              onClick={() => setPriority(p)}
              className={`liquid-btn inline-flex hit-expand-y min-h-8 items-center gap-2 rounded-full px-3 py-1 text-[11px] ${priority === p ? `${PRIORITY[p].selectedCls} font-semibold text-white` : "liquid-glass opacity-75 hover:opacity-90"}`}
              style={priority === p ? undefined : { color: PRIORITY[p].color }}>
              <span aria-hidden="true" className="dot-glass h-1.5 w-1.5 shrink-0 rounded-full" style={{ ["--dot" as string]: PRIORITY[p].color }} />
              {PRIORITY[p].label}
            </button>
          ))}
          <button type="button" aria-pressed={requiresReview}
            aria-label={`人工审核节点${requiresReview ? "已开启" : "已关闭，点击开启"}`}
            onClick={() => setRequiresReview(!requiresReview)}
            className={`liquid-btn ml-auto hit-expand-y min-h-8 rounded-full px-3 py-1 text-[11px] ${requiresReview ? "liquid-deep-blue font-semibold text-white" : "liquid-glass text-[var(--text)]/80"}`}>
            {requiresReview ? "✓ 人工审核" : "人工审核"}
          </button>
          <button type="button" aria-pressed={isKey}
            aria-label={`关键任务验收门禁${isKey ? "已开启" : "已关闭，点击开启；不开启则直接由 GPT 复核"}`}
            onClick={() => setIsKey(!isKey)}
            className={`liquid-btn hit-expand-y min-h-8 rounded-full px-3 py-1 text-[11px] ${isKey ? "liquid-accent font-semibold text-[var(--on-accent)]" : "liquid-glass text-[var(--text)]/80"}`}>
            {isKey ? "⚑ 关键任务" : "关键任务"}
          </button>
        </div>
        {isKey && (
          <div className="mt-2">
            <label className="mb-1 block text-[11px] text-[var(--dim)]" htmlFor={`edit-checklist-${task.id}`}>验收清单（每行一项；改清单会重置复核）</label>
            <textarea id={`edit-checklist-${task.id}`} value={checklistText} rows={3} maxLength={4000}
              onChange={(e) => setChecklistText(e.target.value)} className={`${inputCls} resize-y`} />
          </div>
        )}
        <label className="mb-1 mt-2 block text-[11px] text-[var(--dim)]" htmlFor={`edit-depends-${task.id}`}>依赖任务（可多选，全部完成后再执行）</label>
        <DependencyPicker id={`edit-depends-${task.id}`} value={dependsOn} options={allTasks.filter((t) => t.id !== task.id)} onChange={setDependsOn} />
        <label className="mb-1 mt-2 block text-[11px] text-[var(--dim)]" htmlFor={`edit-handoff-${task.id}`}>交接包（目标 / 已完成 / 待办 / 风险）</label>
        <textarea id={`edit-handoff-${task.id}`} {...FIELDS.updateTask.handoffNote} value={handoffNote} rows={2}
          onChange={(e) => setHandoffNote(e.target.value)} placeholder="目标 / 已完成 / 待办 / 风险"
          className={`${inputCls} resize-y`} />
        <label className="mb-1 mt-2 block text-[11px] text-[var(--dim)]" htmlFor={`edit-rollback-${task.id}`}>回滚点</label>
        <textarea id={`edit-rollback-${task.id}`} {...FIELDS.updateTask.rollbackNote} value={rollbackNote} rows={2}
          onChange={(e) => setRollbackNote(e.target.value)} placeholder="出问题时如何恢复到安全状态"
          className={`${inputCls} resize-y`} />
        {error && <p role="alert" className="mt-2 text-xs text-red-300">{error}</p>}
        <div className="mt-3 flex gap-2">
          <CappedGlassButton stable={stable} type="submit" material="tinted" className="liquid-btn min-h-11 rounded-full bg-[rgb(201,151,79)] px-[17px] py-2 text-xs font-medium text-[var(--on-accent)] shadow-[inset_0_1px_0_rgba(255,255,255,0.35)]">保存</CappedGlassButton>
          <CappedGlassButton stable={stable} className={btnCls} onClick={() => { setEditing(false); setTitle(task.title); setDetail(task.detail); setStep(task.step); setStepCurrent(String(task.stepCurrent)); setStepTotal(String(task.stepTotal)); setAssignee(task.assigneeKey === "all" || task.assigneeKey === "auto" || (task.assigneeKey && members.some((m) => m.key === task.assigneeKey)) ? task.assigneeKey : "auto"); setPriority(task.priority); setDependsOn(task.dependsOnTaskIds); setHandoffNote(task.handoffNote); setRollbackNote(task.rollbackNote); setRequiresReview(task.requiresReview); setIsKey(task.isKey); setChecklistText(task.acceptanceChecklist.map((i) => i.label).join("\n")); }}>取消</CappedGlassButton>
        </div>
      </form>
    );
  }

  return (
    <article data-fold-anchor="" className="board-card relative rounded-[14px] px-[17px] py-[17px] text-left">
      <p className="min-w-0 break-words text-[17px] font-semibold leading-7 tracking-[0.01em] text-[var(--text)] [overflow-wrap:anywhere]">
        {task.title}
      </p>
      {task.detail && <p className="mt-2 break-words text-[13px] leading-6 text-[var(--dim)] [overflow-wrap:anywhere]">{task.detail}</p>}
      <p className="mt-3 flex flex-wrap items-center gap-x-2.5 gap-y-2 text-xs leading-5">
        <span
          className="inline-flex items-center gap-1.5 font-medium"
          style={{ color: EXECUTION[task.executionState].color }}
        >
          <span aria-hidden="true" className={`dot-glass h-2 w-2 shrink-0 rounded-full ${task.executionState === "running" ? "pin-working" : ""}`} style={{ ["--dot" as string]: EXECUTION[task.executionState].color }} />
          {EXECUTION[task.executionState].label}
        </span>
        {task.claimedAt && (
          <span className="text-[var(--dim)]">
            {new Date(task.claimedAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })} 领取
          </span>
        )}
        {task.executionState === "failed" && <span className="text-[var(--dim)]">编辑任务可重新发出</span>}
        {task.executionState === "paused" && <span className="text-[var(--dim)]">移到进行中重新发出</span>}
        <span className="inline-flex items-center gap-1.5 font-medium" style={{ color: PRIORITY[task.priority].color }}>
          <span aria-hidden="true" className="dot-glass h-1.5 w-1.5 shrink-0 rounded-full" style={{ ["--dot" as string]: PRIORITY[task.priority].color }} />
          {PRIORITY[task.priority].label}
        </span>
        {task.requiresReview && task.executionState !== "review" && (
          <span className="rounded-full border border-blue-200/35 bg-blue-400/[0.14] px-2.5 py-1 font-medium text-blue-100">需人工审核</span>
        )}
        {task.isKey && (() => {
          const total = task.acceptanceChecklist.length;
          const checked = task.acceptanceChecklist.filter((i) => i.checked).length;
          const passed = task.gateMissing.length === 0;
          const label = task.status === "done" || passed
            ? "⚑ 关键 · 已通过"
            : task.gateReviewStatus === "rejected"
              ? `⚑ 关键 · ${task.gateRejectCount >= 3 ? "高危 · " : ""}已退回 ${task.gateRejectCount} 次`
              : total === 0 || checked < total
                ? `⚑ 关键 · 待验收 ${checked}/${total}`
                : "⚑ 关键 · 待复核";
          const cls = task.status === "done" || passed
            ? "border-emerald-200/45 bg-emerald-500/[0.20] text-emerald-50"
            : task.gateReviewStatus === "rejected"
              ? task.gateRejectCount >= 3
                ? "border-red-200/60 bg-red-500/[0.32] font-semibold text-red-50"
                : "border-red-200/45 bg-red-500/[0.20] text-red-50"
              : "border-slate-200/35 bg-slate-300/[0.14] text-slate-100";
          return (
            <span className={`rounded-full border px-2.5 py-1 font-medium ${cls}`}>{label}</span>
          );
        })()}
        {task.dependencies.length > 0 && (
          <span className="liquid-glass rounded-full px-2.5 py-1 text-[var(--dim)]">
            {task.dependsOnDone
              ? `依赖已全部完成（${task.dependencies.length} 个）`
              : `等待依赖 ${task.dependencies.filter((d) => d.done).length}/${task.dependencies.length} 已完成`}
          </span>
        )}
        {task.dependencies.length > 0 && (
          <span className="liquid-glass rounded-full px-2.5 py-1 text-[var(--dim)]">
            第 {task.parallelLevel} 层 · 同层可并行
          </span>
        )}
      </p>
      {task.isKey && (
        <div className="liquid-glass-dark relative mt-3 rounded-[12px] px-3.5 py-3">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] font-medium leading-6 text-slate-100/90">
            验收清单 {task.acceptanceChecklist.filter((i) => i.checked).length}/{task.acceptanceChecklist.length}
            {task.gateReviewStatus === "approved" && <span className="text-emerald-200">· 复核已通过{task.gateReviewer ? `（${task.gateReviewer}）` : ""}</span>}
            {task.gateReviewStatus === "rejected" && <span className="text-red-200">· 已退回 {task.gateRejectCount} 次{task.gateRejectCount >= 3 ? " · 高危" : ""}</span>}
          </p>
          {task.acceptanceChecklist.length === 0 ? (
            <p className="mt-2.5 text-[13px] leading-6 text-red-200">尚未设验收清单，关卡前必须补齐。</p>
          ) : (
            <FoldScrollArea expanded={checklistExpanded} label="验收清单，展开时最多同时显示 2 项，区域内滑动查看其余" className="mt-2">
            <ul className="space-y-2">
              {(checklistExpanded ? task.acceptanceChecklist : task.acceptanceChecklist.slice(0, 1)).map((item) => (
                <li key={item.id} className="flex items-start gap-2.5 text-[13px] leading-6">
                  <span aria-hidden="true" className={`icon-glass mt-0.5 flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[5px] text-[10px] ${item.checked ? "liquid-accent font-bold text-[var(--on-accent)]" : "border border-white/25 bg-black/30 text-transparent"}`}>✓</span>
                  <span className={`min-w-0 break-words [overflow-wrap:anywhere] ${item.checked ? "text-[var(--text)]/90" : "text-[var(--dim)]"}`}>
                    {item.label}
                    {item.checked && item.checkedBy && <span className="text-[var(--dim)]"> · {item.checkedBy}已勾选</span>}
                  </span>
                </li>
              ))}
            </ul>
            </FoldScrollArea>
          )}
          {task.acceptanceChecklist.length > 1 && (
            <FoldToggle
              open={checklistExpanded}
              onClick={() => setChecklistExpanded(!checklistExpanded)}
              label={checklistExpanded ? "收起" : `展开其余 ${task.acceptanceChecklist.length - 1} 项`}
              aria={checklistExpanded ? `收起「${task.title}」验收清单，只显示第 1 项` : `展开「${task.title}」验收清单其余 ${task.acceptanceChecklist.length - 1} 项`}
            />
          )}
          {task.gateReviewNote && (
            <p className="mt-2 break-words text-xs leading-5 text-[var(--text)]/85 [overflow-wrap:anywhere]">
              <span className="font-medium text-slate-100/90">复核说明</span> {task.gateReviewNote}
              {task.gateReviewer && <span className="text-[var(--dim)]"> · {task.gateReviewer}</span>}
            </p>
          )}
          {task.gateMissing.length > 0 && task.status !== "done" && (
            <p className="mt-2.5 text-[13px] leading-6 text-slate-200/85">还缺：{task.gateMissing.join("；")}</p>
          )}
          {task.status !== "done" && (
            <CappedGlassButton stable={stable} onClick={() => onOpenGate(task.id)} material="tinted"
              ariaLabel={`验收与复核「${task.title}」`}
              className="liquid-btn mt-3 min-h-11 w-full rounded-full bg-[rgb(201,151,79)] px-[17px] py-2 text-sm font-semibold text-[var(--on-accent)] shadow-[inset_0_1px_0_rgba(255,255,255,0.35)]">
              验收 / 复核
            </CappedGlassButton>
          )}
        </div>
      )}
      {!task.isKey && task.status !== "done" && (
        <div className="liquid-glass-dark relative mt-3 rounded-[12px] px-3.5 py-3">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] font-medium leading-6 text-slate-100/90">
            GPT 复核
            {task.gateReviewStatus === "approved" && <span className="text-emerald-200">· 已通过{task.gateReviewer ? `（${task.gateReviewer}）` : ""}</span>}
            {task.gateReviewStatus === "rejected" && <span className="text-red-200">· 已退回 {task.gateRejectCount} 次</span>}
          </p>
          {task.gateReviewNote && (
            <p className="mt-2 break-words text-[13px] leading-6 text-[var(--text)]/85 [overflow-wrap:anywhere]">
              <span className="font-medium text-slate-100/90">复核说明</span> {task.gateReviewNote}
              {task.gateReviewer && <span className="text-[var(--dim)]"> · {task.gateReviewer}</span>}
            </p>
          )}
          <CappedGlassButton stable={stable} onClick={() => onOpenGate(task.id)}
            ariaLabel={`GPT 复核「${task.title}」`}
            className="liquid-glass liquid-btn mt-3 min-h-11 w-full rounded-full px-[17px] py-2 text-sm font-medium">
            GPT 复核
          </CappedGlassButton>
        </div>
      )}
      {(task.dependencies.length > 0 || task.handoffNote || task.rollbackNote) && (
        <div className="liquid-glass-dark relative mt-3 rounded-[12px] px-3.5 py-3">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] font-medium leading-6 text-slate-100/90">
            依赖与交接包
            {task.dependencies.length > 0 && (
              <span className="text-[var(--dim)]">
                {task.dependencies.filter((d) => d.done).length}/{task.dependencies.length} 已完成 · 第 {task.parallelLevel} 层
              </span>
            )}
          </p>
          {task.dependencies.length > 0 && (
            <FoldScrollArea expanded={depsExpanded} label="依赖列表，展开时最多同时显示 2 个，区域内滑动查看其余" className="mt-2">
            <ul className="space-y-2">
              {(depsExpanded ? task.dependencies : task.dependencies.slice(0, 1)).map((d) => (
                <li key={d.id} className="flex items-start gap-2.5 text-[13px] leading-6">
                  <span aria-hidden="true" className={`icon-glass mt-0.5 flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[5px] text-[10px] ${d.done ? "liquid-deep-blue font-bold text-white" : "border border-white/25 bg-black/30 text-transparent"}`}>✓</span>
                  <span className={`min-w-0 break-words [overflow-wrap:anywhere] ${d.done ? "text-[var(--text)]/90" : "text-[var(--dim)]"}`}>
                    {d.title}
                    <span className="text-[var(--dim)]"> · {d.done ? "已完成" : d.status === "doing" ? "进行中" : "待办"}</span>
                  </span>
                </li>
              ))}
            </ul>
            </FoldScrollArea>
          )}
          {task.dependencies.length > 1 && (
            <FoldToggle
              open={depsExpanded}
              onClick={() => setDepsExpanded(!depsExpanded)}
              label={depsExpanded ? "收起" : `展开其余 ${task.dependencies.length - 1} 个依赖`}
              aria={depsExpanded ? `收起「${task.title}」依赖列表，只显示第 1 个` : `展开「${task.title}」其余 ${task.dependencies.length - 1} 个依赖`}
            />
          )}
          <p className="mt-2.5 text-[13px] leading-6 text-[var(--dim)]">{task.parallelHint}</p>
          {task.handoffNote && (
            <p className="mt-2 whitespace-pre-wrap break-words text-xs leading-5 text-[var(--text)]/90 [overflow-wrap:anywhere]">
              <span className="font-medium text-slate-100/90">交接包</span>{" "}{task.handoffNote}
            </p>
          )}
          {task.rollbackNote && (
            <p className="mt-2 whitespace-pre-wrap break-words text-xs leading-5 text-[var(--text)]/90 [overflow-wrap:anywhere]">
              <span className="font-medium text-slate-100/90">回滚点</span>{" "}{task.rollbackNote}
            </p>
          )}
        </div>
      )}
      {(task.actualExecutor || task.primaryReviewState) && (
        <p className="mt-3">
          <span className={`inline-block max-w-full break-words rounded-[12px] px-3.5 py-2.5 text-[13px] font-medium leading-6 [overflow-wrap:anywhere] ${task.primaryReviewState === "done" ? "border border-emerald-200/40 bg-emerald-500/[0.18] text-emerald-50" : task.primaryReviewState ? "border border-sky-200/40 bg-sky-500/[0.18] text-sky-50" : "border border-slate-200/35 bg-slate-300/[0.14] text-slate-100"}`}>
            {task.primaryReviewState === "done"
              ? `主力已复核${task.primaryReviewMemberKey ? ` · ${members.find((m) => m.key === task.primaryReviewMemberKey)?.name ?? task.primaryReviewMemberKey}` : ""}${task.actualExecutor ? `（备用执行：${task.actualExecutor}）` : ""}`
              : task.primaryReviewState === "running"
                ? `主力复核中 · ${members.find((m) => m.key === task.primaryReviewMemberKey)?.name ?? "主力"}检查满意度（不满意自己修改）`
                : task.primaryReviewState === "pending" && task.executionState === "running"
                  ? `备用模型工作中 · ${task.actualExecutor || "备用模型"}；主力已恢复，不抢占，完成后主力复核`
                  : task.primaryReviewState === "pending"
                    ? `备用已完成 · 等待主力${members.find((m) => m.key === task.primaryReviewMemberKey)?.name ?? ""}复核满意度`
                    : task.executionState === "running"
                      ? `备用模型工作中 · ${task.actualExecutor}`
                      : task.executionState === "done"
                        ? `备用已完成 · ${task.actualExecutor}${task.originalAssigneeKey ? `（原指派 ${members.find((m) => m.key === task.originalAssigneeKey)?.name ?? task.originalAssigneeKey} 受阻）` : ""}`
                        : `备用模型已接手 · ${task.actualExecutor}`}
          </span>
        </p>
      )}
      {task.reviewNote && task.executionState !== "review" && (
        <p className="liquid-glass-dark mt-3 rounded-[12px] px-3.5 py-3 text-xs leading-5">
          <span className="font-medium text-sky-100/90">审核记录</span>{" "}
          <span className="break-words">{task.reviewNote}</span>
        </p>
      )}
      {task.executionState === "review" && (
        <div className="mt-3 rounded-[11px] border border-blue-200/40 bg-gradient-to-br from-blue-900/55 via-blue-950/45 to-black/25 px-[17px] py-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.20),0_12px_26px_rgba(0,0,0,0.30)]">
          <p className="flex items-center gap-2 text-sm font-semibold text-blue-50">
            <span aria-hidden="true" className="icon-glass liquid-deep-blue flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs text-white">✓</span>
            人工审核
          </p>
          <p className="mt-2.5 text-[13px] leading-6 text-blue-100/85">结果已写回，通过后才算完成；退回会带原因重新执行。</p>
          {rejecting ? (
            <div className="mt-2">
              <label className="sr-only" htmlFor={`reject-reason-${task.id}`}>退回原因</label>
              <input id={`reject-reason-${task.id}`} value={rejectReason} maxLength={300}
                onChange={(e) => setRejectReason(e.target.value)}
                placeholder="退回原因（必填，会带给执行者重做）" className={inputCls} />
              {reviewError && <p role="alert" className="mt-2 text-xs text-red-300">{reviewError}</p>}
              <div className="mt-3 flex gap-2">
                <CappedGlassButton stable={stable} disabled={reviewBusy} material="tinted"
                  ariaLabel={`确认退回「${task.title}」重新执行`}
                  onClick={async () => {
                    if (!rejectReason.trim()) { setReviewError("退回必须填写原因。"); return; }
                    setReviewBusy(true); setReviewError("");
                    const err = await onReview(task.id, "reject", rejectReason.trim());
                    setReviewBusy(false);
                    if (err) setReviewError(err);
                    else { setRejecting(false); setRejectReason(""); }
                  }}
                  className="liquid-btn min-h-11 flex-1 rounded-full border border-red-200/50 bg-[rgba(185,28,28,0.55)] px-[17px] py-2 text-sm font-semibold text-white disabled:opacity-60">
                  {reviewBusy ? "退回中…" : "确认退回"}
                </CappedGlassButton>
                <CappedGlassButton stable={stable} disabled={reviewBusy} className="liquid-glass liquid-btn min-h-11 flex-1 rounded-full px-[17px] py-2 text-sm disabled:opacity-60"
                  onClick={() => { setRejecting(false); setReviewError(""); }}>取消</CappedGlassButton>
              </div>
            </div>
          ) : (
            <div className="mt-3 flex gap-2">
              <CappedGlassButton stable={stable} disabled={reviewBusy} material="tinted"
                ariaLabel={`审核通过「${task.title}」`}
                onClick={async () => {
                  setReviewBusy(true); setReviewError("");
                  const err = await onReview(task.id, "approve", "");
                  setReviewBusy(false);
                  if (err) setReviewError(err);
                }}
                className="liquid-btn min-h-11 flex-1 rounded-full border border-emerald-200/50 bg-[rgba(5,122,85,0.55)] px-[17px] py-2 text-sm font-semibold text-white disabled:opacity-60">
                {reviewBusy ? "处理中…" : "✓ 审核通过"}
              </CappedGlassButton>
              <CappedGlassButton stable={stable} disabled={reviewBusy} material="tinted"
                ariaLabel={`退回「${task.title}」重新执行`}
                onClick={() => setRejecting(true)}
                className="liquid-btn min-h-11 flex-1 rounded-full border border-red-200/40 bg-[rgba(127,29,29,0.45)] px-[17px] py-2 text-sm font-medium text-red-50 disabled:opacity-60">
                退回重做
              </CappedGlassButton>
            </div>
          )}
          {!rejecting && reviewError && <p role="alert" className="mt-2 text-xs text-red-300">{reviewError}</p>}
        </div>
      )}
      {task.status === "todo" && task.todoReason && (
        <p className="liquid-glass-dark mt-3 flex flex-wrap items-baseline gap-x-2.5 gap-y-1.5 rounded-[12px] px-3.5 py-3 text-[13px] leading-6">
          <span className="shrink-0 font-medium text-slate-100/90">待办原因</span>
          <span className="min-w-0 break-words">{task.todoReason}</span>
          {task.todoReasonAt && (
            <span className="shrink-0 text-[var(--dim)]">
              {new Date(task.todoReasonAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}
            </span>
          )}
        </p>
      )}
      {task.status === "done" && task.doneReason && (
        <p className="liquid-glass-dark mt-3 flex flex-wrap items-baseline gap-x-2.5 gap-y-1.5 rounded-[12px] px-3.5 py-3 text-[13px] leading-6">
          <span className="shrink-0 font-medium text-emerald-100/90">完成理由</span>
          <span className="min-w-0 break-words">{task.doneReason}</span>
          {task.doneReasonAt && (
            <span className="shrink-0 text-[var(--dim)]">
              {new Date(task.doneReasonAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}
            </span>
          )}
        </p>
      )}
      {task.result && (
        <details
          className="task-result liquid-glass-dark mt-3 rounded-[12px] px-3.5 py-2"
          open={task.executionState === "failed" || task.executionState === "blocked" || task.executionState === "review" || task.executionState === "gate"}
        >
          <summary className="task-result-summary flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 text-[13px] font-medium text-slate-100/90 [&::-webkit-details-marker]:hidden" aria-label={`查看「${task.title}」的执行结果`}>
            <span>{task.executionState === "failed" ? "失败原因" : task.executionState === "blocked" ? "拦截原因" : "执行结果"}</span>
            <span aria-hidden="true" className="task-result-chevron shrink-0 text-slate-300/80">⌄</span>
          </summary>
          <div className="mt-1 max-h-72 overflow-y-auto whitespace-pre-wrap break-words border-t border-white/[0.08] pt-3 text-[13px] leading-6 text-[var(--text)]/90">
            {task.result}
          </div>
        </details>
      )}
      {/* Recorded tool/model calls, unified fold rule: default
          only the first call, expand for the rest. No records =
          未记录 in grey, never a fake count; unreported token
          likewise. */}
      {task.toolCallCount > 0 ? (
        <div className="liquid-glass-dark relative mt-3 rounded-[12px] px-3.5 py-3">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] font-medium leading-6 text-slate-100/90">
            工具调用 {task.toolCallCount} 次
          </p>
          <FoldScrollArea expanded={toolCallsExpanded} label="工具调用，展开时最多同时显示 2 次，区域内滑动查看其余" className="mt-2">
          <ul className="space-y-3">
            {(toolCallsExpanded ? task.toolCalls : task.toolCalls.slice(0, 1)).map((c) => (
              <li key={c.id} className="border-t border-white/[0.07] pt-2.5 text-[13px] leading-6 first:border-t-0 first:pt-0">
                <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
                  <span className="shrink-0 tabular-nums text-[var(--dim)]">
                    {new Date(c.startedAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                  </span>
                  <span className="min-w-0 break-words font-medium">{c.toolName}</span>
                  {task.assigneeKey === "all" && (
                    <span className="shrink-0 text-[var(--dim)]">{c.memberName}</span>
                  )}
                  <span className={`shrink-0 rounded-full px-2 py-px text-[11px] font-medium ${c.status === "success" ? "bg-emerald-500/[0.18] text-emerald-100" : c.status === "failed" ? "bg-red-500/[0.20] text-red-100" : "bg-slate-300/[0.16] text-slate-100"}`}>
                    {c.status === "success" ? "成功" : c.status === "failed" ? "失败" : "重试"}
                  </span>
                  <span className="shrink-0 tabular-nums text-[var(--dim)]">
                    {c.durationMs == null ? "时长未记录" : formatDurationMs(c.durationMs)}
                  </span>
                  <span className="shrink-0 tabular-nums text-[var(--dim)]">
                    {c.tokenCount == null ? "token 未记录" : `${c.tokenCount.toLocaleString("zh-CN")} token`}
                  </span>
                </span>
                {c.resultSummary && (
                  <span className="mt-1.5 block break-words leading-6 text-[var(--text)]/85 [overflow-wrap:anywhere]">{c.resultSummary}</span>
                )}
              </li>
            ))}
          </ul>
          </FoldScrollArea>
          {task.toolCalls.length > 1 && (
            <FoldToggle
              open={toolCallsExpanded}
              onClick={() => setToolCallsExpanded(!toolCallsExpanded)}
              label={toolCallsExpanded ? "收起" : `展开其余 ${task.toolCalls.length - 1} 次`}
              aria={toolCallsExpanded ? `收起「${task.title}」工具调用，只显示第 1 次` : `展开「${task.title}」工具调用其余 ${task.toolCalls.length - 1} 次`}
            />
          )}
        </div>
      ) : (
        <p className="mt-2.5 text-[13px] leading-6 text-[var(--dim)]">
          工具调用 <span className="text-[var(--dim)]/75">未记录</span>
        </p>
      )}
      <p className="mt-3.5 flex flex-wrap items-center gap-x-2.5 gap-y-2 border-t border-white/[0.08] pt-3 text-[13px] leading-6 text-[var(--dim)]">
        {task.assigneeKey === "all" ? (
          <>
            <span aria-hidden="true" className="flex shrink-0 -space-x-2">
              {members.slice(0, 6).map((m) => (
                <span key={m.key} className="icon-glass block h-6 w-6 overflow-hidden rounded-full shadow-[0_2px_6px_rgba(0,0,0,0.35)]">
                  {PORTRAITS[m.key]
                    ? <img src={PORTRAITS_SMALL[m.key] ?? PORTRAITS[m.key]} alt="" loading="lazy" decoding="async" className="h-full w-full rounded-full object-cover object-[50%_18%]" style={{ border: `1.5px solid ${m.color}` }} />
                    : <span className="flex h-full w-full items-center justify-center rounded-full text-[10px] font-semibold text-[#1d1308]" style={{ background: m.color }}>{m.initial}</span>}
                </span>
              ))}
            </span>
            <span className="font-medium text-slate-100">协同处理 · 全体工作人员</span>
          </>
        ) : assigneeMember ? (
          <>
            {PORTRAITS[assigneeMember.key] ? (
              <span aria-hidden="true" className="icon-glass block h-6 w-6 shrink-0 overflow-hidden rounded-full shadow-[0_2px_6px_rgba(0,0,0,0.35)]"><img src={PORTRAITS_SMALL[assigneeMember.key] ?? PORTRAITS[assigneeMember.key]} alt="" loading="lazy" decoding="async" className="h-full w-full rounded-full object-cover object-[50%_18%]" style={{ border: `1.5px solid ${assigneeMember.color}` }} /></span>
            ) : (
              <span aria-hidden="true" className="icon-glass flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-semibold text-[#1d1308]" style={{ background: assigneeMember.color }}>
                {assigneeMember.initial}
              </span>
            )}
            <span className="min-w-0 break-words" style={{ color: assigneeMember.color }}>{assigneeMember.name} · {assigneeMember.title}</span>
          </>
        ) : task.assigneeKey === "auto" ? "智能派活 · 选最空闲" : task.assigneeKey ? "备用资源（由 $un 调度）" : "未指派"}
        <span className="ml-auto shrink-0 tabular-nums">
          {new Date(task.updatedAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}
        </span>
      </p>
      {task.originalAssigneeKey && (
        <p className="mt-2.5 break-words text-[13px] leading-6 text-[var(--dim)] [overflow-wrap:anywhere]">
          原指派 {members.find((m) => m.key === task.originalAssigneeKey)?.name ?? task.originalAssigneeKey}
          {" · "}实际执行 {task.actualExecutor || assigneeMember?.name || "—"}
        </p>
      )}
      {/* Four actions, one row, never wrapping (user rule
          2026-12-27): the two move targets （待办/进行中 on a done
          card) + 删除 + 编辑 share the row equally; confirming a
          delete swaps 删除/编辑 for 确认删除/取消 in the same row. */}
      <div className="mt-3.5 flex flex-nowrap items-center gap-2">
        {COLUMNS.filter((c) => c.key !== task.status).map((c) => (
          <CappedGlassButton stable={stable} key={c.key} className={btnCls} onClick={() => onMove(task.id, c.key)} ariaLabel={`把「${task.title}」移到${c.label}`}>
            <span aria-hidden="true" className="text-[11px] leading-none opacity-70">→</span><span className="leading-none">{c.label}</span>
          </CappedGlassButton>
        ))}
        {confirmDelete ? (
          <>
            <CappedGlassButton stable={stable} material="tinted" className="liquid-btn flex h-11 min-w-0 flex-1 basis-0 items-center justify-center whitespace-nowrap rounded-full border border-red-200/50 bg-[rgba(185,28,28,0.55)] px-1 text-center text-[13px] font-medium leading-none text-white" onClick={() => onDelete(task.id)}>确认删除</CappedGlassButton>
            <CappedGlassButton stable={stable} className={btnCls} onClick={() => setConfirmDelete(false)}>取消</CappedGlassButton>
          </>
        ) : (
          <>
            <CappedGlassButton stable={stable} className={btnCls} onClick={() => setConfirmDelete(true)}>删除</CappedGlassButton>
            <CappedGlassButton stable={stable} className={btnCls} onClick={() => setEditing(true)}>编辑</CappedGlassButton>
          </>
        )}
      </div>
      {task.status !== "done" && task.priority !== "urgent" && task.executionState !== "running" && task.executionState !== "review" && task.executionState !== "gate" && (
        <CappedGlassButton stable={stable} material="tinted"
          ariaLabel={`把「${task.title}」设为紧急优先，插队优先执行`}
          onClick={() => onUrgent(task.id)}
          className="liquid-btn mt-2 flex h-11 w-full items-center justify-center whitespace-nowrap rounded-full border border-orange-200/45 bg-[rgba(194,65,12,0.45)] px-[17px] text-xs font-semibold leading-none text-orange-50">
          ⚡ 紧急优先
        </CappedGlassButton>
      )}
    </article>
  );
};
