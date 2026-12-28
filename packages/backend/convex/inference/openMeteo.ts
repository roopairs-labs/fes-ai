// A tiny Open-Meteo client for the weather tool: two `fetch` calls, geocoding
// (name -> coords) and the forecast itself. Works without an API key; with one,
// it uses the paid plan. Everything here runs in the default Convex runtime.

import { callOutbound, isTransientStatus, OutboundTimeoutError } from "../outbound/call";
import { readJsonCapped, ResponseTooLargeError } from "./urlSafety";

export type WeatherUnits = {
  /** "C" or "F" — what `temperature_unit` we asked the API for. */
  temp: "C" | "F";
  /** Matching wind speed unit. */
  wind: "km/h" | "mph";
};

export type GeocodeResult = {
  latitude: number;
  longitude: number;
  /** Best human label, e.g. "Perth, Western Australia, Australia". */
  label: string;
  /** IANA timezone Open-Meteo associates with the place. */
  timezone?: string;
};

export type WeatherHour = {
  /** Local ISO time, e.g. "2026-06-22T14:00". */
  time: string;
  temp: number;
  code: number;
  /** % chance of precipitation, when the API returns it. */
  precipProb?: number;
};

export type WeatherDay = {
  /** Local date, "YYYY-MM-DD". */
  date: string;
  code: number;
  max: number;
  min: number;
  precipProb?: number;
  sunrise?: string;
  sunset?: string;
};

export type WeatherSnapshot = {
  /** Missing for a person's saved location, which has no name. */
  place?: string;
  latitude: number;
  longitude: number;
  timezone: string;
  units: WeatherUnits;
  current: {
    temp: number;
    apparentTemp: number;
    humidity: number;
    windSpeed: number;
    code: number;
    isDay: boolean;
    precipitation?: number;
  };
  hourly: WeatherHour[];
  daily: WeatherDay[];
};

const ENDPOINTS = {
  geocode: "geocoding-api.open-meteo.com/v1/search",
  forecast: "api.open-meteo.com/v1/forecast",
};

/** The link for one request. With OPEN_METEO_API_KEY set it goes to the paid
 *  plan's servers and has the key in it, so never log it or put it in an error. */
export function openMeteoUrl(endpoint: keyof typeof ENDPOINTS, query: string): string {
  const key = process.env.OPEN_METEO_API_KEY?.trim();
  const address = `${ENDPOINTS[endpoint]}?${query}`;
  return key
    ? `https://customer-${address}&apikey=${encodeURIComponent(key)}`
    : `https://${address}`;
}

/** For one request, a second try included. */
const REQUEST_TIMEOUT_MS = 8_000;

const HOURLY_WINDOW = 24;
const FORECAST_DAYS = 7;

/** A weather request that failed, worded for the model. `reason` is a sentence.
 *  It never quotes the request, because the link says where the person is. */
export class WeatherServiceError extends Error {
  constructor(
    reason: string,
    readonly status?: number,
  ) {
    super(
      `The weather service isn't working right now. ${reason} Tell the user, and suggest trying again later. Don't guess the weather or call this tool again in this reply.`,
    );
    this.name = "WeatherServiceError";
  }
}

/** A dropped or cut-off answer, a 408 or a 5xx can pass by itself. */
function canAskAgain(error: unknown): boolean {
  if (error instanceof ResponseTooLargeError) return false;
  if (!(error instanceof WeatherServiceError)) return true;
  const { status } = error;
  return status !== undefined && status !== 429 && isTransientStatus(status);
}

/** One read from Open-Meteo. `stop` is the signal of the reply waiting for it. */
async function readOpenMeteo<T>(url: string, stop?: AbortSignal): Promise<T> {
  try {
    return await callOutbound(
      "Open-Meteo",
      async (signal) => {
        const response = await fetch(url, { signal });
        if (!response.ok) {
          throw new WeatherServiceError(`It answered with status ${response.status}.`, response.status);
        }
        return (await readJsonCapped(response)) as T;
      },
      { timeoutMs: REQUEST_TIMEOUT_MS, retryIf: canAskAgain, signal: stop },
    );
  } catch (error) {
    if (stop?.aborted) throw stop.reason;
    if (error instanceof WeatherServiceError) throw error;
    throw new WeatherServiceError(
      error instanceof OutboundTimeoutError
        ? "It took too long to answer."
        : error instanceof ResponseTooLargeError
          ? "Its answer was too long to read."
          : "The connection failed.",
    );
  }
}

/**
 * Plain-text label for a WMO weather code. Kept server-side so the tool can
 * hand the model a readable summary; the client has its own copy paired with
 * icons for the widget. The two should stay in sync.
 */
export function weatherCodeLabel(code: number): string {
  switch (code) {
    case 0:
      return "clear sky";
    case 1:
      return "mainly clear";
    case 2:
      return "partly cloudy";
    case 3:
      return "overcast";
    case 45:
    case 48:
      return "fog";
    case 51:
    case 53:
    case 55:
      return "drizzle";
    case 56:
    case 57:
      return "freezing drizzle";
    case 61:
      return "light rain";
    case 63:
      return "rain";
    case 65:
      return "heavy rain";
    case 66:
    case 67:
      return "freezing rain";
    case 71:
      return "light snow";
    case 73:
      return "snow";
    case 75:
      return "heavy snow";
    case 77:
      return "snow grains";
    case 80:
    case 81:
      return "rain showers";
    case 82:
      return "violent rain showers";
    case 85:
    case 86:
      return "snow showers";
    case 95:
      return "thunderstorm";
    case 96:
    case 99:
      return "thunderstorm with hail";
    default:
      return "unknown conditions";
  }
}

export type UnitsSystem = "auto" | "metric" | "imperial";

/** Locale-aware unit choice: imperial only for the handful of places that use it. */
export function unitsForLocale(locale?: string): WeatherUnits {
  const region = locale?.split("-")[1]?.toUpperCase();
  const imperial = region === "US" || region === "LR" || region === "MM";
  return imperial ? { temp: "F", wind: "mph" } : { temp: "C", wind: "km/h" };
}

/** Resolve stored preference into concrete Open-Meteo units. */
export function resolveWeatherUnits(
  pref: UnitsSystem | undefined,
  locale?: string,
): WeatherUnits {
  if (pref === "imperial") return { temp: "F", wind: "mph" };
  if (pref === "metric") return { temp: "C", wind: "km/h" };
  return unitsForLocale(locale);
}

/** Turn an IANA timezone like "Australia/Perth" into a friendly "Perth". */
export function cityFromTimeZone(timeZone?: string): string | undefined {
  if (!timeZone) return undefined;
  const segment = timeZone.split("/").pop();
  if (!segment) return undefined;
  const city = segment.replace(/_/g, " ").trim();
  return city.length > 0 ? city : undefined;
}

/** One place the geocoder found. */
export type GeoRow = {
  latitude: number;
  longitude: number;
  name?: string;
  country?: string;
  /** The state, or whatever a country has instead. */
  admin1?: string;
  timezone?: string;
  postcodes?: string[];
};

async function searchPlaces(query: string, stop?: AbortSignal): Promise<GeoRow[]> {
  const url = openMeteoUrl("geocode", query);
  const data = await readOpenMeteo<{ results?: GeoRow[] }>(url, stop);
  return data.results ?? [];
}

/** Resolve a place name to coordinates. Returns null when nothing matches. */
export async function geocode(
  name: string,
  stop?: AbortSignal,
): Promise<GeocodeResult | null> {
  const query = name.trim();
  if (!query) return null;

  const [top] = await searchPlaces(
    `name=${encodeURIComponent(query)}&count=1&language=en&format=json`,
    stop,
  );
  return top ? toGeocodeResult(top, query) : null;
}

/** Every place in the US with this name or ZIP, biggest first, up to ten. */
export async function searchUsPlaces(name: string, stop?: AbortSignal): Promise<GeoRow[]> {
  return await searchPlaces(usPlacesQuery(name), stop);
}

export const usPlacesQuery = (name: string) =>
  `name=${encodeURIComponent(name)}&count=10&language=en&format=json&countryCode=US`;

/** Many cities share a name, so the label has the state: "Fremont, California,
 *  United States". "Tokyo, Tokyo, Japan" adds nothing, but New York is in New York. */
export function toGeocodeResult(row: GeoRow, asked: string): GeocodeResult {
  const { name, admin1, country, latitude, longitude, timezone } = row;
  const region = admin1 === name && country !== "United States" ? undefined : admin1;
  const label = [name, region, country].filter(Boolean).join(", ") || asked;
  return { latitude, longitude, label, timezone };
}

type ForecastApiResponse = {
  timezone?: string;
  current?: {
    time?: string;
    temperature_2m?: number;
    relative_humidity_2m?: number;
    apparent_temperature?: number;
    is_day?: number;
    precipitation?: number;
    weather_code?: number;
    wind_speed_10m?: number;
  };
  hourly?: {
    time?: string[];
    temperature_2m?: number[];
    weather_code?: number[];
    precipitation_probability?: number[];
  };
  daily?: {
    time?: string[];
    weather_code?: number[];
    temperature_2m_max?: number[];
    temperature_2m_min?: number[];
    precipitation_probability_max?: number[];
    sunrise?: string[];
    sunset?: string[];
  };
};

/** Slice the hourly arrays down to the next ~24h starting from the current hour. */
function buildHourly(
  hourly: NonNullable<ForecastApiResponse["hourly"]>,
  currentTime: string | undefined,
): WeatherHour[] {
  const times = hourly.time ?? [];
  const temps = hourly.temperature_2m ?? [];
  const codes = hourly.weather_code ?? [];
  const probs = hourly.precipitation_probability ?? [];

  // Find the first hour at or after "now"; Open-Meteo returns from local
  // midnight, so the current hour sits partway through the array.
  let start = 0;
  if (currentTime) {
    const currentHour = currentTime.slice(0, 13); // "YYYY-MM-DDTHH"
    const idx = times.findIndex((t) => t.slice(0, 13) >= currentHour);
    if (idx >= 0) start = idx;
  }

  const hours: WeatherHour[] = [];
  for (let i = start; i < times.length && hours.length < HOURLY_WINDOW; i += 1) {
    const temp = temps[i];
    const code = codes[i];
    if (temp === undefined || code === undefined) continue;
    hours.push({
      time: times[i],
      temp,
      code,
      ...(probs[i] !== undefined ? { precipProb: probs[i] } : {}),
    });
  }
  return hours;
}

function buildDaily(
  daily: NonNullable<ForecastApiResponse["daily"]>,
): WeatherDay[] {
  const dates = daily.time ?? [];
  const codes = daily.weather_code ?? [];
  const maxes = daily.temperature_2m_max ?? [];
  const mins = daily.temperature_2m_min ?? [];
  const probs = daily.precipitation_probability_max ?? [];
  const sunrises = daily.sunrise ?? [];
  const sunsets = daily.sunset ?? [];

  const days: WeatherDay[] = [];
  for (let i = 0; i < dates.length && days.length < FORECAST_DAYS; i += 1) {
    const code = codes[i];
    const max = maxes[i];
    const min = mins[i];
    if (code === undefined || max === undefined || min === undefined) continue;
    days.push({
      date: dates[i],
      code,
      max,
      min,
      ...(probs[i] !== undefined ? { precipProb: probs[i] } : {}),
      ...(sunrises[i] ? { sunrise: sunrises[i] } : {}),
      ...(sunsets[i] ? { sunset: sunsets[i] } : {}),
    });
  }
  return days;
}

/** Fetch current conditions plus an hourly + daily forecast for a coordinate. */
export async function forecast({
  latitude,
  longitude,
  place,
  units,
  stop,
}: {
  latitude: number;
  longitude: number;
  place?: string;
  units: WeatherUnits;
  stop?: AbortSignal;
}): Promise<WeatherSnapshot> {
  const params = new URLSearchParams({
    latitude: String(latitude),
    longitude: String(longitude),
    current:
      "temperature_2m,relative_humidity_2m,apparent_temperature,is_day,precipitation,weather_code,wind_speed_10m",
    hourly: "temperature_2m,weather_code,precipitation_probability",
    daily:
      "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset",
    timezone: "auto",
    forecast_days: String(FORECAST_DAYS),
  });
  if (units.temp === "F") params.set("temperature_unit", "fahrenheit");
  if (units.wind === "mph") params.set("wind_speed_unit", "mph");

  const data = await readOpenMeteo<ForecastApiResponse>(
    openMeteoUrl("forecast", params.toString()),
    stop,
  );
  const current = data.current;
  if (!current || current.temperature_2m === undefined) {
    throw new WeatherServiceError("Its answer had no weather in it.");
  }

  return {
    place,
    latitude,
    longitude,
    timezone: data.timezone ?? "UTC",
    units,
    current: {
      temp: current.temperature_2m,
      apparentTemp: current.apparent_temperature ?? current.temperature_2m,
      humidity: current.relative_humidity_2m ?? 0,
      windSpeed: current.wind_speed_10m ?? 0,
      code: current.weather_code ?? 0,
      isDay: current.is_day !== 0,
      ...(current.precipitation !== undefined
        ? { precipitation: current.precipitation }
        : {}),
    },
    hourly: data.hourly ? buildHourly(data.hourly, current.time) : [],
    daily: data.daily ? buildDaily(data.daily) : [],
  };
}
