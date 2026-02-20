import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const server = new McpServer(
  {
    name: "mcp-weather",
    version: "1.0.0",
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

const WeatherInput = z.object({
  city: z.string().min(1, "city is required"),
  units: z.enum(["metric", "imperial"]).optional(),
});

type GeocodeResult = {
  name: string;
  latitude: number;
  longitude: number;
  country: string;
  admin1?: string;
};

async function fetchJson<T>(url: string, timeoutMs = 10000): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) {
      throw new Error(`Request failed: ${res.status} ${res.statusText}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timeout);
  }
}

function formatLocation(result: GeocodeResult): string {
  const parts = [result.name];
  if (result.admin1) parts.push(result.admin1);
  parts.push(result.country);
  return parts.join(", ");
}

server.registerTool(
  "get_weather",
  {
    description: "Get current weather and a short forecast for a city.",
    inputSchema: WeatherInput,
  },
  async (args) => {
    const { city, units } = args ?? {};
    if (!city) {
      return {
        content: [
          {
            type: "text",
            text: "city is required.",
          },
        ],
        isError: true,
      };
    }
    const unitChoice = units ?? "metric";
    const tempUnit = unitChoice === "imperial" ? "fahrenheit" : "celsius";
    const windUnit = unitChoice === "imperial" ? "mph" : "kmh";

    const geocodeUrl =
      "https://geocoding-api.open-meteo.com/v1/search?" +
      new URLSearchParams({
        name: city,
        count: "1",
        language: "en",
        format: "json",
      }).toString();

    const geocode = await fetchJson<{ results?: GeocodeResult[] }>(geocodeUrl);
    const first = geocode.results?.[0];
    if (!first) {
      return {
        content: [
          {
            type: "text",
            text: `No results found for "${city}".`,
          },
        ],
      };
    }

    const forecastUrl =
      "https://api.open-meteo.com/v1/forecast?" +
      new URLSearchParams({
        latitude: String(first.latitude),
        longitude: String(first.longitude),
        current_weather: "true",
        daily:
          "temperature_2m_max,temperature_2m_min,precipitation_sum,weathercode",
        timezone: "auto",
        temperature_unit: tempUnit,
        windspeed_unit: windUnit,
        forecast_days: "3",
      }).toString();

    const forecast = await fetchJson<{
      current_weather?: {
        temperature: number;
        windspeed: number;
        weathercode?: number;
        time: string;
      };
      daily?: {
        time: string[];
        temperature_2m_max: number[];
        temperature_2m_min: number[];
        precipitation_sum: number[];
        weathercode?: number[];
      };
    }>(forecastUrl);

    const location = formatLocation(first);
    const current = forecast.current_weather;

    const lines: string[] = [];
    lines.push(`Location: ${location}`);
    if (current) {
      lines.push(
        `Current: ${current.temperature}° ${tempUnit === "fahrenheit" ? "F" : "C"}, ` +
          `Wind ${current.windspeed} ${windUnit}, Time ${current.time}` +
          (current.weathercode !== undefined
            ? `, Code ${current.weathercode}`
            : "")
      );
    }

    const daily = forecast.daily;
    if (daily && daily.time.length > 0) {
      lines.push("Forecast (next 3 days):");
      for (let i = 0; i < daily.time.length; i += 1) {
        const date = daily.time[i];
        const hi = daily.temperature_2m_max[i];
        const lo = daily.temperature_2m_min[i];
        const precip = daily.precipitation_sum[i];
        const code = daily.weathercode?.[i];
        lines.push(
          `- ${date}: High ${hi}°, Low ${lo}°, Precip ${precip}mm` +
            (code !== undefined ? `, Code ${code}` : "")
        );
      }
    }

    return {
      content: [
        {
          type: "text",
          text: lines.join("\n"),
        },
      ],
    };
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error) => {
  console.error("Fatal error", error);
  process.exit(1);
});
