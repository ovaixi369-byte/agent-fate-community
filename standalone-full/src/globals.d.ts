declare module "*.css";
declare module "*.webp";
declare module "*.png";
declare module "*.jpg";

// TS 5.6 DOM lib lacks boxDecorationBreak (used by the verbatim
// Liquid Glass UI dom-snapshot); declare it here instead of editing
// the copied component source.
interface CSSStyleDeclaration {
  boxDecorationBreak: string;
}
