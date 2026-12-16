# SIABAW

Info TK, Absen Guru, Dalam Satu Genggaman.

Web administrasi TK ABA dan aplikasi guru menggunakan Supabase untuk database,
autentikasi, serta penyimpanan foto. Server Node.js menyediakan API, sinkronisasi
akun guru otomatis, dan pembersihan foto yang tidak digunakan.

## Pengembangan lokal

1. Pasang Node.js 22 atau versi yang kompatibel.
2. Jalankan `npm --prefix server ci` dan `npm --prefix tk-guru-mobile ci`.
3. Salin `server/.env.example` ke `server/.env`, kemudian isi konfigurasi Supabase.
4. Jalankan `npm --prefix server start` untuk web admin.
5. Jalankan `npm --prefix tk-guru-mobile start` untuk pengembangan aplikasi guru.

Web admin menggunakan `http://localhost:3000`. Aplikasi guru menggunakan alamat
Vite yang ditampilkan terminal. Konfigurasi `.env` dan token lokal tidak dilacak Git.

## Deployment GitHub Pages + Supabase

Panduan: [DEPLOY-GITHUB.md](DEPLOY-GITHUB.md). Web statis dibangun melalui
`deploy/build-pages.mjs`. Supabase Edge Function `siabaw-api` menangani pengelolaan
akun, unggah foto, dan validasi GPS. Supabase Cron memanggil sinkronisasi Auth guru
dan pembersihan foto setiap menit. Server Node.js tidak diperlukan pada deployment
ini; server lokal tetap tersedia untuk pengembangan.

GitHub Pages memerlukan repository publik pada paket GitHub gratis. Publikasi
repository bukan bagian otomatis dari skrip deployment. Data sekolah dan bucket
foto tetap privat di Supabase dan membutuhkan login sesuai izin akun.

## Login administrasi

Admin dan kepala sekolah dapat masuk memakai email atau nama pengguna unik.
Migrasi `202612170007_admin_usernames.sql` menyediakan alias `admin` dan
`kepalasekolah` pada akun yang sudah ada tanpa mengganti password atau status
aktifnya. Akun nonaktif/belum tertaut tetap perlu diaktifkan dan diberi password
melalui modul Pengguna. Nama pengguna dapat diubah pada form akun.

Login username diproses Edge Function dengan verifikasi password Supabase Auth,
pemeriksaan peran/akun aktif, dan batas percobaan masuk. Pembaruan frontend di
GitHub Pages memerlukan Edge Function serta migrasi tersebut sudah diterapkan.

Build hanya menyertakan URL Supabase dan publishable key. Kredensial database,
service-role key, dan kunci pekerjaan terjadwal disimpan pada Supabase Secrets/
Vault. Jangan menjalankan ulang skrip setup/reset akun pada deployment rutin.
