// Profile photos live in a private bucket, so API-relative URLs from the admin
// cannot be used directly by the browser on port 5173 or by the Android app.
export function createTeacherPhotoLoader(client, { now = Date.now } = {}) {
  let cache = null;
  let version = 0;
  return {
    clear() { cache = null; version++; },
    async load(teacherId) {
      if (!client || !teacherId) { this.clear(); return ''; }
      const requestVersion = version;
      try {
        const { data: object, error } = await client.rpc('client_teacher_photo');
        if (error) throw error;
        if (!object) { cache = null; return ''; }
        const match = String(object).match(/^([\w-]+)\/([a-f0-9]{64})\.(jpeg|png|webp)$/);
        if (!match || match[1] !== teacherId) { cache = null; return ''; }
        if (cache?.teacherId === teacherId && cache.object === object && cache.expiresAt > now() + 300_000) return cache.url;
        const { data, error: signError } = await client.storage.from('foto-guru').createSignedUrl(object, 3600);
        if (signError) throw signError;
        if (!data?.signedUrl || requestVersion !== version) return '';
        cache = { teacherId, object, url: data.signedUrl, expiresAt: now() + 3600_000 };
        return cache.url;
      } catch {
        // Keep an unexpired photo during a transient network failure. Errors
        // loading the picture must never prevent attendance/payroll from loading.
        return requestVersion === version && cache?.teacherId === teacherId && cache.expiresAt > now() ? cache.url : '';
      }
    },
  };
}
