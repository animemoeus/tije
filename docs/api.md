# Dokumentasi API (`https://api.tije.info`)

Dokumen ini menjelaskan kontrak API publik di `https://api.tije.info`. API ini menyediakan data jenis rute, geometri rute, daftar halte, serta stream posisi bus TransJakarta melalui HTTP JSON dan Server-Sent Events (SSE).

## Base URL

```text
https://api.tije.info
```

## Ringkasan Endpoint

| Method | Path                   | Format respons              | Deskripsi                                                      |
| ------ | ---------------------- | --------------------------- | -------------------------------------------------------------- |
| `GET`  | `/`                    | `text/plain; charset=utf-8` | Pengecekan dasar bahwa layanan aktif                           |
| `GET`  | `/health`              | `application/json`          | Status koneksi, sesi layanan, serta jumlah bus dan klien aktif |
| `GET`  | `/route-types`         | `application/json`          | Daftar jenis rute dan jumlah rute pada masing-masing jenis     |
| `GET`  | `/routes`              | `application/json`          | Geometri jalur dan daftar perhentian untuk setiap arah rute    |
| `GET`  | `/stops`               | `application/json`          | Daftar unik halte dan penghentian bus beserta rute yang lewat  |
| `GET`  | `/buses`               | `text/event-stream` (SSE)   | Stream posisi live seluruh bus (`snapshot` awal lalu `delta`)  |
| `GET`  | `/buses/{bus_body_no}` | `text/event-stream` (SSE)   | Stream detail live untuk satu bus tertentu (`bus` dan `gone`)  |

## Konvensi Umum

### CORS

Seluruh endpoint mengembalikan header `Access-Control-Allow-Origin: *` dan `Access-Control-Expose-Headers: *`, sehingga browser dari origin mana pun dapat mengakses API secara langsung.

### Caching

Endpoint statis (`/route-types`, `/routes`, `/stops`) mengirim header `Cache-Control: public, max-age=300, stale-while-revalidate=3600`. Browser menyimpan respons selama 5 menit agar pergantian filter jenis rute tidak mengunduh ulang data yang sama, lalu boleh memakai salinan lama hingga 1 jam sambil memperbarui di latar belakang. Respons error (`400` atau `502`) tidak mengirim header `Cache-Control`.

Endpoint streaming (`/buses`, `/buses/{bus_body_no}`) mengirim header `Cache-Control: no-cache, no-transform` dan `Vary: accept-encoding`. Setiap 15 detik server mengirim komentar keep-alive SSE (`:`) agar koneksi idle tetap terbuka melewati proxy.

### Kompresi SSE

Endpoint `/buses` dan `/buses/{bus_body_no}` memeriksa header request `Accept-Encoding`. Apabila klien mengizinkan `gzip` (tanpa bobot `q=0`), server mengirim header `Content-Encoding: gzip` dan mengompresi stream per chunk agar setiap event langsung diterima klien tanpa menunggu stream selesai.

### Format Error

Error aplikasi pada `/route-types`, `/routes`, dan `/stops` mengembalikan JSON dengan satu field `detail`:

```json
{
  "detail": "pesan error"
}
```

| Status HTTP               | Arti                       | Kapan terjadi                                                               |
| ------------------------- | -------------------------- | --------------------------------------------------------------------------- |
| `400 Bad Request`         | Input query tidak valid    | Nilai parameter `type` tidak ada dalam daftar 7 jenis rute yang dikenal.    |
| `502 Bad Gateway`         | Gagal menghubungi upstream | Layanan sumber data gagal dijangkau, membalas error HTTP, atau tidak valid. |
| `503 Service Unavailable` | Layanan degraded           | Khusus `GET /health` ketika sesi layanan tidak tersedia.                    |

Contoh respons `400 Bad Request`:

```json
{
  "detail": "unknown route type \"Ojek\", expected some of [\"BRT\", \"Angkutan Umum Integrasi\", \"Mikrotrans\", \"Transjabodetabek\", \"Royaltrans\", \"Rusun\", \"Bus Wisata\"]"
}
```

Contoh respons `502 Bad Gateway`:

```json
{
  "detail": "upstream error: HTTP 500 Internal Server Error"
}
```

```json
{
  "detail": "upstream error: response is not JSON"
}
```

## Referensi Endpoint

### 1. `GET /`

Endpoint pengecekan dasar yang selalu membalas teks statis.

#### Contoh Request

```bash
curl -i https://api.tije.info/
```

#### Contoh Response

```http
HTTP/2 200
content-type: text/plain; charset=utf-8
content-length: 12
access-control-allow-origin: *

Hidup Jokowi
```

### 2. `GET /health`

Memeriksa kesiapan layanan dan melaporkan status sesi autentikasi serta jumlah bus dan klien SSE aktif. Endpoint ini tidak pernah mengekspos token sesi.

#### Contoh Request

```bash
curl -i https://api.tije.info/health
```

#### Contoh Response (`200 OK`)

```http
HTTP/2 200
content-type: application/json
access-control-allow-origin: *

{
  "status": "ok",
  "auth": {
    "mode": "guest",
    "logged_in_as": "guest",
    "email": null,
    "has_token": true,
    "valid_until": 1796360631,
    "last_error": null
  },
  "live": {
    "buses": 2551,
    "clients": 3
  }
}
```

#### Contoh Response (`503 Service Unavailable`)

Terjadi ketika layanan tidak dapat memperoleh sesi aktif:

```http
HTTP/2 503
content-type: application/json
access-control-allow-origin: *

{
  "status": "degraded",
  "auth": {
    "mode": "guest",
    "logged_in_as": null,
    "email": null,
    "has_token": false,
    "valid_until": null,
    "last_error": "HTTP 500 {\"message\":\"down\"}"
  },
  "live": {
    "buses": 0,
    "clients": 0
  }
}
```

#### Skema Field

| Field               | Tipe             | Keterangan                                                                      |
| ------------------- | ---------------- | ------------------------------------------------------------------------------- |
| `status`            | `string`         | `"ok"` (HTTP 200) atau `"degraded"` (HTTP 503).                                 |
| `auth.mode`         | `string`         | Selalu `"guest"`.                                                               |
| `auth.logged_in_as` | `string \| null` | `"guest"` setelah sesi aktif, atau `null` jika belum pernah berhasil.           |
| `auth.email`        | `null`           | Selalu `null` (login akun belum tersedia).                                      |
| `auth.has_token`    | `boolean`        | `true` jika token sesi tersedia.                                                |
| `auth.valid_until`  | `number \| null` | Waktu kedaluwarsa token dalam Unix timestamp detik, atau `null`.                |
| `auth.last_error`   | `string \| null` | Pesan kegagalan autentikasi terakhir, atau `null` jika upaya terakhir berhasil. |
| `live.buses`        | `number`         | Jumlah bus pada pembaruan feed terakhir (`0` sebelum data pertama tersedia).    |
| `live.clients`      | `number`         | Jumlah total stream `/buses` dan `/buses/{bus_body_no}` yang sedang terbuka.    |

### 3. `GET /route-types`

Mengembalikan ketujuh jenis rute TransJakarta beserta jumlah masing-masing rutenya.

#### Contoh Request

```bash
curl -s https://api.tije.info/route-types
```

#### Contoh Response (`200 OK`)

```http
HTTP/2 200
content-type: application/json
cache-control: public, max-age=300, stale-while-revalidate=3600
access-control-allow-origin: *

{
  "types": [
    { "type": "BRT", "routes": 31 },
    { "type": "Angkutan Umum Integrasi", "routes": 64 },
    { "type": "Mikrotrans", "routes": 98 },
    { "type": "Transjabodetabek", "routes": 18 },
    { "type": "Royaltrans", "routes": 10 },
    { "type": "Rusun", "routes": 14 },
    { "type": "Bus Wisata", "routes": 3 }
  ]
}
```

#### Contoh Response Error (`502 Bad Gateway`)

```json
{
  "detail": "upstream error: HTTP 502 Bad Gateway"
}
```

#### Skema Field

| Field            | Tipe               | Keterangan                                                                                                                                         |
| ---------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `types`          | `Array<RouteType>` | Selalu berisi 7 entri dalam urutan tetap: `BRT`, `Angkutan Umum Integrasi`, `Mikrotrans`, `Transjabodetabek`, `Royaltrans`, `Rusun`, `Bus Wisata`. |
| `types[].type`   | `string`           | Nama kanonik jenis rute.                                                                                                                           |
| `types[].routes` | `number`           | Jumlah rute yang terdaftar untuk jenis tersebut (termasuk rute yang mungkin dilewati `/routes` bila tidak punya geometri).                         |

### 4. `GET /routes`

Mengembalikan daftar rute beserta geometri jalur (`path`) untuk setiap arah dan daftar halte/stop yang dilayani.

#### Query Parameters

| Parameter | Wajib | Tipe     | Keterangan                                                                                                                                                                                                                                              |
| --------- | ----- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `type`    | Tidak | `string` | Daftar jenis rute dari `/route-types`, dipisah koma (misal `BRT,Mikrotrans`). Pencocokan bersifat case-insensitive, spasi di tiap item di-trim, dan duplikat diabaikan. Jika kosong atau tidak dikirim, backend mengembalikan semua rute (`types: []`). |

#### Contoh Request

Mengambil rute BRT saja:

```bash
curl -s "https://api.tije.info/routes?type=BRT"
```

Mengambil gabungan beberapa jenis rute:

```bash
curl -s "https://api.tije.info/routes?type=BRT,Angkutan%20Umum%20Integrasi"
```

Mengambil seluruh rute tanpa filter:

```bash
curl -s "https://api.tije.info/routes"
```

#### Contoh Response (`200 OK`)

```http
HTTP/2 200
content-type: application/json
cache-control: public, max-age=300, stale-while-revalidate=3600
access-control-allow-origin: *

{
  "types": ["BRT"],
  "routes": [
    {
      "route_code": "1",
      "route_name": "Blok M - Kota",
      "route_type": "BRT",
      "route_color": "D62126",
      "route_text_color": "FFFFFF",
      "directions": [
        {
          "direction": "outbound",
          "trip_id": "1-R13",
          "headsign": "Kali Besar Barat",
          "path": [
            [-6.24324, 106.80175],
            [-6.24325, 106.80216],
            [-6.24324, 106.80227]
          ],
          "stops": [
            {
              "stop_id": "H00014P",
              "name": "Blok M",
              "lat": -6.243312,
              "lon": 106.80175,
              "type": "halte"
            },
            {
              "stop_id": "H00265P",
              "name": "ASEAN",
              "lat": -6.239911,
              "lon": 106.79897,
              "type": "halte"
            }
          ]
        },
        {
          "direction": "inbound",
          "trip_id": "1-R14",
          "headsign": "Blok M",
          "path": [
            [-6.13538, 106.81133],
            [-6.13539, 106.81133],
            [-6.13435, 106.81107]
          ],
          "stops": [
            {
              "stop_id": "H00093P",
              "name": "Kali Besar",
              "lat": -6.135355,
              "lon": 106.81143,
              "type": "halte"
            },
            {
              "stop_id": "H00132P",
              "name": "Museum Sejarah Jakarta",
              "lat": -6.133882,
              "lon": 106.81214,
              "type": "halte"
            }
          ]
        }
      ]
    }
  ]
}
```

Contoh rute dengan arah `loop` (misalnya `type=Bus%20Wisata`):

```json
{
  "types": ["Bus Wisata"],
  "routes": [
    {
      "route_code": "BW1",
      "route_name": "Sejarah Jakarta",
      "route_type": "Bus Wisata",
      "route_color": "003A70",
      "route_text_color": "FFFFFF",
      "directions": [
        {
          "direction": "loop",
          "trip_id": "BW1-L01",
          "headsign": "Sejarah Jakarta",
          "path": [
            [-6.16811, 106.83111],
            [-6.16811, 106.8311]
          ],
          "stops": [
            {
              "stop_id": "B01791P",
              "name": "Juanda Istiqlal",
              "lat": -6.168147,
              "lon": 106.83112,
              "type": "bus_stop"
            }
          ]
        }
      ]
    }
  ]
}
```

#### Contoh Response Error

`400 Bad Request` (jenis rute tidak dikenal):

```json
{
  "detail": "unknown route type \"Ojek\", expected some of [\"BRT\", \"Angkutan Umum Integrasi\", \"Mikrotrans\", \"Transjabodetabek\", \"Royaltrans\", \"Rusun\", \"Bus Wisata\"]"
}
```

`502 Bad Gateway` (gagal mengambil data sumber):

```json
{
  "detail": "upstream error: HTTP 500 Internal Server Error"
}
```

#### Skema Field

| Field                       | Tipe                                | Keterangan                                                                                                     |
| --------------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `types`                     | `Array<string>`                     | Daftar nama kanonik jenis rute yang diminta (mengikuti urutan input). Bernilai `[]` jika `type` tidak diisi.   |
| `routes`                    | `Array<Route>`                      | Daftar rute yang memiliki minimal satu arah, diurutkan secara natural menurut `route_code`.                    |
| `routes[].route_code`       | `string`                            | Kode rute (`1`, `4D`, `JAK.10`, `BW1`).                                                                        |
| `routes[].route_name`       | `string \| null`                    | Nama lengkap rute (misal `"Blok M - Kota"`).                                                                   |
| `routes[].route_type`       | `string \| null`                    | Jenis rute (`"BRT"`, `"Mikrotrans"`, dll.).                                                                    |
| `routes[].route_color`      | `string \| null`                    | Kode warna hex 6 karakter tanpa tanda `#` (misal `"D62126"`).                                                  |
| `routes[].route_text_color` | `string \| null`                    | Kode warna teks hex tanpa tanda `#` (misal `"FFFFFF"`).                                                        |
| `routes[].directions`       | `Array<Direction>`                  | Daftar arah yang tersedia (`outbound`, `inbound`, `loop`), dengan urutan kemunculan mengikuti urutan tersebut. |
| `directions[].direction`    | `"outbound" \| "inbound" \| "loop"` | Jenis arah perjalanan.                                                                                         |
| `directions[].trip_id`      | `string \| null`                    | Identitas trip untuk arah tersebut (formatnya sama dengan `trip_id` pada feed bus live).                       |
| `directions[].headsign`     | `string \| null`                    | Tujuan akhir arah tersebut.                                                                                    |
| `directions[].path`         | `Array<[number, number]>`           | Daftar koordinat lintasan dalam urutan `[lat, lon]`.                                                           |
| `directions[].stops`        | `Array<RouteStop>`                  | Daftar perhentian berurutan sepanjang perjalanan.                                                              |
| `stops[].stop_id`           | `string \| null`                    | Kode unik perhentian (`H00014P`, `B01791P`).                                                                   |
| `stops[].name`              | `string \| null`                    | Nama halte atau penghentian bus.                                                                               |
| `stops[].lat`               | `number`                            | Lintang geografis perhentian.                                                                                  |
| `stops[].lon`               | `number`                            | Bujur geografis perhentian.                                                                                    |
| `stops[].type`              | `string \| null`                    | Jenis titik perhentian, umumnya `"halte"` (BRT) atau `"bus_stop"` (non-BRT).                                   |

#### Aturan Khusus

`path` berbentuk array pasangan `[lat, lon]` dengan pembulatan hingga 6 desimal. Standar GeoJSON memakai urutan `[lon, lat]`, sehingga klien yang menggunakan GeoJSON atau library peta berbasis `[lon, lat]` perlu membalik setiap pasangan koordinat. Jika rute tidak memiliki geometri polyline rinci, `path` diisi garis lurus menghubungkan `[lat, lon]` dari `stops`.

Kode rute (`route_code`) diurutkan secara natural dengan membandingkan segmen angka sebagai bilangan sebelum huruf (`1`, `1A`, `2`, `4D`, `10`, `JAK.2`, `JAK.10`). Stop tanpa koordinat serta rute yang belum memiliki jalur valid dilewati dari array `routes`. Nilai `route_color` dan `route_text_color` dikirim tanpa `#`, sehingga klien perlu menambahkan prefix `#` bila membutuhkan format CSS hex.

### 5. `GET /stops`

Mengembalikan daftar unik halte dan penghentian bus yang dilayani oleh rute pada jenis yang dipilih, beserta seluruh kode rute yang berhenti di tiap titik.

#### Query Parameters

| Parameter | Wajib | Tipe     | Keterangan                                                                                                                             |
| --------- | ----- | -------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `type`    | Tidak | `string` | Sama seperti `GET /routes?type=`: satu atau lebih jenis rute dipisah koma, case-insensitive. Kosong atau tidak ada berarti semua rute. |

#### Contoh Request

```bash
curl -s "https://api.tije.info/stops?type=BRT"
```

```bash
curl -s "https://api.tije.info/stops?type=BRT,Mikrotrans"
```

#### Contoh Response (`200 OK`)

```http
HTTP/2 200
content-type: application/json
cache-control: public, max-age=300, stale-while-revalidate=3600
access-control-allow-origin: *

{
  "types": ["BRT"],
  "stops": [
    {
      "stop_id": "H00265P",
      "name": "ASEAN",
      "lat": -6.239911,
      "lon": 106.79897,
      "type": "halte",
      "routes": ["1", "6V"]
    },
    {
      "stop_id": "H00003P",
      "name": "Ancol",
      "lat": -6.127563,
      "lon": 106.83039,
      "type": "halte",
      "routes": ["5"]
    },
    {
      "stop_id": "B00102P",
      "name": "Balai Kota 1",
      "lat": -6.180598,
      "lon": 106.82847,
      "type": "bus_stop",
      "routes": ["1P", "2Q", "5C"]
    }
  ]
}
```

#### Contoh Response Error

`400 Bad Request`:

```json
{
  "detail": "unknown route type \"Ojek\", expected some of [\"BRT\", \"Angkutan Umum Integrasi\", \"Mikrotrans\", \"Transjabodetabek\", \"Royaltrans\", \"Rusun\", \"Bus Wisata\"]"
}
```

#### Skema Field

| Field             | Tipe             | Keterangan                                                                                                                                                |
| ----------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `types`           | `Array<string>`  | Daftar jenis rute yang diminta (`[]` jika tanpa filter).                                                                                                  |
| `stops`           | `Array<Stop>`    | Daftar perhentian unik, diurutkan secara leksikografis berdasarkan `name`.                                                                                |
| `stops[].stop_id` | `string \| null` | ID perhentian. Jika `stop_id` kosong atau `null`, deduplikasi di server memakai kunci `"<lat>,<lon>"`.                                                    |
| `stops[].name`    | `string \| null` | Nama halte atau perhentian bus.                                                                                                                           |
| `stops[].lat`     | `number`         | Lintang geografis.                                                                                                                                        |
| `stops[].lon`     | `number`         | Bujur geografis.                                                                                                                                          |
| `stops[].type`    | `string \| null` | `"halte"` atau `"bus_stop"`.                                                                                                                              |
| `stops[].routes`  | `Array<string>`  | Daftar kode rute unik (berdasarkan jenis rute yang difilter) yang melewati titik ini, sudah dalam urutan natural karena dikumpulkan dari hasil `/routes`. |

### 6. `GET /buses` (SSE)

Stream Server-Sent Events (`text/event-stream`) untuk posisi seluruh bus aktif. Klien menerima satu payload `snapshot` saat terhubung, diikuti payload `delta` setiap ada perubahan pada salah satu dari 13 field peta.

#### Query Parameters

| Parameter | Wajib | Tipe     | Keterangan                                                                                                                                                                                                                                  |
| --------- | ----- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `routes`  | Tidak | `string` | Daftar `route_code` dipisah koma (misal `1,4D,JAK.10`). Pencocokan bersifat case-insensitive dan spasi di-trim. Jika kosong atau tidak dikirim, backend mengirim seluruh armada kota (~2.500 hingga ~3.900 bus tergantung jam operasional). |

Parameter tambahan seperti `lat`, `lon`, `radius_km`, dan `mode` diterima dan diabaikan oleh server.

#### Mekanisme Streaming

- Pembaruan posisi bus mengalir sekitar setiap 1,5 hingga 2 detik ketika ada perubahan.
- Server tidak melakukan interpolasi koordinat, sehingga animasi perpindahan antar laporan maupun penanda pembaruan GPS (saat `raw_latitude` atau `raw_longitude` berubah) ditangani di sisi klien.
- Event dikirim sebagai event SSE default (tanpa baris `event:`), sehingga langsung diterima oleh `EventSource.onmessage`.
- Jika hanya field non-peta yang berubah (misal `speed` atau `estimated_distance_next_stops`), atau tidak ada bus yang bergerak, tidak ada `delta` yang dikirim.
- Komentar keep-alive (`:`) dikirim setiap 15 detik agar koneksi tetap aktif saat feed sepi.

#### Contoh Request

Dengan `curl`:

```bash
curl -N "https://api.tije.info/buses?routes=1,4D"
```

Dengan kompresi gzip (seperti yang dilakukan browser secara otomatis):

```bash
curl -N --compressed "https://api.tije.info/buses?routes=1"
```

Contoh konsumsi dengan `EventSource` di JavaScript/TypeScript:

```ts
const fleet = new Map<string, Bus>()
const source = new EventSource(
  `https://api.tije.info/buses?routes=${encodeURIComponent('1,4D')}`,
)

source.onmessage = (e) => {
  const msg = JSON.parse(String(e.data)) as
    | { type: 'snapshot'; buses: Array<Bus> }
    | {
        type: 'delta'
        upsert: Array<Partial<Bus> & { bus_body_no: string }>
        remove: Array<string>
      }

  if (msg.type === 'snapshot') {
    fleet.clear()
    for (const b of msg.buses) fleet.set(b.bus_body_no, b)
  } else if (msg.type === 'delta') {
    for (const no of msg.remove) fleet.delete(no)
    for (const u of msg.upsert) {
      fleet.set(u.bus_body_no, { ...fleet.get(u.bus_body_no), ...u } as Bus)
    }
  }
}

// EventSource melakukan retry otomatis saat readyState === CONNECTING.
// Saat state jatuh ke CLOSED, klien dapat menjadwalkan reconnect ulang.
source.onerror = () => {
  if (source.readyState === EventSource.CLOSED) {
    source.close()
    setTimeout(reconnect, 3000)
  }
}
```

#### Contoh Response (`text/event-stream`)

Header respons (ketika klien mengirim `Accept-Encoding: gzip`):

```http
HTTP/2 200
content-type: text/event-stream
cache-control: no-cache, no-transform
vary: accept-encoding
content-encoding: gzip
access-control-allow-origin: *
```

Isi stream (sudah didekompresi):

```text
data: {"type":"snapshot","buses":[{"bearing":221,"bus_body_no":"DMR-250232","latitude":-6.166813,"longitude":106.820832,"next_stop_name":"Monumen Nasional","raw_latitude":-6.166813,"raw_longitude":106.820832,"route_code":"1","route_color":"D62126","route_text_color":"FFFFFF","trip_headsign":"Bundaran Senayan","trip_id":"1-P65","type":"BRT"}]}

data: {"type":"delta","upsert":[{"bus_body_no":"DMR-731","latitude":-6.224144,"longitude":106.805709,"raw_latitude":-6.224144,"raw_longitude":106.805709},{"bearing":353,"bus_body_no":"MYS-18131","latitude":-6.176225,"longitude":106.822719,"raw_latitude":-6.176225,"raw_longitude":106.822719},{"bearing":180,"bus_body_no":"BMP-220999","latitude":-6.1811,"longitude":106.823,"next_stop_name":"Tosari","raw_latitude":-6.1811,"raw_longitude":106.823,"route_code":"1","route_color":"D62126","route_text_color":"FFFFFF","trip_headsign":"Kota","trip_id":"1-R07","type":"BRT"}],"remove":["TJ-001"]}

:
```

Baris `:` pada contoh di atas adalah komentar keep-alive yang dikirim setiap 15 detik.

#### Skema Payload Event

Event `snapshot` merupakan pesan pertama setelah koneksi terbuka:

| Field   | Tipe                | Keterangan                                                                                                          |
| ------- | ------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `type`  | `"snapshot"`        | Penanda payload awal.                                                                                               |
| `buses` | `Array<BusMapItem>` | Seluruh bus yang cocok dengan filter `routes`, diurutkan menurut `bus_body_no`, masing-masing berisi 13 field peta. |

Event `delta` merupakan pesan pembaruan berikutnya:

| Field    | Tipe                                                   | Keterangan                                                                                                                                    |
| -------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `type`   | `"delta"`                                              | Penanda perubahan inkremental.                                                                                                                |
| `upsert` | `Array<Partial<BusMapItem> & { bus_body_no: string }>` | Bus baru dikirim lengkap dengan 13 field peta. Bus yang sudah dikenal hanya mengirim `bus_body_no` ditambah field peta yang nilainya berubah. |
| `remove` | `Array<string>`                                        | Daftar `bus_body_no` yang sudah hilang dari hasil polling terbaru.                                                                            |

Struktur 13 field peta (`BusMapItem`):

| Field              | Tipe                                 | Keterangan                                                                                                                                                   |
| ------------------ | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `bus_body_no`      | `string`                             | Nomor lambung bus (`DMR-250232`, `MYS-18131`).                                                                                                               |
| `route_code`       | `string \| null`                     | Kode rute bus (`"1"`, `"JAK.10"`).                                                                                                                           |
| `trip_id`          | `string \| null`                     | ID trip aktif (cocok dengan `directions[].trip_id` pada `/routes` untuk mencocokkan arah perjalanan).                                                        |
| `trip_headsign`    | `string \| null`                     | Tujuan perjalanan bus saat ini.                                                                                                                              |
| `route_color`      | `string \| null`                     | Hex warna rute tanpa `#`.                                                                                                                                    |
| `route_text_color` | `string \| null`                     | Hex warna teks rute tanpa `#`.                                                                                                                               |
| `type`             | `"BRT" \| "Mikrotrans" \| "Non-BRT"` | Kategori layanan bus yang dinormalisasi menjadi `"BRT"`, `"Mikrotrans"`, atau `"Non-BRT"`.                                                                   |
| `latitude`         | `number \| null`                     | Lintang posisi bus (sudah di-snap ke jalur rute jika tersedia, atau posisi GPS mentah jika tidak; `null` bila kosong/nol).                                   |
| `longitude`        | `number \| null`                     | Bujur posisi bus (sudah di-snap ke jalur rute jika tersedia, atau posisi GPS mentah jika tidak; `null` bila kosong/nol).                                     |
| `raw_latitude`     | `number \| string \| null`           | Nilai `latitude` mentah sebagaimana dilaporkan bus sebelum route-snap.                                                                                       |
| `raw_longitude`    | `number \| string \| null`           | Nilai `longitude` mentah sebagaimana dilaporkan bus sebelum route-snap.                                                                                      |
| `bearing`          | `number \| null`                     | Arah hadap bus dalam derajat (`0` hingga `360`).                                                                                                             |
| `next_stop_name`   | `string \| null`                     | Nama halte berikutnya tanpa prefix kode halte (misal `"H00131P-Monumen Nasional"` menjadi `"Monumen Nasional"`, sedangkan `"Bundaran HI-Astra"` tetap utuh). |

### 7. `GET /buses/{bus_body_no}` (SSE)

Stream Server-Sent Events (`text/event-stream`) untuk mengikuti satu bus secara spesifik dengan detail yang lebih lengkap daripada feed `/buses`, berbagi feed live yang sama dengan `GET /buses`.

#### Path Parameters

| Parameter     | Wajib | Tipe     | Keterangan                                                                                                                                                     |
| ------------- | ----- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bus_body_no` | Ya    | `string` | Nomor lambung bus persis seperti di feed (pencocokan exact / case-sensitive, misal `DMR-250232`). Klien perlu melakukan URL-encoding pada nilai parameter ini. |

#### Jenis Event SSE

Endpoint ini mengirim dua named event sehingga klien perlu memakai `addEventListener` alih-alih `onmessage`. Event `bus` dikirim segera setelah ada data dan setiap kali objek bus tersebut mengalami perubahan pada field mana pun (termasuk field non-peta seperti `estimated_distance_next_stops` atau `speed`), dengan payload objek JSON bus lengkap. Event `gone` dikirim jika `bus_body_no` tidak ditemukan pada pembaruan terbaru dengan payload `{"bus_body_no": "<bus_body_no>"}`, lalu server menutup stream. Klien wajib memanggil `es.close()` pada event `gone` agar browser `EventSource` tidak mencoba menyambung ulang terus-menerus.

#### Contoh Request

Dengan `curl`:

```bash
curl -N "https://api.tije.info/buses/DMR-250232"
```

Contoh konsumsi dengan `EventSource` di JavaScript/TypeScript:

```ts
const busNo = 'DMR-250232'
const es = new EventSource(
  `https://api.tije.info/buses/${encodeURIComponent(busNo)}`,
)

es.addEventListener('bus', (e) => {
  const detail = JSON.parse(e.data)
  console.log('update bus:', detail)
})

es.addEventListener('gone', () => {
  console.log('bus sudah tidak aktif')
  es.close()
})

es.onerror = () => {
  if (es.readyState === EventSource.CLOSED) {
    console.error('koneksi stream terputus')
  }
}
```

#### Contoh Response

Skenario 1, bus aktif dan bergerak (`DMR-250232`), di mana setiap event `bus` selalu membawa objek bus lengkap:

```text
event: bus
data: {"bearing":221,"bus_body_no":"DMR-250232","curr_stops":"","direction":"","distance":0,"estimated_distance_next_stops":1153,"estimated_time_next_stops":0,"latitude":-6.166813,"livery":null,"longitude":106.820832,"next_stop_name":"Monumen Nasional","next_stops":"H00131P-Monumen Nasional","prev_stop_name":"Harmoni Arah Selatan","prev_stops":"H00278P-Harmoni Arah Selatan","raw_latitude":-6.166813,"raw_longitude":106.820832,"route_code":"1","route_color":"D62126","route_name":"Bundaran Senayan","route_text_color":"FFFFFF","speed":0,"stops":[],"timestamp":"0","trip_headsign":"Bundaran Senayan","trip_id":"1-P65","type":"BRT"}

event: bus
data: {"bearing":221,"bus_body_no":"DMR-250232","curr_stops":"","direction":"","distance":0,"estimated_distance_next_stops":1151,"estimated_time_next_stops":0,"latitude":-6.166833,"livery":null,"longitude":106.820836,"next_stop_name":"Monumen Nasional","next_stops":"H00131P-Monumen Nasional","prev_stop_name":"Harmoni Arah Selatan","prev_stops":"H00278P-Harmoni Arah Selatan","raw_latitude":-6.166833,"raw_longitude":106.820836,"route_code":"1","route_color":"D62126","route_name":"Bundaran Senayan","route_text_color":"FFFFFF","speed":0,"stops":[],"timestamp":"0","trip_headsign":"Bundaran Senayan","trip_id":"1-P65","type":"BRT"}
```

Skenario 2, bus tidak ditemukan atau berhenti beroperasi:

```text
event: gone
data: {"bus_body_no":"DOES-NOT-EXIST"}

```

#### Skema Field (`event: bus`)

Selain 13 map fields pada `/buses`, event `bus` menyertakan `prev_stop_name` dan detail operasional tambahan:

| Field                           | Tipe                                 | Keterangan                                                                                                                                          |
| ------------------------------- | ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bus_body_no`                   | `string`                             | Nomor lambung bus.                                                                                                                                  |
| `route_code`                    | `string \| null`                     | Kode rute (`"1"`, `"6V"`, `"JAK.10"`).                                                                                                              |
| `route_name`                    | `string \| null`                     | Nama rute atau tujuan koridor.                                                                                                                      |
| `trip_id`                       | `string \| null`                     | ID trip aktif.                                                                                                                                      |
| `trip_headsign`                 | `string \| null`                     | Tujuan akhir perjalanan.                                                                                                                            |
| `route_color`                   | `string \| null`                     | Kode warna rute hex tanpa `#`.                                                                                                                      |
| `route_text_color`              | `string \| null`                     | Kode warna teks rute hex tanpa `#`.                                                                                                                 |
| `type`                          | `"BRT" \| "Mikrotrans" \| "Non-BRT"` | Tipe layanan hasil normalisasi.                                                                                                                     |
| `latitude`                      | `number \| null`                     | Posisi route-snapped jika tersedia, atau koordinat mentah.                                                                                          |
| `longitude`                     | `number \| null`                     | Posisi route-snapped jika tersedia, atau koordinat mentah.                                                                                          |
| `raw_latitude`                  | `number \| string \| null`           | Lintang GPS mentah yang dilaporkan bus.                                                                                                             |
| `raw_longitude`                 | `number \| string \| null`           | Bujur GPS mentah yang dilaporkan bus.                                                                                                               |
| `snap_latitude`                 | `number \| string \| null`           | Opsional; koordinat lintang hasil snap ke jalur rute bila tersedia.                                                                                 |
| `snap_longitude`                | `number \| string \| null`           | Opsional; koordinat bujur hasil snap ke jalur rute bila tersedia.                                                                                   |
| `bearing`                       | `number \| null`                     | Arah hadap bus (derajat).                                                                                                                           |
| `next_stops`                    | `string \| null`                     | Nilai halte berikutnya lengkap dengan kode (misal `"H00131P-Monumen Nasional"`).                                                                    |
| `next_stop_name`                | `string \| null`                     | Nama halte berikutnya tanpa prefix kode (`"Monumen Nasional"`).                                                                                     |
| `prev_stops`                    | `string \| null`                     | Nilai halte sebelumnya lengkap dengan kode (misal `"H00278P-Harmoni Arah Selatan"`).                                                                |
| `prev_stop_name`                | `string \| null`                     | Nama halte sebelumnya tanpa prefix kode (`"Harmoni Arah Selatan"`).                                                                                 |
| `curr_stops`                    | `string \| null`                     | Informasi halte saat ini (sering kosong `""`).                                                                                                      |
| `estimated_distance_next_stops` | `number \| null`                     | Estimasi jarak ke halte berikutnya dalam meter (misal `1153`).                                                                                      |
| `estimated_time_next_stops`     | `number \| null`                     | Estimasi waktu tempuh dalam feed. Sering bernilai `0` dan tidak dapat diandalkan.                                                                   |
| `speed`                         | `number \| null`                     | Kecepatan kendaraan. Sering bernilai `0`.                                                                                                           |
| `timestamp`                     | `string \| number \| null`           | Stempel waktu dari feed. Sering bernilai `"0"`, sehingga klien disarankan mencatat waktu terima event secara lokal untuk menghitung umur pembaruan. |
| `direction`                     | `string \| null`                     | Field arah mentah (sering `""`).                                                                                                                    |
| `distance`                      | `number \| null`                     | Field jarak mentah (sering `0`).                                                                                                                    |
| `livery`                        | `string \| null`                     | Informasi livery bus (sering `null`).                                                                                                               |
| `stops`                         | `Array<unknown>`                     | Daftar halte pada objek bus (sering `[]`).                                                                                                          |

## Catatan Implementasi Klien

- Urutan koordinat `path` pada `GET /routes` adalah `[lat, lon]`, sedangkan GeoJSON memakai `[lon, lat]`. Balik pasangan koordinat sebelum memasukkannya ke GeoJSON.
- Nilai `route_color` dan `route_text_color` dikirim sebagai kode hex 6 karakter tanpa prefix `#`.
- Pada stream `GET /buses`, reset state lokal setiap kali menerima event `snapshot`, lakukan merge parsial berdasarkan `bus_body_no` untuk setiap item `upsert` pada event `delta`, dan hapus entri pada daftar `remove`.
- Pada stream `GET /buses/{bus_body_no}`, tutup koneksi segera setelah menerima event `gone` agar klien `EventSource` tidak mencoba menyambung ulang terus-menerus.
- Selalu lakukan URL-encoding pada parameter query (`type`, `routes`) maupun path parameter (`bus_body_no`) karena kode rute dan nomor bus dapat berisi spasi, titik, atau tanda hubung.
- Nilai `speed`, `timestamp`, dan `estimated_time_next_stops` sering dikirim sebagai `0` atau `"0"`, sehingga tidak layak dijadikan dasar fitur ETA; catat waktu kedatangan event secara lokal bila ingin menampilkan umur pembaruan.
- Perlakukan seluruh field teks dari API (`name`, `route_name`, `trip_headsign`, `next_stop_name`) sebagai plain text (bukan HTML mentah) saat merendernya di antarmuka pengguna.
