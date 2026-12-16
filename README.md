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

## Deployment

Panduan: [DEPLOY-GITHUB.md](DEPLOY-GITHUB.md). Blueprint hosting Node.js tersedia
di [render.yaml](render.yaml). GitHub menyimpan kode; layanan hosting perlu dibuat
dan dikonfigurasi sebelum aplikasi tersedia online. Blueprint memakai layanan
Render Starter berbayar agar worker sinkronisasi tetap berjalan.

Kredensial database dan service-role key hanya diatur pada environment server.
Jangan menjalankan ulang skrip setup/reset akun pada deployment rutin.
