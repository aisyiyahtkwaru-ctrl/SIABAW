let excelLibrary;
function loadExcelLibrary() {
  if (window.ExcelJS) return Promise.resolve(window.ExcelJS);
  if (!excelLibrary) excelLibrary = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = '/assets/exceljs.min.js';
    script.onload = () => resolve(window.ExcelJS);
    script.onerror = () => { script.remove(); excelLibrary = null; reject(Error('Library Excel gagal dimuat. Silakan coba lagi.')); };
    document.head.append(script);
  });
  return excelLibrary;
}

function reportSheet(workbook, name, headers, rows, money = []) {
  const sheet = workbook.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.addRow(headers);
  rows.forEach(row => sheet.addRow(row.map(value => value ?? '')));
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(1, sheet.rowCount), column: headers.length } };
  sheet.getRow(1).height = 30;
  sheet.getRow(1).eachCell(cell => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF276858' } };
    cell.alignment = { vertical: 'middle', wrapText: true };
  });
  sheet.columns.forEach((column, i) => {
    column.width = Math.min(42, Math.max(16, headers[i].length + 3, ...rows.map(row => String(row[i] ?? '').length + 2)));
  });
  money.forEach(index => { sheet.getColumn(index).numFmt = '"Rp" #,##0;[Red]-"Rp" #,##0'; });
  const tones = { Alpa: 'FFA52E4C', Hadir: 'FF207746', Terlambat: 'FF8A5A12', 'Tidak check-out': 'FFA52E4C', 'Sudah check-out': 'FF207746' };
  sheet.eachRow((row, number) => {
    if (number === 1) return;
    row.alignment = { vertical: 'top', wrapText: true };
    row.eachCell(cell => { if (tones[cell.value]) cell.font = { color: { argb: tones[cell.value] }, bold: true }; });
  });
  return sheet;
}

let excelExportBusy = false;
exportCSV = async function (kind = tab) {
  if (excelExportBusy) return;
  excelExportBusy = true;
  try {
    if (!['guru', 'absensi', 'gaji'].includes(kind)) throw Error('Jenis laporan tidak dikenali.');
    const Excel = await loadExcelLibrary();
    const workbook = new Excel.Workbook();
    workbook.creator = schoolRepository.user?.name || 'TK ABA';
    workbook.created = schoolClockNow();
    workbook.title = `${kind} ${unit} ${month}`;
    let suffix = month;
    if (kind === 'guru') {
      const rows = scoped().map(g => [g.nama, g.nip || '', g.nik || '', unit, g.units[0], placement(g).jabatan || '', placement(g).kelas || '', g.status, g.kontak || '', g.email || '']);
      reportSheet(workbook, 'Data Guru', ['Nama guru', 'NIP', 'NIK', 'Unit', 'Unit induk', 'Jabatan', 'Kelas', 'Status', 'Kontak', 'Email'], rows);
      suffix = today();
    } else if (kind === 'gaji') {
      const rows = payPeople().map(g => {
        const p = payData(g), key = keyPay(g);
        return [p.nama, month, p.units.join(' & '), p.pokok, p.tunjangan, p.cut, p.net, allocation(p, unit) ?? 'Belum dialokasikan', db.paid[key] ? 'Dibayar' : db.final[key] ? 'Final' : db.verified5[key]?.snapshot === JSON.stringify(p) ? 'Terverifikasi' : 'Draf'];
      });
      reportSheet(workbook, 'Penggajian', ['Nama guru', 'Periode', 'Unit penugasan', 'Gaji pokok', 'Tunjangan', 'Potongan', 'Gaji bersih', 'Beban unit ' + unit, 'Status'], rows, [4, 5, 6, 7, 8]);
    } else {
      const monthly = tab === 'laporan' || mode === 'calendar' || mode === 'recap' || period55 === 'month';
      const days = monthly ? periodDays() : period55 === 'week' ? dates(date, new Date(Date.parse(date + 'T12:00:00Z') + 6 * 86400000).toISOString().slice(0, 10)) : [date];
      if (!monthly) suffix = days.length === 1 ? date : days[0] + '-sd-' + days[days.length - 1];
      const entries = days.flatMap(d => peopleSlots(d).map(x => ({ ...x, d })));
      const people = [...new Map(entries.map(x => [x.g.id, x.g])).values()];
      const statuses = ['Hadir', 'Terlambat', 'Izin', 'Sakit', 'Cuti', 'Dinas Sekolah', 'Alpa', 'Belum Absen'];
      reportSheet(workbook, 'Ringkasan Absensi', ['Nama guru', 'Unit', ...statuses, 'Sudah check-out', 'Belum check-out', 'Tidak check-out', 'Terverifikasi'], people.map(g => {
        const records = entries.filter(x => x.g.id === g.id);
        return [g.nama, unit, ...statuses.map(s => records.filter(x => x.r.status === s).length), records.filter(x => x.r.pulang).length, records.filter(x => detail55(x.g, x.u, x.d, x.r).out === 'Belum check-out').length, records.filter(x => detail55(x.g, x.u, x.d, x.r).out === 'Tidak check-out').length, records.filter(x => x.r.verified).length];
      }));
      reportSheet(workbook, 'Rincian Absensi', ['Tanggal', 'Nama guru', 'Unit', 'Jadwal masuk', 'Jadwal pulang', 'Masuk', 'Pulang', 'Status masuk', 'Menit terlambat', 'Status pulang', 'Catatan', 'Verifikasi'], entries.map(({g, u, d, r}) => {
        const q = detail55(g, u, d, r);
        const out = q.out === '—' ? r.status === 'Belum Absen' ? 'Belum check-in' : 'Tidak check-out' : q.out;
        return [d, g.nama, u, q.s.start, q.s.end, r.masuk || '', r.pulang || '', r.status, q.late, out, r.ket || '', r.verified ? 'Ya' : 'Tidak'];
      }));
    }
    const bytes = await workbook.xlsx.writeBuffer();
    download(bytes, `tk-aba-${unit}-${kind}-${suffix}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  } catch (error) {
    toast(error.message || 'Laporan Excel gagal dibuat.');
  } finally { excelExportBusy = false; }
};
