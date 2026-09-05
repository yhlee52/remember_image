# Map data attribution

Memory Map의 기본 오프라인 배경 지도는 Protomaps Basemap의 전 세계 줌 0~8 PMTiles입니다.

- 지도 본체: `public/maps/world-z8.pmtiles` (`npm run maps:detailed`로 로컬 생성, Git 제외)
- 데이터 시점: OpenStreetMap replication time 2026-08-30 04:00 UTC
- 범위: 전 세계, Web Mercator 줌 0~8
- 구성: 도시, 도로, 철도, 경계, 토지 이용, 수계 등
- 데이터: © OpenStreetMap contributors, ODbL Produced Work
- 타일 생성 및 스타일: Protomaps Basemap v4, BSD-3 / CC0 style
- PMTiles 형식과 도구: Protomaps PMTiles, BSD-3

관련 링크:

- https://www.openstreetmap.org/copyright
- https://docs.protomaps.com/basemaps/downloads
- https://github.com/protomaps/basemaps
- https://github.com/protomaps/PMTiles

MapLibre의 글자와 아이콘은 Protomaps의 오프라인 basemaps-assets를 사용합니다. 글꼴은 SIL Open Font License, 아이콘 원본은 MIT 라이선스입니다.

프로젝트에는 이전 저용량 지도를 재생성할 수 있도록 다음 Natural Earth 자료도 유지합니다.

- Natural Earth vector data, 1:10m
  - 국가 라벨
  - 도·주 경계와 라벨
  - 주요 도시
  - 강과 호수
- `world-atlas`의 Natural Earth 기반 1:10m 국가 TopoJSON

Natural Earth 데이터는 공개 도메인이며 모든 유형의 프로젝트에서 사용할 수 있습니다.

- Website: https://www.naturalearthdata.com/
- Source repository: https://github.com/nvkelso/natural-earth-vector
- Terms of use: https://www.naturalearthdata.com/about/terms-of-use/

`scripts/build-detailed-map.ps1`는 최근 공식 Protomaps 일일 빌드에서 전 세계 줌 0~8을 추출합니다. `scripts/build-map-data.mjs`는 공식 Natural Earth GeoJSON에서 앱에 필요한 속성만 추출하고, 중복 라벨을 제거한 뒤 저용량 자산을 생성합니다.
