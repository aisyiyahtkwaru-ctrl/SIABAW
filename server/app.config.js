window.TK_ABA_BACKEND = Object.freeze({ enabled: true, url: window.location.origin, version: '20261214-session-fix-3' });
if (window.TK_ABA_BACKEND.enabled) {
  document.documentElement.dataset.tkAbaBackendPending = 'true';
  const style = document.createElement('style');
  style.textContent = `html[data-tk-aba-backend-pending="true"] body{visibility:hidden}html[data-tk-aba-backend-pending="true"] body::before{content:"Memeriksa sesi akun…";visibility:visible;position:fixed;inset:0;z-index:30000;display:grid;place-items:center;background:#f6f4fa;color:#66548a;font:600 15px system-ui,sans-serif}html:has(#backend-login-gate) body::before{display:none}html:has(#backend-login-gate) body{visibility:visible!important}`;
  document.head.append(style);
}
