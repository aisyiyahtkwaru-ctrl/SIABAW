# SIABAW: GitHub Pages + Supabase

## Arsitektur

- GitHub Pages: HTML/CSS/JavaScript admin, aset, dan web aplikasi guru.
- Supabase Auth/RPC: login dan data sekolah dengan penyaringan berdasarkan akun.
- Edge Function `siabaw-api`: pengguna admin, unggah foto privat, validasi GPS,
  dan pemrosesan antrean.
- Supabase Cron: pemanggilan Edge setiap menit untuk sinkronisasi akun guru dan
  pembersihan foto. Berjalan tanpa server Node.js atau komputer lokal aktif.
- Supabase Vault/Secrets: kredensial database dan kunci maintenance.

## Status penerapan

Edge Function sudah aktif dan pekerjaan `siabaw-maintenance` sudah terjadwal.
Pengujian web statis `/SIABAW/` berhasil untuk sesi admin, modul Pengguna, pembuatan
dan perubahan akun sementara, foto, GPS, ekspor Excel, dan logout. Akun sementara
pengujian dihapus kembali.

GitHub menolak aktivasi Pages untuk repository privat pada paket akun saat ini:
`Your current plan does not support GitHub Pages for this repository.`
Repository belum dijadikan publik. Pilihan publik harus disetujui pemilik sebelum
mengaktifkan Pages gratis. Kode publik dapat dibaca orang; data Supabase tetap
memerlukan autentikasi/otorisasi. Batas gratis Supabase tetap mengikuti kuota akun.

## Build dan publikasi

1. GitHub repository variables: `SUPABASE_URL` dan `SUPABASE_PUBLISHABLE_KEY`.
   Kedua nilai adalah konfigurasi browser publik. Jangan masukkan service role
   atau password database sebagai repository variable.
2. Workflow `.github/workflows/pages.yml` membangun `pages-dist` dan mengunggah
   Pages artifact. Aktifkan Pages dengan source **GitHub Actions** setelah syarat
   paket/visibilitas repository terpenuhi. Job publikasi dilewati selama repository
   masih privat; build tetap diperiksa. Pada repository privat dengan paket yang
   mendukung Pages, kondisi job dapat disesuaikan oleh pemilik.
3. Web admin: `https://aisyiyahtkwaru-ctrl.github.io/SIABAW/` setelah deployment
   Pages berhasil. Guru web: alamat sama diikuti `teacher-app/`.
4. Build lokal: `node --env-file=server/.env deploy/build-pages.mjs`.
5. Uji lokal: `node --env-file=server/.env deploy/check-pages.mjs` (memakai Supabase
   nyata; akun admin uji sementara dibuat dan dihapus untuk pemeriksaan CRUD).

## Pembaruan Edge Function

1. `node deploy/prepare-edge.mjs` menghasilkan modul bersama dari sumber server
   yang telah diuji. Folder `shared/` tidak dilacak Git; selalu generate sebelum
   deploy. Jangan mengedit hasil generate secara manual.
2. `npm exec --yes --package=deno -- deno check --node-modules-dir=auto supabase/functions/siabaw-api/index.ts`.
3. `node --env-file=server/.env deploy/publish-edge.mjs` menggunakan token
   pengelolaan lokal dari `tokensupebase_tk.txt`, menerapkan Edge dan jadwal.
   File token tidak pernah diunggah ke GitHub.

Endpoint maintenance menolak permintaan tanpa kunci khusus. Endpoint admin
memverifikasi token dengan Supabase Auth, kemudian memeriksa akun sekolah aktif
dan perannya. Bucket foto tetap privat dengan policy terpisah untuk admin/guru.
Penghapusan foto memeriksa referensi aktif dan memakai Storage API.
