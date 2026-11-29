// On preview deployments (branches and pull requests), a strip across the top of
// every page says so: previews have their own test database, so live accounts
// don't exist there (INFRASTRUCTURE.md → Deploys).
(() => {
  const live = ["revolutiongame.com", "www.revolutiongame.com", "localhost", "127.0.0.1"];
  if (live.includes(location.hostname)) return;
  const show = () => {
    if (document.getElementById("preview-banner")) return;
    const b = document.createElement("div");
    b.id = "preview-banner";
    b.setAttribute("role", "note");
    b.style.cssText = "background:#2b3a55;color:#e6eeff;padding:.45rem 1rem;font:500 .85rem/1.4 system-ui,sans-serif;" +
      "text-align:center;border-bottom:1px solid #415577;width:100%;box-sizing:border-box;justify-self:stretch;align-self:start;";
    b.innerHTML = 'Preview, test accounts only. Your real account is on <a href="https://revolutiongame.com" style="color:#fff">revolutiongame.com</a>.';
    document.body.prepend(b);
  };
  if (document.body) show(); else document.addEventListener("DOMContentLoaded", show);
})();
