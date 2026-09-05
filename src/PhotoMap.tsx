import { useEffect, useMemo, useRef } from "react";
import maplibregl, {
  type GeoJSONSource,
  type Map as MapLibreMap,
  type StyleSpecification,
} from "maplibre-gl";
import { layers, namedFlavor } from "@protomaps/basemaps";
import { Protocol } from "pmtiles";
import type { FeatureCollection, Point } from "geojson";
import type { MapPhotoRecord } from "./types";

type PhotoMapProps = {
  photos: MapPhotoRecord[];
  onSelect: (path: string) => void;
};

const mapAsset = (fileName: string) => `${import.meta.env.BASE_URL}maps/${fileName}`;
const pmtilesProtocol = new Protocol();
maplibregl.addProtocol("pmtiles", pmtilesProtocol.tile);

const detailedMapUrl = `pmtiles://${new URL(mapAsset("world-z8.pmtiles"), window.location.href).href}`;
const lightFlavor = namedFlavor("light");
const memoryMapFlavor = {
  ...lightFlavor,
  background: "#f3f0e8",
  earth: "#fffdf7",
  water: "#cfe2e3",
  park_a: "#e8eee1",
  park_b: "#cfdfc3",
  wood_a: "#e7eee0",
  wood_b: "#d2e2ca",
  boundaries: "#b8b3aa",
};

const mapStyle: StyleSpecification = {
  version: 8,
  name: "Memory Map Detailed Offline",
  glyphs: mapAsset("fonts/{fontstack}/{range}.pbf"),
  sprite: mapAsset("sprites/light"),
  sources: {
    basemap: {
      type: "vector",
      url: detailedMapUrl,
      attribution:
        '<a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a> · Protomaps',
    },
  },
  layers: layers("basemap", memoryMapFlavor, { lang: "ko" }) as StyleSpecification["layers"],
};

export default function PhotoMap({ photos, onSelect }: PhotoMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  const locatedPhotos = useMemo(
    () => photos.filter((photo) => photo.latitude !== null && photo.longitude !== null),
    [photos],
  );

  const photoGeoJson = useMemo<FeatureCollection<Point>>(
    () => ({
      type: "FeatureCollection",
      features: locatedPhotos.map((photo, index) => ({
        type: "Feature",
        id: index,
        geometry: {
          type: "Point",
          coordinates: [photo.longitude!, photo.latitude!],
        },
        properties: {
          photoPath: photo.path,
          capturedAt: photo.capturedAt ?? "",
        },
      })),
    }),
    [locatedPhotos],
  );

  useEffect(() => {
    if (!containerRef.current) return;

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: mapStyle,
      center: [127, 36.4],
      zoom: 5.4,
      minZoom: 1.3,
      maxZoom: 18,
      attributionControl: false,
      dragRotate: false,
      pitchWithRotate: false,
    });
    mapRef.current = map;
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    map.addControl(
      new maplibregl.AttributionControl({ compact: true }),
      "bottom-right",
    );

    map.on("load", () => {
      map.addSource("photos", {
        type: "geojson",
        data: photoGeoJson,
        cluster: true,
        clusterMaxZoom: 15,
        clusterRadius: 58,
      });
      map.addLayer({
        id: "cluster-shadow",
        type: "circle",
        source: "photos",
        filter: ["has", "point_count"],
        paint: {
          "circle-color": "rgba(48, 43, 35, 0.14)",
          "circle-radius": ["step", ["get", "point_count"], 26, 10, 32, 50, 39],
          "circle-blur": 0.45,
          "circle-translate": [0, 4],
        },
      });
      map.addLayer({
        id: "clusters",
        type: "circle",
        source: "photos",
        filter: ["has", "point_count"],
        paint: {
          "circle-color": ["step", ["get", "point_count"], "#dd7258", 10, "#c5523e", 50, "#873c31"],
          "circle-radius": ["step", ["get", "point_count"], 23, 10, 29, 50, 36],
          "circle-stroke-width": 3,
          "circle-stroke-color": "#fffaf2",
        },
      });
      map.addLayer({
        id: "cluster-count",
        type: "symbol",
        source: "photos",
        filter: ["has", "point_count"],
        layout: {
          "text-field": ["get", "point_count_abbreviated"],
          "text-size": 14,
          "text-font": ["Open Sans Bold"],
        },
        paint: { "text-color": "#ffffff" },
      });
      map.addLayer({
        id: "photo-points",
        type: "circle",
        source: "photos",
        filter: ["!", ["has", "point_count"]],
        paint: {
          "circle-color": "#dd7258",
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 5, 7, 13, 12],
          "circle-stroke-width": 3,
          "circle-stroke-color": "#fffaf2",
        },
      });

      map.on("click", "clusters", async (event) => {
        const cluster = map.queryRenderedFeatures(event.point, { layers: ["clusters"] })[0];
        if (!cluster || cluster.geometry.type !== "Point") return;
        const clusterId = Number(cluster.properties?.cluster_id);
        const source = map.getSource("photos") as GeoJSONSource;
        const zoom = await source.getClusterExpansionZoom(clusterId);
        map.easeTo({ center: cluster.geometry.coordinates as [number, number], zoom, duration: 650 });
      });

      map.on("click", "photo-points", (event) => {
        const selectedPath = event.features?.[0]?.properties?.photoPath as string | undefined;
        if (selectedPath) onSelectRef.current(selectedPath);
      });

      ["clusters", "photo-points"].forEach((layer) => {
        map.on("mouseenter", layer, () => {
          map.getCanvas().style.cursor = "pointer";
        });
        map.on("mouseleave", layer, () => {
          map.getCanvas().style.cursor = "";
        });
      });

      if (locatedPhotos.length === 1) {
        map.easeTo({
          center: [locatedPhotos[0].longitude!, locatedPhotos[0].latitude!],
          zoom: 12,
          duration: 0,
        });
      } else if (locatedPhotos.length > 1) {
        const bounds = locatedPhotos.reduce(
          (current, photo) => current.extend([photo.longitude!, photo.latitude!]),
          new maplibregl.LngLatBounds(
            [locatedPhotos[0].longitude!, locatedPhotos[0].latitude!],
            [locatedPhotos[0].longitude!, locatedPhotos[0].latitude!],
          ),
        );
        map.fitBounds(bounds, { padding: 90, maxZoom: 10, duration: 0 });
      }
    });

    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, [locatedPhotos, photoGeoJson]);

  return (
    <section className="map-shell" aria-label="사진 지도">
      <div ref={containerRef} className="map-canvas" />
      <div className="map-caption glass-panel">
        <span className="eyebrow">PHOTO MAP</span>
        <strong>{locatedPhotos.length.toLocaleString()}장의 위치 기록</strong>
        <span>원을 누르거나 지도를 확대해 사진 묶음을 펼쳐보세요.</span>
      </div>
      {locatedPhotos.length === 0 && (
        <div className="map-empty glass-panel">
          <strong>위치가 기록된 사진이 없습니다.</strong>
          <span>GPS EXIF가 있는 사진을 추가하면 지도에 나타납니다.</span>
        </div>
      )}
    </section>
  );
}
