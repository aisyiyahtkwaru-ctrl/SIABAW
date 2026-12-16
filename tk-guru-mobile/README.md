# SIABAW — aplikasi guru TK ABA

Aplikasi mobile terpisah untuk absensi, estimasi penghasilan, dan slip gaji pribadi guru TK ABA. Data aplikasi dibaca dari API backend TK ABA dan terikat ke identitas guru pada sesi login.

## Pengembangan web lokal

1. Jalankan backend TK ABA pada `127.0.0.1:3000`.
2. Dari folder `tk-guru-mobile`, jalankan `npm install`, kemudian `npm run start`.
3. Buka alamat Vite yang ditampilkan terminal. Proxy `/api` diarahkan ke backend lokal.

## Logo aplikasi

Logo sumber berada di `../logo tk.png`. Untuk membuat ulang aset login/header,
favicon, ikon homescreen web, launcher Android, dan splash screen, jalankan dari
folder ini pada Windows:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\generate-brand-assets.ps1
npm run android:sync
```

Manifest web menyediakan ikon homescreen. Ikon launcher dan splash screen Android
baru diterapkan setelah APK dibangun ulang dan dipasang di perangkat.

## Build Android

1. Siapkan URL project Supabase dan publishable key, lalu build dengan environment `VITE_SUPABASE_URL` dan `VITE_SUPABASE_PUBLISHABLE_KEY` tersedia pada proses Vite.
2. Jalankan `npx cap add android` sekali, lalu `npx cap sync android`.
3. Buka proyek dengan Android Studio melalui `npx cap open android`.

Debug APK hasil build saat ini berada di `android/app/build/outputs/apk/debug/app-debug.apk`. APK tersebut dibangun dengan konfigurasi API lokal bawaan yang kosong; build ulang dengan URL backend HTTPS sekolah sebelum dipasang untuk pemakaian operasional.

APK berkomunikasi langsung ke Supabase Auth/RPC memakai URL project dan publishable key. Jangan pernah gunakan database password atau `service_role` key di APK.

Untuk akun Admin, Auth email harus sama dengan email akun Admin/Kepala Sekolah pada tabel aplikasi. Untuk akun guru, Auth memakai email internal berdasarkan nomor WhatsApp yang dibuat saat sinkronisasi akun guru. Pembuatan/penautan Auth dilakukan dari server menggunakan `setup-supabase-auth.js`; klien tidak boleh menautkan akun berdasarkan email sendiri.

## API guru

- `POST /api/mobile/auth/login`
- `POST /api/mobile/auth/change-password`
- `GET /api/mobile/auth/me`
- `GET /api/mobile/teacher/attendance?month=YYYY-MM`
- `GET /api/mobile/teacher/payroll?month=YYYY-MM`
- `GET /api/mobile/teacher/slip?month=YYYY-MM`

Endpoint data guru membaca `teacherId` dari sesi, tidak menerima ID guru dari klien, dan merespons tanpa cache. Slip hanya tersedia setelah payroll final. Pencatatan check-in/check-out GPS belum diaktifkan sampai kebijakan jam dan radius lintas unit diputuskan.
