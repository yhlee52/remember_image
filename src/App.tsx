import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import PhotoMap from "./PhotoMap";
import type { LibraryStats, MapPhotoRecord, PhotoPage, PhotoRecord, ViewMode } from "./types";

const LAST_FOLDER_KEY = "memory-map:last-folder";
const PAGE_SIZE = 200;
const EMPTY_STATS: LibraryStats = { total: 0, located: 0, years: 0 };
const EMPTY_PAGE: PhotoPage = { items: [], total: 0, offset: 0, limit: PAGE_SIZE };

function formatDateTime(value: string | null) {
  if (!value) return { date: "날짜 정보 없음", time: "" };
  const [date, time = ""] = value.split("T");
  const [, month, day] = date.split("-");
  return {
    date: `${Number(month)}월 ${Number(day)}일`,
    time: time.slice(0, 5),
  };
}

function yearOf(photo: PhotoRecord) {
  return photo.capturedAt?.slice(0, 4) ?? "날짜 미상";
}

function dateOf(photo: PhotoRecord) {
  return photo.capturedAt?.slice(0, 10) ?? "날짜 미상";
}

function compactPath(path: string) {
  if (path.length < 72) return path;
  return `${path.slice(0, 28)} … ${path.slice(-38)}`;
}

type TimelineProps = {
  photos: PhotoRecord[];
  page: PhotoPage;
  loading: boolean;
  onSelect: (photo: PhotoRecord) => void;
  onPage: (offset: number) => void;
};

function ThumbnailImage({ photo }: { photo: PhotoRecord }) {
  const frameRef = useRef<HTMLSpanElement>(null);
  const [source, setSource] = useState<string | null>(null);

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    let active = true;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        invoke<string>("load_thumbnail", { path: photo.path })
          .then((value) => active && setSource(value))
          .catch(() => active && setSource(null));
      },
      { rootMargin: "500px" },
    );
    observer.observe(frame);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [photo.path]);

  return (
    <span ref={frameRef} className={source ? "thumbnail-frame loaded" : "thumbnail-frame"}>
      {source && <img src={source} alt={photo.fileName} />}
    </span>
  );
}

function Timeline({ photos, page, loading, onSelect, onPage }: TimelineProps) {
  const groups = useMemo(() => {
    const years = new Map<string, Map<string, PhotoRecord[]>>();
    photos.forEach((photo) => {
      const year = yearOf(photo);
      const date = dateOf(photo);
      if (!years.has(year)) years.set(year, new Map());
      const dates = years.get(year)!;
      if (!dates.has(date)) dates.set(date, []);
      dates.get(date)!.push(photo);
    });
    return [...years.entries()];
  }, [photos]);

  return (
    <main className="timeline">
      {groups.map(([year, dates]) => (
        <section className="year-group" key={year}>
          <header className="year-heading">
            <span>{year}</span>
            <small>{[...dates.values()].reduce((count, items) => count + items.length, 0)} PHOTOS</small>
          </header>
          <div className="year-content">
            {[...dates.entries()].map(([date, items]) => {
              const label = formatDateTime(items[0].capturedAt).date;
              return (
                <section className="day-group" key={date}>
                  <div className="day-heading">
                    <h2>{label}</h2>
                    <span>{items.length}장</span>
                  </div>
                  <div className="photo-grid">
                    {items.map((photo) => {
                      const formatted = formatDateTime(photo.capturedAt);
                      return (
                        <button className="photo-card" key={photo.path} onClick={() => onSelect(photo)}>
                          <ThumbnailImage photo={photo} />
                          <span className="photo-overlay">
                            <strong>{formatted.time || "시간 미상"}</strong>
                            <span>{photo.latitude !== null ? "● 위치 기록" : "○ 위치 없음"}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </section>
              );
            })}
          </div>
        </section>
      ))}
      <nav className="page-controls" aria-label="사진 페이지">
        <button
          className="ghost-button"
          disabled={page.offset === 0 || loading}
          onClick={() => onPage(Math.max(0, page.offset - page.limit))}
        >
          ← 이전 {page.limit}장
        </button>
        <span>
          {page.total === 0 ? 0 : page.offset + 1}–{Math.min(page.offset + photos.length, page.total)} / {page.total.toLocaleString()}장
        </span>
        <button
          className="ghost-button"
          disabled={page.offset + photos.length >= page.total || loading}
          onClick={() => onPage(page.offset + page.limit)}
        >
          다음 {page.limit}장 →
        </button>
      </nav>
    </main>
  );
}

type PreviewProps = {
  photo: PhotoRecord;
  onClose: () => void;
  onDeleted: () => Promise<void>;
};

function Preview({ photo, onClose, onDeleted }: PreviewProps) {
  const [source, setSource] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    invoke<string>("load_photo", { path: photo.path })
      .then((value) => active && setSource(value))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [photo]);

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [onClose]);

  const remove = async () => {
    if (!window.confirm("이 사진을 운영체제 휴지통으로 이동할까요?")) return;
    setDeleting(true);
    try {
      await invoke("delete_photo", { path: photo.path });
      await onDeleted();
      onClose();
    } finally {
      setDeleting(false);
    }
  };

  const formatted = formatDateTime(photo.capturedAt);
  return (
    <div className="preview-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <article className="preview-dialog" role="dialog" aria-modal="true" aria-label={photo.fileName}>
        <div className="preview-image-wrap">
          {source && <img className={loading ? "loading" : ""} src={source} alt={photo.fileName} />}
          {loading && <span className="preview-loading">원본 불러오는 중…</span>}
        </div>
        <aside className="preview-details">
          <button className="close-button" onClick={onClose} aria-label="닫기">×</button>
          <span className="eyebrow">MEMORY DETAIL</span>
          <h2>{formatted.date}</h2>
          <p className="detail-time">{formatted.time || "촬영 시간 미상"}</p>
          <dl>
            <div><dt>파일</dt><dd>{photo.fileName}</dd></div>
            <div><dt>카메라</dt><dd>{[photo.make, photo.model].filter(Boolean).join(" ") || "정보 없음"}</dd></div>
            <div><dt>크기</dt><dd>{photo.width.toLocaleString()} × {photo.height.toLocaleString()}</dd></div>
            <div><dt>위치</dt><dd>{photo.latitude !== null && photo.longitude !== null ? `${photo.latitude.toFixed(5)}, ${photo.longitude.toFixed(5)}` : "GPS 정보 없음"}</dd></div>
          </dl>
          <button className="danger-button" disabled={deleting} onClick={remove}>
            {deleting ? "이동 중…" : "휴지통으로 이동"}
          </button>
        </aside>
      </article>
    </div>
  );
}

export default function App() {
  const [folderPath, setFolderPath] = useState(() => localStorage.getItem(LAST_FOLDER_KEY) ?? "");
  const [page, setPage] = useState<PhotoPage>(EMPTY_PAGE);
  const [stats, setStats] = useState<LibraryStats>(EMPTY_STATS);
  const [mapPhotos, setMapPhotos] = useState<MapPhotoRecord[] | null>(null);
  const [view, setView] = useState<ViewMode>("timeline");
  const [selectedPhoto, setSelectedPhoto] = useState<PhotoRecord | null>(null);
  const [scanning, setScanning] = useState(false);
  const [loadingPage, setLoadingPage] = useState(false);
  const [loadingMap, setLoadingMap] = useState(false);
  const [message, setMessage] = useState("사진 폴더를 선택해 주세요.");

  const loadPage = async (offset: number) => {
    setLoadingPage(true);
    try {
      const nextPage = await invoke<PhotoPage>("list_photos", { offset, limit: PAGE_SIZE });
      setPage(nextPage);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } finally {
      setLoadingPage(false);
    }
  };

  const refreshIndexedLibrary = async (preferredOffset = page.offset) => {
    const nextStats = await invoke<LibraryStats>("get_library_stats");
    setStats(nextStats);
    const lastPageOffset = Math.max(0, Math.floor(Math.max(0, nextStats.total - 1) / PAGE_SIZE) * PAGE_SIZE);
    await loadPage(Math.min(preferredOffset, lastPageOffset));
    setMapPhotos(null);
  };

  const scan = async (directory = folderPath) => {
    if (!directory) return;
    setScanning(true);
    setMessage("변경된 사진을 찾고 색인을 갱신하고 있습니다…");
    try {
      const result = await invoke<LibraryStats>("scan_photos", { directory });
      setStats(result);
      await loadPage(0);
      setMapPhotos(null);
      setMessage(`${result.total.toLocaleString()}장의 사진 색인이 준비되었습니다.`);
      localStorage.setItem(LAST_FOLDER_KEY, directory);
    } catch (error) {
      setPage(EMPTY_PAGE);
      setStats(EMPTY_STATS);
      setMapPhotos(null);
      setMessage(`폴더를 읽지 못했습니다: ${String(error)}`);
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    if (folderPath) void scan(folderPath);
    // The persisted folder is intentionally scanned only once on startup.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (view !== "map" || !folderPath || mapPhotos !== null || loadingMap || scanning) return;
    setLoadingMap(true);
    invoke<MapPhotoRecord[]>("list_map_photos")
      .then(setMapPhotos)
      .catch((error) => {
        setMapPhotos([]);
        setMessage(`지도 위치를 읽지 못했습니다: ${String(error)}`);
      })
      .finally(() => setLoadingMap(false));
  }, [folderPath, loadingMap, mapPhotos, scanning, view]);

  const chooseFolder = async () => {
    const selected = await open({ directory: true, multiple: false, title: "사진 폴더 선택" });
    if (typeof selected !== "string") return;
    setFolderPath(selected);
    await scan(selected);
  };

  const importPhotos = async () => {
    if (!folderPath) return chooseFolder();
    const selected = await open({
      directory: false,
      multiple: true,
      title: "보관함에 추가할 사진 선택",
      filters: [{ name: "사진", extensions: ["jpg", "jpeg", "png", "webp", "tif", "tiff"] }],
    });
    if (!selected) return;
    const paths = Array.isArray(selected) ? selected : [selected];
    const count = await invoke<number>("import_photos", { paths });
    setMessage(`${count}장의 사진을 보관함에 복사했습니다.`);
    await scan(folderPath);
  };

  const openMapPhoto = async (path: string) => {
    try {
      setSelectedPhoto(await invoke<PhotoRecord>("get_photo", { path }));
    } catch (error) {
      setMessage(`사진 정보를 읽지 못했습니다: ${String(error)}`);
    }
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand-block">
          <span className="brand-mark">M</span>
          <div><strong>Memory Map</strong><span>시간과 장소로 다시 만나는 사진</span></div>
        </div>
        <nav className="view-switcher" aria-label="보기 방식">
          <button className={view === "timeline" ? "active" : ""} onClick={() => setView("timeline")}>타임라인</button>
          <button className={view === "map" ? "active" : ""} onClick={() => setView("map")}>지도</button>
        </nav>
        <div className="top-actions">
          <button className="ghost-button" onClick={() => scan()} disabled={!folderPath || scanning}>{scanning ? "읽는 중…" : "새로고침"}</button>
          <button className="primary-button" onClick={importPhotos}>＋ 사진 추가</button>
        </div>
      </header>

      <section className="library-bar">
        <button className="folder-button" onClick={chooseFolder} title={folderPath || "사진 폴더 선택"}>
          <span className="folder-icon">⌂</span>
          <span><small>LOCAL LIBRARY</small><strong>{folderPath ? compactPath(folderPath) : "사진 폴더 선택"}</strong></span>
        </button>
        <div className="library-stats">
          <div><strong>{stats.total.toLocaleString()}</strong><span>전체 사진</span></div>
          <div><strong>{stats.located.toLocaleString()}</strong><span>위치 기록</span></div>
          <div><strong>{stats.years.toLocaleString()}</strong><span>기록된 연도</span></div>
        </div>
        <p className={scanning ? "status scanning" : "status"}>{message}</p>
      </section>

      {!folderPath ? (
        <main className="welcome">
          <div className="welcome-orbit"><span>◎</span></div>
          <span className="eyebrow">YOUR PRIVATE PHOTO ATLAS</span>
          <h1>사진이 머문 시간과<br />장소를 펼쳐보세요.</h1>
          <p>원본은 그대로 둔 채, 촬영 시간과 GPS 정보만 로컬에서 읽습니다.</p>
          <button className="primary-button large" onClick={chooseFolder}>사진 폴더 선택하기</button>
        </main>
      ) : stats.total === 0 && !scanning ? (
        <main className="empty-library">
          <span>◇</span>
          <h1>표시할 사진이 없습니다.</h1>
          <p>선택한 폴더에 JPG, PNG, WebP 또는 TIFF 사진을 넣고 새로고침해 주세요.</p>
        </main>
      ) : view === "timeline" ? (
        <Timeline
          photos={page.items}
          page={page}
          loading={loadingPage}
          onSelect={setSelectedPhoto}
          onPage={(offset) => void loadPage(offset)}
        />
      ) : loadingMap || mapPhotos === null ? (
        <main className="empty-library">
          <span>◎</span>
          <h1>지도 위치를 준비하고 있습니다.</h1>
          <p>썸네일 없이 가벼운 좌표 정보만 읽는 중입니다.</p>
        </main>
      ) : (
        <PhotoMap photos={mapPhotos} onSelect={(path) => void openMapPhoto(path)} />
      )}

      {selectedPhoto && (
        <Preview
          photo={selectedPhoto}
          onClose={() => setSelectedPhoto(null)}
          onDeleted={() => refreshIndexedLibrary()}
        />
      )}
    </div>
  );
}
