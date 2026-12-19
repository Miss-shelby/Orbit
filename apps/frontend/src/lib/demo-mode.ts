export function isDemoModeSession(
  userId?: string | null,
  envDemo: string | undefined = process.env.NEXT_PUBLIC_DEMO_MODE,
  search: string = typeof window !== "undefined" ? window.location.search : ""
): boolean {
  void userId;
  return envDemo === "true" && new URLSearchParams(search).get("demo") !== "false";
}

export function selectDemoSeed<T>(isDemo: boolean, seed: T[]): T[] {
  return isDemo ? seed : [];
}
