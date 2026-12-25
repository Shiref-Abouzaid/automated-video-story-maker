export type AspectRatio = "16:9" | "9:16";

export const ASPECT_RATIOS: AspectRatio[] = ["16:9", "9:16"];

export const RESOLUTIONS: Record<AspectRatio, { widthPx: number; heightPx: number }> = {
  "16:9": { widthPx: 1920, heightPx: 1080 },
  "9:16": { widthPx: 1080, heightPx: 1920 },
};

export function isAspectRatio(value: unknown): value is AspectRatio {
  return value === "16:9" || value === "9:16";
}

export function pexelsOrientation(aspect: AspectRatio): "landscape" | "portrait" {
  return aspect === "16:9" ? "landscape" : "portrait";
}
