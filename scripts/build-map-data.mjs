import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const outputDirectory = join(projectRoot, "public", "maps");
const naturalEarthBase =
  "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson";

const sources = [
  ["country-labels", "ne_10m_admin_0_label_points.geojson"],
  ["admin1-lines", "ne_10m_admin_1_states_provinces_lines.geojson"],
  ["admin1-labels", "ne_10m_admin_1_label_points.geojson"],
  ["cities", "ne_10m_populated_places_simple.geojson"],
  ["rivers", "ne_10m_rivers_lake_centerlines_scale_rank.geojson"],
  ["lakes", "ne_10m_lakes.geojson"],
];

function propertyReader(properties) {
  const normalized = new Map(
    Object.entries(properties ?? {}).map(([key, value]) => [key.toLowerCase(), value]),
  );
  return (...keys) => {
    for (const key of keys) {
      const value = normalized.get(key.toLowerCase());
      if (value !== undefined && value !== null && value !== "") return value;
    }
    return undefined;
  };
}

function numeric(value, fallback = 99) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function roundCoordinates(value) {
  if (!Array.isArray(value)) return value;
  if (typeof value[0] === "number") {
    return value.map((coordinate) => Math.round(coordinate * 100_000) / 100_000);
  }
  return value.map(roundCoordinates);
}

function cleanProperties(layer, properties) {
  const get = propertyReader(properties);
  const name = get("name", "nameascii", "name_en", "sr_subunit", "sr_br_name");
  const localName = get("namepar", "name_local");
  const nameKo = get("name_ko", "nameko");
  const rank = numeric(get("labelrank", "scalerank", "rank_max", "rank"));
  const minZoom = numeric(get("min_zoom", "minzoom"), 0);

  if (layer === "admin1-lines") {
    return { rank: numeric(get("scalerank"), 6) };
  }
  if (layer === "cities") {
    const featureClass = String(get("featurecla") ?? "");
    return {
      name,
      ...(localName ? { localName } : {}),
      ...(nameKo ? { nameKo } : {}),
      rank,
      minZoom,
      population: numeric(get("pop_max", "popmax"), 0),
      capital:
        numeric(get("adm0cap"), 0) === 1
          ? "country"
          : featureClass.includes("Admin-1")
            ? "region"
            : "",
    };
  }
  return {
    key: get("adm1_code", "sr_su_a3", "sr_adm0_a3"),
    name,
    ...(localName ? { localName } : {}),
    ...(nameKo ? { nameKo } : {}),
    rank,
    minZoom,
  };
}

function cleanCollection(layer, collection) {
  let features = collection.features
    .filter((item) => item.geometry)
    .map((item) => ({
      type: "Feature",
      properties: cleanProperties(layer, item.properties),
      geometry: {
        type: item.geometry.type,
        coordinates: roundCoordinates(item.geometry.coordinates),
      },
    }));

  if (layer === "country-labels" || layer === "admin1-labels") {
    const bestLabel = new Map();
    for (const item of features) {
      const key = item.properties.key || item.properties.name;
      if (!key || !item.properties.name) continue;
      const previous = bestLabel.get(key);
      if (!previous || item.properties.rank < previous.properties.rank) {
        bestLabel.set(key, item);
      }
    }
    features = [...bestLabel.values()];
  }

  return {
    type: "FeatureCollection",
    features,
  };
}

async function downloadGeoJson(layer, fileName) {
  const response = await fetch(`${naturalEarthBase}/${fileName}`);
  if (!response.ok) {
    throw new Error(`${fileName}: HTTP ${response.status}`);
  }
  const sourceText = await response.text();
  const cleaned = cleanCollection(layer, JSON.parse(sourceText));
  const outputText = JSON.stringify(cleaned);
  await writeFile(join(outputDirectory, `${layer}.geojson`), outputText);
  console.log(
    `${layer.padEnd(16)} ${cleaned.features.length.toLocaleString().padStart(7)} features  ` +
      `${(sourceText.length / 1_048_576).toFixed(1)} MB -> ${(outputText.length / 1_048_576).toFixed(1)} MB`,
  );
}

await mkdir(outputDirectory, { recursive: true });
for (const source of sources) {
  await downloadGeoJson(...source);
}

await writeFile(
  join(outputDirectory, "metadata.json"),
  JSON.stringify(
    {
      detailedMap: {
        file: "world-z8.pmtiles",
        source: "Protomaps Basemap v4 from OpenStreetMap and Natural Earth",
        note: "Run npm run maps:detailed to refresh this archive.",
      },
      lightweightMap: {
        source: "Natural Earth vector 1:10m",
        repository: "https://github.com/nvkelso/natural-earth-vector",
        generatedAt: new Date().toISOString(),
        license: "Natural Earth data is in the public domain.",
      },
    },
    null,
    2,
  ),
);
