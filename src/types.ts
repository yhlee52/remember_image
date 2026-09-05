export type PhotoRecord = {
  path: string;
  fileName: string;
  capturedAt: string | null;
  latitude: number | null;
  longitude: number | null;
  altitude: number | null;
  make: string | null;
  model: string | null;
  width: number;
  height: number;
  orientation: number;
  size: number;
  modifiedMs: number;
};

export type LibraryStats = {
  total: number;
  located: number;
  years: number;
};

export type PhotoPage = {
  items: PhotoRecord[];
  total: number;
  offset: number;
  limit: number;
};

export type MapPhotoRecord = {
  path: string;
  capturedAt: string | null;
  latitude: number;
  longitude: number;
};

export type ViewMode = "timeline" | "map";
