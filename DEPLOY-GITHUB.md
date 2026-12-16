# Publikasi SIABAW dari GitHub

Repository GitHub menyimpan sumber aplikasi. Hosting Node.js menjalankan web
admin, API, sinkronisasi Auth guru, dan pembersihan foto; Supabase tetap digunakan.

1. Masuk ke GitHub menggunakan akun sekolah dan buat repository privat
   `siabaw-admin`.
2. Unggah sumber melalui Git. Pastikan `.gitignore` diterapkan. Jangan mengunggah
   `.env`, `tokensupebase_tk.txt`, hasil ekspor data, log, atau `node_modules`.
   Unggah melalui browser tidak otomatis menerapkan `.gitignore`.
3. Hubungkan repository ke Render melalui **New → Blueprint**. Pilih repository
   yang memiliki `render.yaml` di root.
4. Isi environment Render: `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`,
   `SUPABASE_DATABASE_URL`, dan `SUPABASE_SERVICE_ROLE_KEY`. Masukkan nilainya di
   pengaturan hosting; jangan menaruh kredensial server di repository.
5. Blueprint menggunakan layanan Starter yang berbayar agar worker tetap aktif.
   Tinjau tarif pada Render sebelum membuat layanannya.
6. `APP_ORIGIN` dapat diisi alamat HTTPS final aplikasi. Jika dibiarkan kosong,
   aplikasi memakai origin tempat web dibuka. `HOST=0.0.0.0`, cookie HTTPS, dan
   mode Supabase langsung telah disiapkan dalam blueprint.
7. Database Supabase yang digunakan saat ini sudah memiliki migrasi aplikasi.
   Tidak perlu menjalankan ulang `setup-supabase-auth.js` saat deployment.
8. Setelah layanan aktif, periksa login admin, modul Pengguna, foto guru, dan
   status sinkronisasi. Aplikasi guru web tersedia pada `/teacher-app/`.

Saat ini berkas deployment sudah disiapkan lokal; repository dan layanan hosting
belum dibuat. GitHub Pages saja tidak menjalankan worker Node.js ini.
