import { jsonSchema, tool } from "ai";

import { cityName, comparePlaces, placeState, splitZip } from "../fes/placeCheck";
import {
  cityFromTimeZone,
  forecast,
  geocode,
  searchUsPlaces,
  toGeocodeResult,
  unitsForLocale,
  weatherCodeLabel,
  type GeocodeResult,
  type WeatherSnapshot,
  type WeatherUnits,
} from "./openMeteo";
import { isWeatherShown, shownWeather, type ShownWeather } from "./shownWeather";

/** Where "here" resolves to, assembled from the user's reported context. */
export type DefaultLocation = {
  latitude?: number;
  longitude?: number;
  place?: string;
  timeZone?: string;
};

/** What the model gets in place of a name for the person's saved location. */
const SAVED_LOCATION_NOTE =
  "The user's saved exact location. Its city isn't known, so don't name one.";

/** The payload persisted onto the assistant message's weather phase. */
export type WeatherPhasePayload = WeatherSnapshot & {
  /** True when we fell back to the timezone-derived city (no precise fix). */
  approximate: boolean;
};

function roundTemp(value: number): number {
  return Math.round(value);
}

function formatHourLocal(localIso: string): string {
  const hour = Number(localIso.slice(11, 13));
  if (Number.isNaN(hour)) return localIso;
  const period = hour >= 12 ? "PM" : "AM";
  const display = hour % 12 === 0 ? 12 : hour % 12;
  return `${display} ${period}`;
}

function formatWeekdayLocal(localDate: string): string {
  const [year, month, day] = localDate.split("-").map(Number);
  if (!year || !month || !day) return localDate;
  const date = new Date(Date.UTC(year, month - 1, day));
  return new Intl.DateTimeFormat("en", {
    weekday: "short",
    timeZone: "UTC",
  }).format(date);
}

/** Everything the weather widget shows, structured for the model. */
function formatWeatherForModel(
  snapshot: WeatherSnapshot,
  approximate: boolean,
  visible: boolean,
) {
  const { current, daily, hourly, units, place, timezone } = snapshot;
  const today = daily[0];

  return {
    place: approximate
      ? `${place} (approximate, derived from timezone, not GPS)`
      : (place ?? SAVED_LOCATION_NOTE),
    timezone,
    units,
    current: {
      condition: weatherCodeLabel(current.code),
      temp: roundTemp(current.temp),
      apparentTemp: roundTemp(current.apparentTemp),
      humidityPercent: current.humidity,
      windSpeed: Math.round(current.windSpeed),
      windUnit: units.wind,
      tempUnit: units.temp,
      isDay: current.isDay,
      ...(current.precipitation !== undefined
        ? { precipitationMm: current.precipitation }
        : {}),
      todayHigh: today ? roundTemp(today.max) : undefined,
      todayLow: today ? roundTemp(today.min) : undefined,
    },
    hourly: hourly.map((hour, i) => ({
      time: hour.time,
      label: i === 0 ? "Now" : formatHourLocal(hour.time),
      condition: weatherCodeLabel(hour.code),
      temp: roundTemp(hour.temp),
      ...(hour.precipProb !== undefined
        ? { precipChancePercent: hour.precipProb }
        : {}),
    })),
    daily: daily.map((day, i) => ({
      date: day.date,
      label: i === 0 ? "Today" : formatWeekdayLocal(day.date),
      condition: weatherCodeLabel(day.code),
      high: roundTemp(day.max),
      low: roundTemp(day.min),
      ...(day.precipProb !== undefined
        ? { precipChancePercent: day.precipProb }
        : {}),
    })),
    widgetNote: visible
      ? "The user sees a live widget with this same data. Use the full hourly and daily forecast to answer precisely; don't dump every number in prose unless they asked for specifics."
      : "No new widget: this chat already has one for this place, with the same days. Answer the question from this data in your reply.",
  };
}

/**
 * Finds a place by name. Open-Meteo knows "Fremont, CA" and "94538" but nothing
 * for the two together, so a name with a ZIP that isn't found is looked up by
 * the ZIP. That has to agree with the city or state beside it: a typo in a ZIP
 * must not show another city's weather.
 */
async function findPlace(
  name: string,
  stop?: AbortSignal,
): Promise<GeocodeResult | { error: string }> {
  const found = await geocode(name, stop);
  if (found) return found;
  const unknown = { error: `I couldn't find a place called "${name}".` };
  const { place, zip } = splitZip(name);
  if (!zip) return unknown;

  const city = cityName(place);
  const [zipRows, cityRows] = await Promise.all([
    searchUsPlaces(zip, stop),
    city ? searchUsPlaces(city, stop) : [],
  ]);
  const { zipPoint, cityPoint, same } = comparePlaces({ zip, place }, zipRows, cityRows);
  if (!zipPoint) return unknown;
  /* A neighborhood or small town it doesn't know, in the ZIP's own state. */
  const sameState = !cityPoint && placeState(place) === zipPoint.state;
  if (!place || same || sameState) return toGeocodeResult(zipRows[0]!, name);
  return {
    error: `ZIP ${zip} is in ${zipPoint.label}, which doesn't match "${place}". Ask the user which one they mean, and don't give any weather until they answer.`,
  };
}

/**
 * A live weather tool backed by Open-Meteo (inference/openMeteo.ts). The model calls
 * it for "what's the weather" style questions: omit `location` for "here"
 * (resolved from the user's precise coordinates when shared, otherwise their
 * timezone city) or pass a place name to look anywhere up. The tool returns
 * the full snapshot, so the model can reason over hourly and multi-day forecasts.
 *
 * The user sees it as a widget, once per place and day in a chat. `shown` has the
 * ones already there; for those a new one comes only with `display: true`. The
 * model has no way to hide the first one, because it hid it for any question about
 * more than one day.
 */
export function createWeatherTool({
  defaultLocation,
  units: unitsOverride,
  locale,
  shown = [],
  onResult,
  onNoResult,
}: {
  defaultLocation: DefaultLocation;
  units?: WeatherUnits;
  locale?: string;
  /** The weather cards already in this chat. */
  shown?: ShownWeather[];
  onResult: (result: WeatherPhasePayload, visible: boolean) => Promise<void>;
  /** There's no place to look up, so the pending card has nothing coming. */
  onNoResult: () => Promise<void>;
}) {
  const units = unitsOverride ?? unitsForLocale(locale);
  const thisReply: ShownWeather[] = [];

  return tool({
    description:
      "Get current, hourly, and 7-day weather for a place. The user sees it as a widget. Omit location for the user's own.",
    inputSchema: jsonSchema<{ location?: string; display?: boolean }>({
      type: "object",
      properties: {
        location: {
          type: "string",
          maxLength: 120,
          description: "Place name. Omit for the user's location.",
        },
        display: {
          type: "boolean",
          description:
            "Leave out. Only when the user asks to see a widget again that is already in this chat: true.",
        },
      },
      additionalProperties: false,
    }),
    execute: async ({ location, display }, { abortSignal: stop }) => {
      const requested = location?.trim();

      let latitude: number;
      let longitude: number;
      let place: string | undefined;
      let approximate = false;

      if (requested) {
        const match = await findPlace(requested, stop);
        if ("error" in match) {
          await onNoResult();
          return match;
        }
        latitude = match.latitude;
        longitude = match.longitude;
        place = match.label;
      } else if (
        defaultLocation.latitude !== undefined &&
        defaultLocation.longitude !== undefined
      ) {
        // "Here", with a precise fix the user has shared.
        latitude = defaultLocation.latitude;
        longitude = defaultLocation.longitude;
        place = defaultLocation.place;
      } else {
        // "Here", but only timezone-coarse — geocode the timezone's city.
        const city = cityFromTimeZone(defaultLocation.timeZone);
        if (!city) {
          await onNoResult();
          return {
            error:
              "I don't have a location for you yet. Ask about a specific place, or share your location.",
          };
        }
        const match = await geocode(city, stop);
        if (!match) {
          await onNoResult();
          return {
            error:
              "I couldn't pin down your location. Try naming a city instead.",
          };
        }
        latitude = match.latitude;
        longitude = match.longitude;
        place = match.label;
        approximate = true;
      }

      const snapshot = await forecast({ latitude, longitude, place, units, stop });

      const card = shownWeather(snapshot);
      const visible =
        !isWeatherShown(thisReply, card) &&
        (display === true || !isWeatherShown(shown, card));
      if (visible) thisReply.push(card);
      await onResult({ ...snapshot, approximate }, visible);

      return formatWeatherForModel(snapshot, approximate, visible);
    },
  });
}
