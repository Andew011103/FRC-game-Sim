import * as THREE from 'three';

// The builder's Blink: a part flashes in the color opposite its own, so it can be told apart.

/** How long a subsystem blinks in the builder, and how long each flash and each gap lasts, in seconds. */
export const BLINK_SECONDS = 2.5;
export const BLINK_PERIOD = 0.2;

// Hues on the painter's color wheel (red, orange, yellow, green, blue, violet), where green is opposite red, and the same hues on the screen's.
const PAINT_HUES = [0, 60, 120, 180, 240, 300, 360];
const SCREEN_HUES = [0, 30, 60, 120, 240, 280, 360];
const rehue = (hue: number, from: number[], to: number[]): number => {
  const i = Math.max(0, from.findIndex((edge, k) => hue >= edge && hue <= from[k + 1]));
  return to[i] + ((hue - from[i]) / (from[i + 1] - from[i])) * (to[i + 1] - to[i]);
};

/**
 * The color opposite another, as on a painter's color wheel: green flashes
 * red, blue flashes orange, yellow flashes violet. A grey flashes light if
 * dark and dark if light. Strong enough to stand out either way.
 */
export function oppositeColor(color: string): THREE.Color {
  const hsl = { h: 0, s: 0, l: 0 };
  // Hues as seen on screen, not in the renderer's linear light.
  new THREE.Color(color).getHSL(hsl, THREE.SRGBColorSpace);
  // Grey, near black or near white: too little color to turn. (A dark slate counts as grey, though its saturation reads high.)
  const chroma = hsl.s * (1 - Math.abs(2 * hsl.l - 1));
  if (chroma < 0.1) return new THREE.Color().setHSL(0, 0, hsl.l < 0.5 ? 0.85 : 0.12, THREE.SRGBColorSpace);
  const paint = (rehue(hsl.h * 360, SCREEN_HUES, PAINT_HUES) + 180) % 360;
  const hue = rehue(paint, PAINT_HUES, SCREEN_HUES) / 360;
  return new THREE.Color().setHSL(hue, Math.max(hsl.s, 0.8), Math.min(0.6, Math.max(0.45, hsl.l)), THREE.SRGBColorSpace);
}
