/* Open-Meteo: finding a place, and its forecast. Every place asked for is
   found, in Los Angeles, and has the same weather. */

const WHERE = { admin1: "California", country: "United States" };

export async function answerWeather(request: Request): Promise<Response> {
  const { hostname, searchParams } = new URL(request.url);
  if (hostname === "geocoding-api.open-meteo.com") {
    const name = searchParams.get("name");
    return Response.json({
      results: [{ name, ...WHERE, latitude: 34.05, longitude: -118.24, timezone: "America/Los_Angeles" }],
    });
  }
  return Response.json(forecast());
}

function forecast() {
  const days = [22, 23, 24, 25, 26, 27, 28].map((day) => `2026-06-${day}`);
  const hours = days.flatMap((day) => Array.from({ length: 24 }, (_, hour) => `${day}T${String(hour).padStart(2, "0")}:00`));
  return {
    timezone: "America/Los_Angeles",
    current: {
      time: "2026-06-22T14:00",
      temperature_2m: 71.6,
      relative_humidity_2m: 58,
      apparent_temperature: 72.4,
      is_day: 1,
      precipitation: 0,
      weather_code: 2,
      wind_speed_10m: 8.3,
    },
    hourly: {
      time: hours,
      temperature_2m: hours.map((_, index) => 62 + (index % 12)),
      weather_code: hours.map(() => 2),
      precipitation_probability: hours.map(() => 10),
    },
    daily: {
      time: days,
      weather_code: [2, 1, 0, 3, 61, 2, 1],
      temperature_2m_max: [74, 76, 79, 73, 68, 71, 75],
      temperature_2m_min: [58, 59, 61, 60, 57, 56, 58],
      precipitation_probability_max: [10, 5, 0, 20, 70, 15, 5],
    },
  };
}
