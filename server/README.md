# TK ABA backend

Lihat `../BACKEND.md` untuk konfigurasi, penerapan migrasi, dan cara menjalankan server.
# Sinkronisasi akun guru otomatis

Terapkan `node --env-file=.env apply-teacher-auth-sync.js` sebelum menjalankan
server terbaru. Perubahan nama, WhatsApp, tanggal lahir, status, dan arsip guru
dicatat oleh trigger ke `antrean_sinkronisasi_auth_guru` dalam transaksi yang
sama, termasuk simpan melalui RPC Supabase langsung. Server memproses antrean
setiap 15 detik memakai Supabase Admin API. Kunci service role hanya di server.

Akun baru menggunakan WhatsApp dan tanggal lahir YYYYMMDD. Perubahan WhatsApp
atau tanggal lahir memperbarui identitas login dan password sesuai tanggal lahir
terbaru. Perubahan nama/foto tidak mereset password. Akun dengan data tidak lengkap
atau guru nonaktif tidak diizinkan login. Identitas lama dinonaktifkan langsung
selama perubahan diproses. Akun Auth yang tidak dikenal tidak ditautkan berdasarkan
email saja. Percobaan gagal tersimpan dan diulang dengan jeda bertahap; queue tidak
menyimpan password, token, atau kunci. Server perlu aktif untuk memproses antrean.

Modul Pengguna membaca status terverifikasi melalui
`client_teacher_account_sync_status()` dan memperbaruinya setiap 15 detik selama
ada antrean atau kegagalan, ketika halaman aktif dan tidak membuka dialog.
Pemeriksaan/manual drain: `node --env-file=.env run-teacher-auth-sync.js`.
Uji schema terisolasi dengan Auth tiruan:
`node --env-file=.env check-teacher-auth-sync.js`.

# Pembersihan foto guru otomatis

Bucket privat `foto-guru` memakai antrean database untuk menghapus foto yang tidak
digunakan. Terapkan `node --env-file=.env apply-photo-cleanup-migration.js` sebelum
menjalankan server yang diperbarui. Trigger pada tabel `guru` mencatat foto lama
setelah pergantian foto atau penghapusan guru berhasil tersimpan, termasuk melalui
RPC Supabase langsung. Transaksi yang dibatalkan tidak meninggalkan antrean.

Server memeriksa antrean setiap menit dan menemukan file tak terpakai setiap hari.
Unggahan diberi waktu perlindungan 24 jam agar proses simpan yang belum selesai
tidak terganggu. Foto lama umumnya memenuhi syarat setelah satu menit; jika masih
dilindungi oleh unggahan, pembersihan menunggu perlindungan tersebut selesai.
Sebelum menghapus, worker mengunci penyimpanan sekolah dan memeriksa referensi pada
`guru.legacy_fields` serta seluruh snapshot `cadangan_data_sekolah`. File yang
masih digunakan dipertahankan. Penghapusan memakai Storage API, bukan menghapus
baris metadata Storage secara langsung. Kegagalan dicoba ulang dengan jeda
bertahap 5 menit sampai 24 jam; antrean tetap tersedia setelah restart.

Pembersihan awal/manual: `node --env-file=.env run-photo-cleanup.js`.
Pengujian dengan schema database terisolasi dan penghapusan Storage tiruan:
`node --env-file=.env check-photo-cleanup.js`.
Worker hanya berjalan selama server aktif dan kredensial Storage tersedia.
