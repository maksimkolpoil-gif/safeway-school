const KEY = "sw_cookie_ok";

function banner() {
  return document.getElementById("cookieBanner");
}

function hideBanner() {
  const box = banner();
  if (box) box.hidden = true;
}

function showBanner() {
  const box = banner();
  if (!box) return;
  if (localStorage.getItem(KEY) === "1") {
    hideBanner();
    return;
  }
  box.hidden = false;
}

document.addEventListener("DOMContentLoaded", () => {
  showBanner();
  document.querySelector("[data-cookie-ok]")?.addEventListener("click", () => {
    localStorage.setItem(KEY, "1");
    hideBanner();
  });
});
