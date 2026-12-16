const categories = [
  ['late', 'Terlambat'], ['alpa', 'Alpa'], ['sick', 'Sakit'], ['dinas', 'Dinas Sekolah'],
  ['early', 'Pulang awal (izin)'], ['missing', 'Tidak check-out'], ['permit', 'Izin'],
];
const sum = (items) => items.reduce((total, value) => total + Number(value || 0), 0);
const minutes = (value) => {
  const match = String(value || '').match(/^(\d{1,2}):(\d{2})/);
  return match ? Number(match[1]) * 60 + Number(match[2]) : 0;
};
const unitsAt = (teacher, date) => (teacher.assignmentTimeline || []).filter(item => item.date <= date).sort((a,b) => b.date.localeCompare(a.date))[0]?.units || teacher.assignmentBaseline || teacher.units || [];
const shiftAt = (payload, teacher, unit, date, record) => {
  const settings = payload.settings?.[unit] || {};
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
  const duty = (payload.piket52 || []).find(item => item.id === teacher.id && item.unit === unit && Number(item.weekday) === weekday);
  return { ...settings, ...teacher.shifts?.[unit], ...(duty ? { start: duty.start || settings.piketStart || '06:30' } : {}), ...record.shiftSnapshot };
};
const workingAt = (payload, teacher, unit, date, record) => {
  const schedule = { ...payload.settings?.[unit], ...teacher.shifts?.[unit], ...record.shiftSnapshot };
  return unitsAt(teacher,date).includes(unit) && (!teacher.mulai || teacher.mulai <= date) && (!teacher.archivedAt || date < teacher.archivedAt)
    && Array.isArray(schedule.days) && schedule.days.includes(new Date(`${date}T12:00:00Z`).getUTCDay())
    && !(payload.holidays5 || []).some(day => day.date === date && (day.unit === unit || day.unit === 'Semua' || day.all === true));
};
const storedPayroll = (snapshot) => {
  const extras = snapshot.extra || [];
  const additions = snapshot.additions || extras.filter(item => item.kind === 'Tambah');
  const manualCuts = extras.filter(item => item.kind === 'Potong');
  return {
    ...snapshot,
    // Admin snapshots include additions in tunjangan; expose the base separately
    // so the teacher's itemized slip adds up without counting additions twice.
    tunjangan: Number(snapshot.tunjangan || 0) - (snapshot.additions ? 0 : sum(additions.map(item => item.amount))),
    additions,
    deductions: snapshot.deductions || [...(snapshot.deductions55 || []), ...manualCuts],
    totalDeductions: Number(snapshot.totalDeductions ?? snapshot.cut ?? 0),
  };
};

export function getTeacherAttendance(payload, teacherId, month, clock) {
  const teacher = (payload.people || []).find((person) => person.id === teacherId);
  if (!teacher) return { teacher: null, records: [], schoolDate: clock.school_date, serverNow: clock.server_now };
  const records = Object.entries(payload.attendance5 || {}).flatMap(([date, rows]) =>
    (!month || date.startsWith(month))
      ? Object.entries(rows || {}).filter(([key]) => key.startsWith(`${teacherId}|`)).map(([key, record]) => ({
        date, unit: key.split('|')[1], status: record.status || 'Belum Absen',
        checkIn: record.masuk || null, checkOut: record.pulang || null,
        verified: Boolean(record.verified), note: record.ket || '',
      }))
      : [],
  ).sort((a, b) => b.date.localeCompare(a.date) || a.unit.localeCompare(b.unit));
  return { teacher: { id: teacher.id, name: teacher.nama, units: teacher.units || [] }, records, schoolDate: clock.school_date, serverNow: clock.server_now };
}

export function getTeacherPayroll(payload, teacherId, requestedMonth, clock) {
  const teacher = (payload.people || []).find((person) => person.id === teacherId);
  if (!teacher) return { teacher: null, periods: [], schoolDate: clock.school_date, serverNow: clock.server_now };
  const currentMonth = clock.school_date.slice(0, 7);
  const month = requestedMonth || currentMonth;
  const key = `${month}-${teacherId}`;
  const final = payload.final?.[key] || null;
  const paid = payload.paid?.[key] || null;
  const verified = payload.verified5?.[key] || null;
  const adjustments = payload.adjust5?.[key] || [];
  const salary = (teacher.salaryTimeline || []).filter((item) => item.month <= month).sort((a, b) => b.month.localeCompare(a.month))[0]?.value || teacher.salaryBaseline || teacher;
  const rates = payload.rates || {};
  const latestPolicy = (payload.policies55 || []).filter((item) => item.month <= month).sort((a, b) => b.month.localeCompare(a.month))[0]?.rules || {};
  const counts = Object.fromEntries(categories.map(([id]) => [id, 0]));
  const durations = Object.fromEntries(categories.map(([id]) => [id, 0]));
  for (const [date, rows] of Object.entries(payload.attendance5 || {})) {
    if (!date.startsWith(month)) continue;
    for (const [recordKey, record] of Object.entries(rows || {})) {
      const unit = recordKey.split('|')[1];
      if (!recordKey.startsWith(`${teacherId}|`)) continue;
      const approvedLeave = record.leaveId && (payload.leaves || []).some((leave) => leave.rid === record.leaveId && leave.id === teacherId && leave.status === 'Disetujui' && (!leave.unit || leave.unit === unit) && leave.date <= date && leave.end >= date && leave.kind === record.status);
      if (!record.verified && !approvedLeave) continue;
      if (!workingAt(payload, teacher, unit, date, record)) continue;
      const schedule = shiftAt(payload, teacher, unit, date, record);
      if (record.status === 'Terlambat') { counts.late++; durations.late += Math.max(0, minutes(record.masuk) - minutes(schedule.start || '00:00')); }
      if (record.status === 'Alpa') counts.alpa++;
      if (record.status === 'Sakit') counts.sick++;
      if (record.status === 'Izin') counts.permit++;
      if (record.status === 'Dinas Sekolah') counts.dinas++;
      if (['Hadir', 'Terlambat'].includes(record.status) && !record.pulang && date < clock.school_date && record.missingConfirmed) counts.missing++;
      const earlyApproved = (payload.early55 || []).find((leave) => leave.id === teacherId && leave.unit === unit && leave.date === date && leave.status === 'Disetujui');
      if (['Hadir','Terlambat'].includes(record.status) && earlyApproved && record.pulang && record.pulang < schedule.end && record.pulang >= earlyApproved.time) { counts.early++; durations.early += Math.max(0, minutes(schedule.end) - minutes(record.pulang)); }
    }
  }
  const rules = {
    late: { mode: rates.enabled === false || !Number(rates.late) ? 'Tanpa potongan' : 'Per kejadian', rate: rates.enabled === false ? 0 : Number(rates.late || 0) },
    alpa: { mode: rates.enabled === false || !Number(rates.alpa) ? 'Tanpa potongan' : 'Per kejadian', rate: rates.enabled === false ? 0 : Number(rates.alpa || 0) },
    sick: { mode: 'Tanpa potongan', rate: 0 }, dinas: { mode: 'Tanpa potongan', rate: 0 }, early: { mode: 'Tanpa potongan', rate: 0 },
    missing: { mode: 'Tanpa potongan', rate: 0 }, permit: { mode: 'Tanpa potongan', rate: 0 }, ...latestPolicy,
  };
  const deductions55 = categories.map(([id, label]) => {
    const rule = rules[id] || { mode: 'Belum ditentukan', rate: 0 };
    const amount = rule.mode === 'Per menit' ? durations[id] * Number(rule.rate || 0) : rule.mode === 'Per kejadian' ? counts[id] * Number(rule.rate || 0) : 0;
    return { id, label, count: counts[id], amount, mode: rule.mode, unknown: counts[id] > 0 && (rule.mode === 'Belum ditentukan' || (id === 'late' && rule.mode === 'Per menit' && !durations[id])) };
  });
  const extras = [...(salary.components || teacher.components || []), ...adjustments];
  const additions = extras.filter((item) => item.kind === 'Tambah');
  const manualCuts = extras.filter((item) => item.kind === 'Potong');
  const pokok = Number(salary.pokok ?? teacher.pokok ?? 0);
  const tunjangan = Number(salary.tunjangan ?? teacher.tunjangan ?? 0);
  const totalDeductions = sum([...manualCuts.map((item) => item.amount), ...deductions55.map((item) => item.amount)]);
  const estimate = { pokok, tunjangan, additions: additions.map(({ label, amount }) => ({ label, amount: Number(amount || 0) })), deductions: [...deductions55, ...manualCuts.map(({ label, amount }) => ({ label, amount: Number(amount || 0), mode: 'Per kejadian' }))], deductions55, cut: totalDeductions, totalDeductions, net: pokok + tunjangan + sum(additions.map((item) => item.amount)) - totalDeductions };
  const visible = Boolean(final || verified || month === currentMonth);
  let verifiedSnapshot = null;
  if (verified?.snapshot) { try { verifiedSnapshot = JSON.parse(verified.snapshot); } catch {} }
  const days = new Date(Number(month.slice(0,4)),Number(month.slice(5)),0).getDate();
  const periodUnits = ['TK','PAUD'].filter(unit => Array.from({length:days},(_,i)=>`${month}-${String(i+1).padStart(2,'0')}`).some(date=>unitsAt(teacher,date).includes(unit)));
  return { teacher: { id: teacher.id, name: teacher.nama, units: periodUnits }, month, visible, label: final ? (paid ? 'Dibayar' : 'Final') : verified ? 'Terverifikasi' : 'Estimasi sementara', estimate: visible ? (final || verifiedSnapshot ? storedPayroll(final || verifiedSnapshot) : estimate) : null, slipAvailable: Boolean(final), paymentDate: paid ? (typeof paid === 'string' ? paid : paid.date || null) : null, schoolDate: clock.school_date, serverNow: clock.server_now };
}
