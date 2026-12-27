export interface GeoCoords {
  lat: number;
  lng: number;
  accuracy: number | null;
}

/**
 * Fetches the device's current coordinates with a two-stage strategy so real
 * phones indoors don't stall waiting for a cold satellite lock:
 * 1. Try high-accuracy GPS (allowing a recent 20s cached fix) for up to 7s.
 * 2. On timeout / unavailable, automatically fall back to network/fused
 *    location (`enableHighAccuracy: false`, up to 10s, 60s max age).
 * Permission denials (`code === 1`) fail immediately without retrying.
 */
export function getCurrentCoords(): Promise<GeoCoords> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      reject({ code: 0, message: 'Geolocation unavailable' });
      return;
    }

    const request = (
      options: PositionOptions,
      safetyMs: number,
      onDone: (pos: GeolocationPosition) => void,
      onFail: (err: unknown) => void,
    ) => {
      let settled = false;
      const timer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        onFail({ code: 3, message: 'Location request timed out' });
      }, safetyMs);

      navigator.geolocation.getCurrentPosition(
        (pos) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          onDone(pos);
        },
        (err) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          onFail(err);
        },
        options,
      );
    };

    const toCoords = (pos: GeolocationPosition): GeoCoords => ({
      lat: pos.coords.latitude,
      lng: pos.coords.longitude,
      accuracy: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null,
    });

    request(
      { enableHighAccuracy: true, timeout: 7_000, maximumAge: 20_000 },
      8_000,
      (pos) => resolve(toCoords(pos)),
      (err) => {
        const code =
          err && typeof err === 'object' && 'code' in err
            ? Number((err as { code?: unknown }).code)
            : 0;
        if (code === 1) {
          reject(err);
          return;
        }
        request(
          { enableHighAccuracy: false, timeout: 10_000, maximumAge: 60_000 },
          11_000,
          (pos) => resolve(toCoords(pos)),
          (fallbackErr) => reject(fallbackErr),
        );
      },
    );
  });
}
