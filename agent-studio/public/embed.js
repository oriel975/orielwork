// הטמעה באתר של לקוח: <script src="https://…/embed.js" data-agent="…" data-color="#…" async></script>
(() => {
  const s = document.currentScript;
  const url = new URL('/c/' + encodeURIComponent(s.dataset.agent), s.src).href;
  const color = /^#[0-9a-f]{6}$/i.test(s.dataset.color || '') ? s.dataset.color : '#2b3a8f';
  const n = parseInt(color.slice(1), 16);
  const light = ((n >> 16) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000 > 150;
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'צ\'אט';
  button.setAttribute('aria-expanded', 'false');
  button.style.cssText = `position:fixed;bottom:18px;left:18px;z-index:2147483647;border:0;border-radius:28px;padding:15px 24px;font:600 17px Arial,sans-serif;cursor:pointer;background:${color};color:${light ? '#1c2340' : '#fff'};box-shadow:0 4px 16px rgba(28,35,64,.3)`;
  let frame;
  button.addEventListener('click', () => {
    if (!frame) {
      frame = document.createElement('iframe');
      frame.src = url;
      frame.title = 'צ\'אט עם העסק';
      frame.style.cssText = 'position:fixed;bottom:84px;left:18px;z-index:2147483647;width:min(390px,calc(100vw - 36px));height:min(620px,calc(100vh - 110px));border:0;border-radius:14px;background:#fff;box-shadow:0 10px 40px rgba(28,35,64,.35)';
      frame.hidden = true;
      document.body.append(frame);
    }
    const open = frame.hidden;
    frame.hidden = !open;
    frame.style.display = open ? 'block' : 'none';
    button.textContent = open ? 'סגירה' : 'צ\'אט';
    button.setAttribute('aria-expanded', String(open));
  });
  const mount = () => document.body.append(button);
  document.body ? mount() : addEventListener('DOMContentLoaded', mount);
})();
