/* Where the person is right now. Read only when they press a button for it. */

export type Spot = { latitude: number; longitude: number };

const PERMISSION_DENIED = 1;
const LOOKUP_MS = 8000;

function currentSpot(geolocation: Pick<Geolocation, "getCurrentPosition">): Promise<Spot> {
  return new Promise((resolve, reject) => {
    geolocation.getCurrentPosition(
      ({ coords }) => resolve({ latitude: coords.latitude, longitude: coords.longitude }),
      reject,
      { timeout: LOOKUP_MS },
    );
  });
}

/** Reads the spot and saves it. Returns what to tell the person if that fails. */
export async function saveExactLocation(
  geolocation: Pick<Geolocation, "getCurrentPosition">,
  save: (spot: Spot) => Promise<unknown>,
): Promise<string | null> {
  let spot: Spot;
  try {
    spot = await currentSpot(geolocation);
  } catch (error) {
    return (error as GeolocationPositionError).code === PERMISSION_DENIED
      ? "Allow location for this site, then try again."
      : "Couldn't find your location. Try again.";
  }
  try {
    await save(spot);
    return null;
  } catch {
    return "Couldn't save your location. Try again.";
  }
}
