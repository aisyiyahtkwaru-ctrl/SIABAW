import { deleteTeacherPhotoObject, storageConfigured } from './teacher-photos.js';

const objectPattern = /^[\w-]+\/[a-f0-9]{64}\.(jpeg|png|webp)$/;
const saveLock = "select pg_advisory_xact_lock(hashtext('tk-aba-relational-save'))";

// Every upload gets a durable 24-hour lease, including an upload whose profile
// save fails. Sharing the save lock prevents deletion racing a repeated upload.
export async function uploadWithPhotoLease(pool, upload) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query(saveLock);
    const photo = await upload();
    const object = photo.slice('/api/teacher-photos/'.length);
    if (!objectPattern.test(object)) throw Error('Lokasi foto guru tidak valid.');
    await client.query(`insert into public.antrean_pembersihan_foto_guru(object_path,not_before)
      values($1,now()+interval '24 hours') on conflict(object_path) do update
      set not_before=excluded.not_before,attempts=0,last_error=null`, [object]);
    await client.query('commit');
    return photo;
  } catch (error) {
    await client.query('rollback').catch(() => {});
    throw error;
  } finally { client.release(); }
}

export async function discoverUnusedPhotos(pool) {
  // Storage is inspected read-only. Files are deleted only through the Storage API.
  const result = await pool.query(`insert into public.antrean_pembersihan_foto_guru(object_path,not_before)
    select o.name,greatest(coalesce(o.updated_at,o.created_at,now())+interval '24 hours',now())
    from storage.objects o where o.bucket_id='foto-guru'
    and o.name ~ '^[A-Za-z0-9_-]+/[a-f0-9]{64}\\.(jpeg|png|webp)$'
    and not exists(select 1 from public.guru g where strpos(g.legacy_fields::text,'/api/teacher-photos/'||o.name)>0)
    and not exists(select 1 from public.cadangan_data_sekolah s where strpos(s.payload::text,'/api/teacher-photos/'||o.name)>0)
    on conflict(object_path) do nothing`);
  return result.rowCount;
}

export async function cleanupTeacherPhotos(pool, { limit = 20, remove = deleteTeacherPhotoObject } = {}) {
  const counts = { deleted: 0, retained: 0, failed: 0 };
  // A bounded batch keeps database connections available to ordinary requests.
  for (let i = 0; i < limit; i++) {
    const client = await pool.connect();
    try {
      await client.query('begin');
      await client.query(saveLock);
      // Saves also lock the school snapshot, including compatibility saves.
      await client.query("select id from public.cadangan_data_sekolah order by id for update");
      const { rows } = await client.query(`select object_path from public.antrean_pembersihan_foto_guru
        where not_before<=now() order by not_before,object_path limit 1 for update skip locked`);
      if (!rows[0]) { await client.query('commit'); break; }
      const object = rows[0].object_path;
      if (!objectPattern.test(object)) throw Error('Lokasi foto antrean tidak valid.');
      const photo = `/api/teacher-photos/${object}`;
      const { rows: refs } = await client.query(`select
        exists(select 1 from public.guru g where strpos(g.legacy_fields::text,$1)>0)
        or exists(select 1 from public.cadangan_data_sekolah s where strpos(s.payload::text,$1)>0) as used`, [photo]);
      if (refs[0].used) {
        await client.query('delete from public.antrean_pembersihan_foto_guru where object_path=$1', [object]);
        counts.retained++;
      } else {
        try {
          await remove(object);
          await client.query('delete from public.antrean_pembersihan_foto_guru where object_path=$1', [object]);
          counts.deleted++;
        } catch {
          // Keep the durable entry; retry with capped exponential backoff.
          await client.query(`update public.antrean_pembersihan_foto_guru set attempts=attempts+1,
            last_error='Storage deletion failed',not_before=now()+make_interval(mins=>least(1440,(5*power(2,least(attempts,8)))::integer))
            where object_path=$1`, [object]);
          counts.failed++;
        }
      }
      await client.query('commit');
    } catch (error) {
      await client.query('rollback').catch(() => {});
      throw error;
    } finally { client.release(); }
  }
  return counts;
}

export function startTeacherPhotoCleanup(pool, { onError = console.error, onRun = console.info } = {}) {
  if (!pool || !storageConfigured()) return;
  let running = false, lastDiscovery = 0;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      if (Date.now() - lastDiscovery >= 24 * 60 * 60 * 1000) {
        await discoverUnusedPhotos(pool);
        lastDiscovery = Date.now();
      }
      const counts = await cleanupTeacherPhotos(pool);
      if (counts.deleted || counts.failed) onRun('Teacher photo cleanup:', counts);
    } catch { onError('Teacher photo cleanup deferred; will retry automatically.'); }
    finally { running = false; }
  };
  const timer = setInterval(run, 60_000);
  timer.unref();
  void run();
  return () => clearInterval(timer);
}
