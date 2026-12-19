use std::{
    collections::HashMap,
    fs::{self, File},
    hash::{Hash, Hasher},
    io::{BufReader, Cursor},
    path::{Path, PathBuf},
    sync::Mutex,
    time::UNIX_EPOCH,
};

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use exif::{In, Reader as ExifReader, Tag, Value};
use image::{codecs::jpeg::JpegEncoder, DynamicImage, GenericImageView};
use rayon::prelude::*;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use tauri::{Manager, State};
use walkdir::WalkDir;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PhotoRecord {
    path: String,
    file_name: String,
    captured_at: Option<String>,
    latitude: Option<f64>,
    longitude: Option<f64>,
    altitude: Option<f64>,
    make: Option<String>,
    model: Option<String>,
    width: u32,
    height: u32,
    orientation: u32,
    #[serde(skip_serializing)]
    thumbnail_path: String,
    size: u64,
    modified_ms: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct LibraryStats {
    total: u64,
    located: u64,
    years: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PhotoPage {
    items: Vec<PhotoRecord>,
    total: u64,
    offset: u64,
    limit: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct MapPhotoRecord {
    path: String,
    captured_at: Option<String>,
    latitude: f64,
    longitude: f64,
}

struct AppState {
    database_path: PathBuf,
    thumbnail_directory: PathBuf,
    selected_root: Mutex<Option<PathBuf>>,
}

fn is_supported_photo(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .map(|extension| {
            matches!(
                extension.to_ascii_lowercase().as_str(),
                "jpg" | "jpeg" | "png" | "webp" | "tif" | "tiff"
            )
        })
        .unwrap_or(false)
}

fn initialize_database(path: &Path) -> Result<Connection, String> {
    let connection = Connection::open(path).map_err(|error| error.to_string())?;
    connection
        .execute_batch(
            "
            PRAGMA journal_mode = WAL;
            CREATE TABLE IF NOT EXISTS photos (
                path TEXT PRIMARY KEY,
                root_path TEXT NOT NULL,
                file_name TEXT NOT NULL,
                size INTEGER NOT NULL,
                modified_ms INTEGER NOT NULL,
                captured_at TEXT,
                latitude REAL,
                longitude REAL,
                altitude REAL,
                make TEXT,
                model TEXT,
                width INTEGER NOT NULL,
                height INTEGER NOT NULL,
                orientation INTEGER NOT NULL,
                thumbnail_data TEXT NOT NULL DEFAULT '',
                thumbnail_path TEXT NOT NULL DEFAULT ''
            );
            CREATE INDEX IF NOT EXISTS photos_root_idx ON photos(root_path);
            CREATE INDEX IF NOT EXISTS photos_captured_idx ON photos(captured_at);
            CREATE INDEX IF NOT EXISTS photos_root_captured_idx
                ON photos(root_path, captured_at DESC);
            ",
        )
        .map_err(|error| error.to_string())?;

    let has_thumbnail_path = {
        let mut statement = connection
            .prepare("PRAGMA table_info(photos)")
            .map_err(|error| error.to_string())?;
        let found = statement
            .query_map([], |row| row.get::<_, String>(1))
            .map_err(|error| error.to_string())?
            .filter_map(Result::ok)
            .any(|column| column == "thumbnail_path");
        found
    };
    if !has_thumbnail_path {
        connection
            .execute(
                "ALTER TABLE photos ADD COLUMN thumbnail_path TEXT NOT NULL DEFAULT ''",
                [],
            )
            .map_err(|error| error.to_string())?;
    }
    Ok(connection)
}

fn exif_ascii(exif: &exif::Exif, tag: Tag) -> Option<String> {
    let field = exif.get_field(tag, In::PRIMARY)?;
    match &field.value {
        Value::Ascii(values) => values.first().map(|value| {
            String::from_utf8_lossy(value)
                .trim_matches(char::from(0))
                .trim()
                .to_string()
        }),
        _ => None,
    }
    .filter(|value| !value.is_empty())
}

fn exif_uint(exif: &exif::Exif, tag: Tag) -> Option<u32> {
    exif.get_field(tag, In::PRIMARY)?.value.get_uint(0)
}

fn exif_rational(exif: &exif::Exif, tag: Tag, index: usize) -> Option<f64> {
    let field = exif.get_field(tag, In::PRIMARY)?;
    match &field.value {
        Value::Rational(values) => values.get(index).map(|value| value.to_f64()),
        Value::SRational(values) => values.get(index).map(|value| value.to_f64()),
        _ => None,
    }
}

fn gps_coordinate(exif: &exif::Exif, value_tag: Tag, reference_tag: Tag) -> Option<f64> {
    let degrees = exif_rational(exif, value_tag, 0)?;
    let minutes = exif_rational(exif, value_tag, 1)?;
    let seconds = exif_rational(exif, value_tag, 2)?;
    let reference = exif_ascii(exif, reference_tag)?.to_ascii_uppercase();
    let coordinate = degrees + minutes / 60.0 + seconds / 3600.0;
    Some(if reference == "S" || reference == "W" {
        -coordinate
    } else {
        coordinate
    })
}

fn normalize_exif_datetime(raw: &str) -> Option<String> {
    let bytes = raw.as_bytes();
    if bytes.len() < 19
        || bytes.get(4) != Some(&b':')
        || bytes.get(7) != Some(&b':')
        || bytes.get(10) != Some(&b' ')
    {
        return None;
    }
    Some(format!(
        "{}-{}-{}T{}",
        &raw[0..4],
        &raw[5..7],
        &raw[8..10],
        &raw[11..19]
    ))
}

fn datetime_from_filename(path: &Path) -> Option<String> {
    let stem = path.file_stem()?.to_str()?;
    let candidate = stem.get(0..15)?;
    let bytes = candidate.as_bytes();
    if bytes.get(8) != Some(&b'_')
        || !bytes[..8].iter().all(u8::is_ascii_digit)
        || !bytes[9..].iter().all(u8::is_ascii_digit)
    {
        return None;
    }
    Some(format!(
        "{}-{}-{}T{}:{}:{}",
        &candidate[0..4],
        &candidate[4..6],
        &candidate[6..8],
        &candidate[9..11],
        &candidate[11..13],
        &candidate[13..15]
    ))
}

fn orient_image(image: DynamicImage, orientation: u32) -> DynamicImage {
    match orientation {
        2 => image.fliph(),
        3 => image.rotate180(),
        4 => image.flipv(),
        5 => image.rotate90().fliph(),
        6 => image.rotate90(),
        7 => image.rotate270().fliph(),
        8 => image.rotate270(),
        _ => image,
    }
}

fn thumbnail_cache_path(directory: &Path, source: &Path, modified_ms: i64) -> PathBuf {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    source.to_string_lossy().hash(&mut hasher);
    modified_ms.hash(&mut hasher);
    directory.join(format!("{:016x}.jpg", hasher.finish()))
}

fn make_thumbnail(
    path: &Path,
    orientation: u32,
    thumbnail_directory: &Path,
    modified_ms: i64,
) -> Result<(String, u32, u32), String> {
    let image = image::open(path).map_err(|error| error.to_string())?;
    let image = orient_image(image, orientation);
    let (width, height) = image.dimensions();
    let thumbnail = image.thumbnail(480, 480);
    let mut encoded = Vec::new();
    JpegEncoder::new_with_quality(Cursor::new(&mut encoded), 76)
        .encode_image(&thumbnail)
        .map_err(|error| error.to_string())?;
    let cache_path = thumbnail_cache_path(thumbnail_directory, path, modified_ms);
    fs::write(&cache_path, encoded).map_err(|error| error.to_string())?;
    Ok((cache_path.to_string_lossy().to_string(), width, height))
}

fn inspect_photo(
    path: &Path,
    size: u64,
    modified_ms: i64,
    thumbnail_directory: &Path,
) -> Result<PhotoRecord, String> {
    let exif = File::open(path).ok().and_then(|file| {
        ExifReader::new()
            .read_from_container(&mut BufReader::new(file))
            .ok()
    });

    let orientation = exif
        .as_ref()
        .and_then(|metadata| exif_uint(metadata, Tag::Orientation))
        .unwrap_or(1);
    let captured_at = exif
        .as_ref()
        .and_then(|metadata| exif_ascii(metadata, Tag::DateTimeOriginal))
        .and_then(|value| normalize_exif_datetime(&value))
        .or_else(|| datetime_from_filename(path));
    let latitude = exif
        .as_ref()
        .and_then(|metadata| gps_coordinate(metadata, Tag::GPSLatitude, Tag::GPSLatitudeRef));
    let longitude = exif
        .as_ref()
        .and_then(|metadata| gps_coordinate(metadata, Tag::GPSLongitude, Tag::GPSLongitudeRef));
    let altitude = exif.as_ref().and_then(|metadata| {
        let altitude = exif_rational(metadata, Tag::GPSAltitude, 0)?;
        let below_sea_level = exif_uint(metadata, Tag::GPSAltitudeRef).unwrap_or(0) == 1;
        Some(if below_sea_level { -altitude } else { altitude })
    });
    let make = exif
        .as_ref()
        .and_then(|metadata| exif_ascii(metadata, Tag::Make));
    let model = exif
        .as_ref()
        .and_then(|metadata| exif_ascii(metadata, Tag::Model));
    let (thumbnail_path, width, height) =
        make_thumbnail(path, orientation, thumbnail_directory, modified_ms)?;

    Ok(PhotoRecord {
        path: path.to_string_lossy().to_string(),
        file_name: path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("photo")
            .to_string(),
        captured_at,
        latitude,
        longitude,
        altitude,
        make,
        model,
        width,
        height,
        orientation,
        thumbnail_path,
        size,
        modified_ms,
    })
}

fn photo_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<PhotoRecord> {
    Ok(PhotoRecord {
        path: row.get(0)?,
        file_name: row.get(1)?,
        captured_at: row.get(2)?,
        latitude: row.get(3)?,
        longitude: row.get(4)?,
        altitude: row.get(5)?,
        make: row.get(6)?,
        model: row.get(7)?,
        width: row.get::<_, i64>(8)? as u32,
        height: row.get::<_, i64>(9)? as u32,
        orientation: row.get::<_, i64>(10)? as u32,
        thumbnail_path: row.get(11)?,
        size: row.get::<_, i64>(12)? as u64,
        modified_ms: row.get(13)?,
    })
}

fn cached_photos_for_root(
    connection: &Connection,
    root: &str,
) -> Result<HashMap<String, PhotoRecord>, String> {
    let mut statement = connection
        .prepare(
            "SELECT path, file_name, captured_at, latitude, longitude, altitude, make, model,
                    width, height, orientation, thumbnail_path, size, modified_ms
             FROM photos WHERE root_path = ?1",
        )
        .map_err(|error| error.to_string())?;
    let photos = statement
        .query_map(params![root], photo_from_row)
        .map_err(|error| error.to_string())?
        .filter_map(Result::ok)
        .map(|photo| (photo.path.clone(), photo))
        .collect();
    Ok(photos)
}

fn upsert_photo(connection: &Connection, root: &str, photo: &PhotoRecord) -> Result<(), String> {
    connection
        .execute(
            "INSERT INTO photos (
                path, root_path, file_name, size, modified_ms, captured_at, latitude, longitude,
                altitude, make, model, width, height, orientation, thumbnail_data
                , thumbnail_path
             ) VALUES (
                ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, '', ?15
             )
             ON CONFLICT(path) DO UPDATE SET
                root_path=excluded.root_path, file_name=excluded.file_name, size=excluded.size,
                modified_ms=excluded.modified_ms, captured_at=excluded.captured_at,
                latitude=excluded.latitude, longitude=excluded.longitude,
                altitude=excluded.altitude, make=excluded.make, model=excluded.model,
                width=excluded.width, height=excluded.height,
                orientation=excluded.orientation, thumbnail_data='',
                thumbnail_path=excluded.thumbnail_path",
            params![
                photo.path,
                root,
                photo.file_name,
                photo.size as i64,
                photo.modified_ms,
                photo.captured_at,
                photo.latitude,
                photo.longitude,
                photo.altitude,
                photo.make,
                photo.model,
                photo.width as i64,
                photo.height as i64,
                photo.orientation as i64,
                photo.thumbnail_path,
            ],
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

fn remove_cached_thumbnail(thumbnail_directory: &Path, thumbnail_path: &str) {
    let path = Path::new(thumbnail_path);
    if path.parent() == Some(thumbnail_directory) {
        let _ = fs::remove_file(path);
    }
}

fn library_stats(connection: &Connection, root: &str) -> Result<LibraryStats, String> {
    connection
        .query_row(
            "SELECT COUNT(*),
                    COALESCE(SUM(CASE WHEN latitude IS NOT NULL AND longitude IS NOT NULL
                        THEN 1 ELSE 0 END), 0),
                    COUNT(DISTINCT CASE WHEN captured_at IS NOT NULL
                        THEN substr(captured_at, 1, 4) END)
             FROM photos WHERE root_path = ?1",
            params![root],
            |row| {
                Ok(LibraryStats {
                    total: row.get::<_, i64>(0)? as u64,
                    located: row.get::<_, i64>(1)? as u64,
                    years: row.get::<_, i64>(2)? as u64,
                })
            },
        )
        .map_err(|error| error.to_string())
}

fn photo_page(
    connection: &Connection,
    root: &str,
    offset: u64,
    limit: u64,
) -> Result<PhotoPage, String> {
    let safe_limit = limit.clamp(20, 500);
    let mut statement = connection
        .prepare(
            "SELECT path, file_name, captured_at, latitude, longitude, altitude, make, model,
                    width, height, orientation, thumbnail_path, size, modified_ms
             FROM photos
             WHERE root_path = ?1
             ORDER BY (captured_at IS NULL) ASC, captured_at DESC, file_name DESC
             LIMIT ?2 OFFSET ?3",
        )
        .map_err(|error| error.to_string())?;
    let items = statement
        .query_map(
            params![root, safe_limit as i64, offset as i64],
            photo_from_row,
        )
        .map_err(|error| error.to_string())?
        .filter_map(Result::ok)
        .collect::<Vec<_>>();
    let total = library_stats(connection, root)?.total;
    Ok(PhotoPage {
        items,
        total,
        offset,
        limit: safe_limit,
    })
}

fn scan_directory(
    directory: &Path,
    database_path: &Path,
    thumbnail_directory: &Path,
) -> Result<LibraryStats, String> {
    let root = fs::canonicalize(directory).map_err(|error| error.to_string())?;
    if !root.is_dir() {
        return Err("선택한 경로가 폴더가 아닙니다.".to_string());
    }
    let root_string = root.to_string_lossy().to_string();
    fs::create_dir_all(thumbnail_directory).map_err(|error| error.to_string())?;
    let mut connection = initialize_database(database_path)?;
    let mut cached_photos = cached_photos_for_root(&connection, &root_string)?;
    let mut photos_to_inspect = Vec::new();
    let mut stale_thumbnails = Vec::new();

    for entry in WalkDir::new(&root)
        .follow_links(false)
        .into_iter()
        .filter_map(Result::ok)
        .filter(|entry| entry.file_type().is_file() && is_supported_photo(entry.path()))
    {
        let path = match fs::canonicalize(entry.path()) {
            Ok(path) => path,
            Err(_) => continue,
        };
        let metadata = match fs::metadata(&path) {
            Ok(metadata) => metadata,
            Err(_) => continue,
        };
        let modified_ms = metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|duration| duration.as_millis() as i64)
            .unwrap_or(0);
        let path_string = path.to_string_lossy().to_string();
        match cached_photos.remove(&path_string) {
            Some(cached)
                if cached.size == metadata.len()
                    && cached.modified_ms == modified_ms
                    && !cached.thumbnail_path.is_empty()
                    && Path::new(&cached.thumbnail_path).is_file() => {}
            Some(cached) => {
                if !cached.thumbnail_path.is_empty() {
                    stale_thumbnails.push(cached.thumbnail_path);
                }
                photos_to_inspect.push((path, metadata.len(), modified_ms));
            }
            None => photos_to_inspect.push((path, metadata.len(), modified_ms)),
        }
    }

    let thumbnail_root = thumbnail_directory.to_path_buf();
    let inspected_photos = photos_to_inspect
        .par_iter()
        .filter_map(|(path, size, modified_ms)| {
            match inspect_photo(path, *size, *modified_ms, &thumbnail_root) {
                Ok(photo) => Some(photo),
                Err(error) => {
                    eprintln!("Could not index {}: {error}", path.display());
                    None
                }
            }
        })
        .collect::<Vec<_>>();

    let removed_photos = cached_photos.into_values().collect::<Vec<_>>();
    {
        let transaction = connection
            .transaction()
            .map_err(|error| error.to_string())?;
        for photo in &inspected_photos {
            upsert_photo(&transaction, &root_string, photo)?;
        }
        for photo in &removed_photos {
            transaction
                .execute("DELETE FROM photos WHERE path = ?1", params![photo.path])
                .map_err(|error| error.to_string())?;
        }
        transaction.commit().map_err(|error| error.to_string())?;
    }

    for thumbnail in stale_thumbnails {
        remove_cached_thumbnail(thumbnail_directory, &thumbnail);
    }
    for photo in removed_photos {
        remove_cached_thumbnail(thumbnail_directory, &photo.thumbnail_path);
    }

    let cleared_legacy_thumbnails = connection
        .execute(
            "UPDATE photos SET thumbnail_data = ''
             WHERE root_path = ?1 AND length(thumbnail_data) > 0",
            params![root_string],
        )
        .map_err(|error| error.to_string())?;
    let cache_schema_version = connection
        .query_row("PRAGMA user_version", [], |row| row.get::<_, i64>(0))
        .map_err(|error| error.to_string())?;
    if cleared_legacy_thumbnails > 0 || cache_schema_version < 2 {
        connection
            .execute_batch("PRAGMA user_version = 2; VACUUM")
            .map_err(|error| error.to_string())?;
    }

    library_stats(&connection, &root_string)
}

fn ensure_selected_path(path: &str, state: &AppState) -> Result<PathBuf, String> {
    let candidate = fs::canonicalize(path).map_err(|error| error.to_string())?;
    let selected_root = state
        .selected_root
        .lock()
        .map_err(|_| "사진 폴더 상태를 읽을 수 없습니다.".to_string())?;
    let root = selected_root
        .as_ref()
        .ok_or_else(|| "먼저 사진 폴더를 선택해 주세요.".to_string())?;
    if !candidate.starts_with(root) {
        return Err("선택한 사진 폴더 밖의 파일에는 접근할 수 없습니다.".to_string());
    }
    Ok(candidate)
}

fn selected_root(state: &AppState) -> Result<PathBuf, String> {
    state
        .selected_root
        .lock()
        .map_err(|_| "사진 폴더 상태를 읽을 수 없습니다.".to_string())?
        .clone()
        .ok_or_else(|| "먼저 사진 폴더를 선택해 주세요.".to_string())
}

#[tauri::command]
async fn scan_photos(
    directory: String,
    state: State<'_, AppState>,
) -> Result<LibraryStats, String> {
    let root = fs::canonicalize(&directory).map_err(|error| error.to_string())?;
    let scan_root = root.clone();
    let database_path = state.database_path.clone();
    let thumbnail_directory = state.thumbnail_directory.clone();
    let stats = tauri::async_runtime::spawn_blocking(move || {
        scan_directory(&scan_root, &database_path, &thumbnail_directory)
    })
    .await
    .map_err(|error| error.to_string())??;
    *state
        .selected_root
        .lock()
        .map_err(|_| "사진 폴더 상태를 저장할 수 없습니다.".to_string())? = Some(root);
    Ok(stats)
}

#[tauri::command]
fn get_library_stats(state: State<'_, AppState>) -> Result<LibraryStats, String> {
    let root = selected_root(&state)?;
    let connection = initialize_database(&state.database_path)?;
    library_stats(&connection, &root.to_string_lossy())
}

#[tauri::command]
fn list_photos(offset: u64, limit: u64, state: State<'_, AppState>) -> Result<PhotoPage, String> {
    let root = selected_root(&state)?;
    let root_string = root.to_string_lossy().to_string();
    let connection = initialize_database(&state.database_path)?;
    photo_page(&connection, &root_string, offset, limit)
}

#[tauri::command]
fn list_map_photos(state: State<'_, AppState>) -> Result<Vec<MapPhotoRecord>, String> {
    let root = selected_root(&state)?;
    let connection = initialize_database(&state.database_path)?;
    let mut statement = connection
        .prepare(
            "SELECT path, captured_at, latitude, longitude
             FROM photos
             WHERE root_path = ?1 AND latitude IS NOT NULL AND longitude IS NOT NULL",
        )
        .map_err(|error| error.to_string())?;
    let photos = statement
        .query_map(params![root.to_string_lossy().to_string()], |row| {
            Ok(MapPhotoRecord {
                path: row.get(0)?,
                captured_at: row.get(1)?,
                latitude: row.get(2)?,
                longitude: row.get(3)?,
            })
        })
        .map_err(|error| error.to_string())?
        .filter_map(Result::ok)
        .collect();
    Ok(photos)
}

#[tauri::command]
fn get_photo(path: String, state: State<'_, AppState>) -> Result<PhotoRecord, String> {
    let path = ensure_selected_path(&path, &state)?;
    let connection = initialize_database(&state.database_path)?;
    connection
        .query_row(
            "SELECT path, file_name, captured_at, latitude, longitude, altitude, make, model,
                    width, height, orientation, thumbnail_path, size, modified_ms
             FROM photos WHERE path = ?1",
            params![path.to_string_lossy().to_string()],
            photo_from_row,
        )
        .optional()
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "사진 색인 정보를 찾을 수 없습니다.".to_string())
}

#[tauri::command]
fn load_thumbnail(path: String, state: State<'_, AppState>) -> Result<String, String> {
    let path = ensure_selected_path(&path, &state)?;
    let connection = initialize_database(&state.database_path)?;
    let thumbnail_path = connection
        .query_row(
            "SELECT thumbnail_path FROM photos WHERE path = ?1",
            params![path.to_string_lossy().to_string()],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "썸네일 색인 정보를 찾을 수 없습니다.".to_string())?;
    let thumbnail_path = PathBuf::from(thumbnail_path);
    if thumbnail_path.parent() != Some(state.thumbnail_directory.as_path()) {
        return Err("허용되지 않은 썸네일 경로입니다.".to_string());
    }
    let contents = fs::read(thumbnail_path).map_err(|error| error.to_string())?;
    Ok(format!(
        "data:image/jpeg;base64,{}",
        BASE64.encode(contents)
    ))
}

#[tauri::command]
fn load_photo(path: String, state: State<'_, AppState>) -> Result<String, String> {
    let path = ensure_selected_path(&path, &state)?;
    let mime = match path
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
        .as_str()
    {
        "png" => "image/png",
        "webp" => "image/webp",
        "tif" | "tiff" => "image/tiff",
        _ => "image/jpeg",
    };
    let contents = fs::read(path).map_err(|error| error.to_string())?;
    Ok(format!("data:{mime};base64,{}", BASE64.encode(contents)))
}

fn available_destination(root: &Path, source: &Path) -> Result<PathBuf, String> {
    let file_name = source
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| "파일 이름을 읽을 수 없습니다.".to_string())?;
    let direct = root.join(file_name);
    if !direct.exists() {
        return Ok(direct);
    }
    let stem = source
        .file_stem()
        .and_then(|name| name.to_str())
        .unwrap_or("photo");
    let extension = source
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or("jpg");
    for suffix in 1..10_000 {
        let candidate = root.join(format!("{stem}_{suffix}.{extension}"));
        if !candidate.exists() {
            return Ok(candidate);
        }
    }
    Err("같은 이름의 사진이 너무 많습니다.".to_string())
}

#[tauri::command]
fn import_photos(paths: Vec<String>, state: State<'_, AppState>) -> Result<usize, String> {
    let root = state
        .selected_root
        .lock()
        .map_err(|_| "사진 폴더 상태를 읽을 수 없습니다.".to_string())?
        .clone()
        .ok_or_else(|| "먼저 사진 폴더를 선택해 주세요.".to_string())?;
    let mut imported = 0;
    for source in paths {
        let source = fs::canonicalize(source).map_err(|error| error.to_string())?;
        if !source.is_file() || !is_supported_photo(&source) {
            continue;
        }
        let destination = available_destination(&root, &source)?;
        fs::copy(source, destination).map_err(|error| error.to_string())?;
        imported += 1;
    }
    Ok(imported)
}

#[tauri::command]
fn delete_photo(path: String, state: State<'_, AppState>) -> Result<(), String> {
    let path = ensure_selected_path(&path, &state)?;
    let connection = initialize_database(&state.database_path)?;
    let thumbnail_path = connection
        .query_row(
            "SELECT thumbnail_path FROM photos WHERE path = ?1",
            params![path.to_string_lossy().to_string()],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    trash::delete(&path).map_err(|error| error.to_string())?;
    connection
        .execute(
            "DELETE FROM photos WHERE path = ?1",
            params![path.to_string_lossy().to_string()],
        )
        .map_err(|error| error.to_string())?;
    if let Some(thumbnail_path) = thumbnail_path {
        remove_cached_thumbnail(&state.thumbnail_directory, &thumbnail_path);
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let app_data_directory = app.path().app_data_dir()?;
            fs::create_dir_all(&app_data_directory)?;
            let database_path = app_data_directory.join("memory-map.sqlite3");
            let thumbnail_directory = app_data_directory.join("thumbnails");
            fs::create_dir_all(&thumbnail_directory)?;
            initialize_database(&database_path).map_err(std::io::Error::other)?;
            app.manage(AppState {
                database_path,
                thumbnail_directory,
                selected_root: Mutex::new(None),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            scan_photos,
            get_library_stats,
            list_photos,
            list_map_photos,
            get_photo,
            load_thumbnail,
            load_photo,
            import_photos,
            delete_photo
        ])
        .run(tauri::generate_context!())
        .expect("error while running Memory Map");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_exif_datetime() {
        assert_eq!(
            normalize_exif_datetime("2026:05:02 12:47:41"),
            Some("2026-05-02T12:47:41".to_string())
        );
    }

    #[test]
    fn reads_datetime_from_phone_filename() {
        assert_eq!(
            datetime_from_filename(Path::new("20260502_124742.jpg")),
            Some("2026-05-02T12:47:42".to_string())
        );
    }

    #[test]
    fn paginates_ten_thousand_photos_without_thumbnail_payloads() {
        let database_path = std::env::temp_dir().join(format!(
            "memory-map-pagination-test-{}.sqlite3",
            std::process::id()
        ));
        let root = r"C:\synthetic-memory-map-library";
        let mut connection = initialize_database(&database_path).expect("database should open");
        {
            let transaction = connection.transaction().expect("transaction should start");
            for index in 0..10_000 {
                let photo = PhotoRecord {
                    path: format!(r"{root}\photo-{index:05}.jpg"),
                    file_name: format!("photo-{index:05}.jpg"),
                    captured_at: Some(format!("2026-01-01T{:02}:{:02}:00", index % 24, index % 60)),
                    latitude: Some(37.5 + index as f64 / 1_000_000.0),
                    longitude: Some(127.0 + index as f64 / 1_000_000.0),
                    altitude: None,
                    make: Some("Synthetic".to_string()),
                    model: Some("Scale Test".to_string()),
                    width: 4000,
                    height: 3000,
                    orientation: 1,
                    thumbnail_path: format!(r"C:\cache\{index:05}.jpg"),
                    size: 4_000_000,
                    modified_ms: index,
                };
                upsert_photo(&transaction, root, &photo).expect("photo should insert");
            }
            transaction.commit().expect("transaction should commit");
        }

        let page = photo_page(&connection, root, 4_800, 200).expect("page should load");
        let serialized = serde_json::to_string(&page).expect("page should serialize");
        assert_eq!(page.total, 10_000);
        assert_eq!(page.items.len(), 200);
        assert!(!serialized.contains("thumbnailPath"));
        assert!(!serialized.contains("thumbnailData"));
        assert!(serialized.len() < 100_000);

        drop(connection);
        let _ = fs::remove_file(database_path);
    }

    #[test]
    fn scans_configured_photo_library() {
        let Ok(directory) = std::env::var("MEMORY_MAP_TEST_PHOTOS") else {
            return;
        };
        let database_path =
            std::env::temp_dir().join(format!("memory-map-test-{}.sqlite3", std::process::id()));
        let thumbnail_directory =
            std::env::temp_dir().join(format!("memory-map-thumbnails-test-{}", std::process::id()));
        let stats = scan_directory(Path::new(&directory), &database_path, &thumbnail_directory)
            .expect("the configured photo directory should be indexed");
        let connection = initialize_database(&database_path).expect("database should reopen");
        let root = fs::canonicalize(&directory).expect("photo directory should resolve");
        let cached = cached_photos_for_root(&connection, &root.to_string_lossy())
            .expect("indexed photos should be readable");
        println!(
            "Indexed {} photos; {} include GPS",
            stats.total, stats.located
        );
        assert!(stats.total > 0);
        assert!(cached
            .values()
            .all(|photo| Path::new(&photo.thumbnail_path).is_file()));
        let _ = fs::remove_file(database_path);
        let _ = fs::remove_dir_all(thumbnail_directory);
    }
}
