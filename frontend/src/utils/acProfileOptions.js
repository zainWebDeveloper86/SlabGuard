// Shared by initial setup and Settings. Presets are choices, not measured
// consumption or values inferred from the AC's cooling tonnage.
export const AC_POWER_OPTIONS = [500, 750, 1000, 1250, 1500, 1750, 2000, 2500, 3000];
export const AC_HOURS_OPTIONS = [0, 0.5, ...Array.from({ length: 24 }, (_, i) => i + 1)];
