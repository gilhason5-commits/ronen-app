// Print a full HTML document.
// Computers print from a hidden frame in this page, so a pop-up blocker can't stop it.
// iPad and iPhone print from a new window (a frame there can print the page behind it)
// and fall back to the frame if the window is blocked.
// The document prints itself once loaded, and the window stays open until printing is done.

const PRINT_SCRIPT = `<script>(function () {
  var done = false;
  function go() { if (done) return; done = true; setTimeout(function () { window.print(); }, 300); }
  window.addEventListener("load", go);
  setTimeout(go, 1500);
})();</script>`;

const FRAME_ID = "print-html-frame";

function isIOS() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

function withPrintScript(html) {
  const i = html.lastIndexOf("</body>");
  return i === -1 ? html + PRINT_SCRIPT : html.slice(0, i) + PRINT_SCRIPT + html.slice(i);
}

function writeTo(win, html) {
  win.document.open();
  win.document.write(html);
  win.document.close();
}

export function printHtml(html) {
  const doc = withPrintScript(html);

  if (isIOS()) {
    const w = window.open("", "_blank");
    if (w) {
      writeTo(w, doc);
      w.focus();
      return;
    }
  }

  document.getElementById(FRAME_ID)?.remove();
  const frame = document.createElement("iframe");
  frame.id = FRAME_ID;
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;";
  document.body.appendChild(frame);
  writeTo(frame.contentWindow, doc);
}
