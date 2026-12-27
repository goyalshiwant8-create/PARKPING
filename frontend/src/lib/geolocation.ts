export interface GeoCoords {
  lat: number;
  lng: number;
  accuracy: number | null;
}

/**
 * Fetches the device's current coordinates reliably across desktop, iOS, and
 * Android (including OxygenOS / ColorOS / Realme / Xiaomi devices indoors).
 *
 * Runs high-accuracy GPS and fast network/fused location in parallel:
 * - If a high-accuracy fix arrives first (or within a short grace window), we
 *   return it immediately.
 * - If only a network/cached fix arrives (e.g. cold GPS indoors, low battery),
 *   we return it after a brief wait instead of timing out.
 * - Permission denial (`code === 1`) rejects immediately.
 */
export function getCurrentCoords(): Promise<GeoCoords> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      reject({ code: 0, message: 'Geolocation unavailable' });
      return;
    }

    let settled = false;
    let fallbackFix: GeoCoords | null = null;
    let fallbackTimer: number | undefined;
    let hardTimer: number | undefined;
    let highWatchId: number | null = null;
    let lowFailed = false;
    let highFailed = false;
    let lastError: unknown = { code: 3, message: 'Location request timed out' };

    const cleanup = () => {
      if (fallbackTimer !== undefined) window.clearTimeout(fallbackTimer);
      if (hardTimer !== undefined) window.clearTimeout(hardTimer);
      if (highWatchId !== null) {
        try {
          navigator.geolocation.clearWatch(highWatchId);
        } catch {
          /* ignore */
        }
        highWatchId = null;
      }
    };

    const finishOk = (coords: GeoCoords) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(coords);
    };

    const finishErr = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const toCoords = (pos: GeolocationPosition): GeoCoords => ({
      lat: pos.coords.latitude,
      lng: pos.coords.longitude,
      accuracy: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null,
    });

    const isPermissionDenied = (err: unknown): boolean =>
      Boolean(err && typeof err === 'object' && 'code' in err && Number((err as { code?: unknown }).code) === 1);

    const handleFailure = (err: unknown, isHigh: boolean) => {
      if (settled) return;
      if (isPermissionDenied(err)) {
        finishErr(err);
        return;
      }
      lastError = err;
      if (isHigh) highFailed = true;
      else lowFailed = true;

      if (fallbackFix && highFailed) {
        finishOk(fallbackFix);
        return;
      }
      if (lowFailed && highFailed) {
        finishErr(lastError);
      }
    };

    // Overall safety ceiling so the UI never hangs indefinitely.
    hardTimer = window.setTimeout(() => {
      if (fallbackFix) finishOk(fallbackFix);
      else finishErr({ code: 3, message: 'Location request timed out' });
    }, 12_000);

    // 1. Fast network/fused/cached location (resolves in <1s indoors on Android).
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (settled) return;
        const coords = toCoords(pos);
        // Prefer an accurate fix right away; otherwise wait briefly for GPS.
        if (coords.accuracy !== null && coords.accuracy <= 100) {
          finishOk(coords);
          return;
        }
        fallbackFix = coords;
        if (highFailed) {
          finishOk(coords);
          return;
        }
        fallbackTimer = window.setTimeout(() => {
          if (fallbackFix) finishOk(fallbackFix);
        }, 2_500);
      },
      (err) => handleFailure(err, false),
      { enableHighAccuracy: false, timeout: 8_000, maximumAge: 300_000 },
    );

    // 2. High-accuracy GPS watch in parallel.
    try {
      highWatchId = navigator.geolocation.watchPosition(
        (pos) => finishOk(toCoords(pos)),
        (err) => handleFailure(err, true),
        { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 },
      );
    } catch (err) {
      handleFailure(err, true);
    }
  });
}
