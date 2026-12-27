export interface GeoCoords {
  lat: number;
  lng: number;
  accuracy: number | null;
}

/**
 * Fetches the device's current coordinates with a single non-conflicting call
 * first (avoiding Chromium/Android WebView bugs when getCurrentPosition and
 * watchPosition run concurrently).
 *
 * Strategy:
 * 1. Request fused/network location (`enableHighAccuracy: false`, `maximumAge: 5m`,
 *    `timeout: 12s`). On Android with Google Location Accuracy on, this returns
 *    a Wi-Fi/cell/fused fix in <1s and triggers the permission prompt cleanly.
 * 2. If the returned fix is very coarse (> 180m), try one brief high-accuracy
 *    refinement (6s) and fall back to the coarse fix if GPS times out.
 * 3. If step 1 fails with non-permission error (timeout/unavailable), try one
 *    high-accuracy GPS call (10s).
 */
export function getCurrentCoords(): Promise<GeoCoords> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      reject({ code: 0, message: 'Geolocation unavailable' });
      return;
    }

    const toCoords = (pos: GeolocationPosition): GeoCoords => ({
      lat: pos.coords.latitude,
      lng: pos.coords.longitude,
      accuracy: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null,
    });

    const isDenied = (err: unknown): boolean =>
      Boolean(
        err &&
          typeof err === 'object' &&
          'code' in err &&
          Number((err as { code?: unknown }).code) === 1,
      );

    const once = (
      options: PositionOptions,
      safetyMs: number,
    ): Promise<GeoCoords> =>
      new Promise((res, rej) => {
        let settled = false;
        const timer = window.setTimeout(() => {
          if (settled) return;
          settled = true;
          rej({ code: 3, message: 'Location request timed out' });
        }, safetyMs);

        try {
          navigator.geolocation.getCurrentPosition(
            (pos) => {
              if (settled) return;
              settled = true;
              window.clearTimeout(timer);
              res(toCoords(pos));
            },
            (err) => {
              if (settled) return;
              settled = true;
              window.clearTimeout(timer);
              rej(err);
            },
            options,
          );
        } catch (err) {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          rej(err);
        }
      });

    void once({ enableHighAccuracy: false, timeout: 12_000, maximumAge: 300_000 }, 13_000)
      .then((coarse) => {
        if (coarse.accuracy === null || coarse.accuracy <= 180) {
          resolve(coarse);
          return;
        }
        void once({ enableHighAccuracy: true, timeout: 6_000, maximumAge: 60_000 }, 7_000)
          .then((sharp) => resolve(sharp))
          .catch(() => resolve(coarse));
      })
      .catch((err) => {
        if (isDenied(err)) {
          reject(err);
          return;
        }
        void once({ enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 }, 11_000)
          .then((gps) => resolve(gps))
          .catch((fallbackErr) => reject(fallbackErr));
      });
  });
}
