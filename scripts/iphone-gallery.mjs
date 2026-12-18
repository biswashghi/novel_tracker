// One spread in iPhone 14 Plus points. Only the print layer is drawn here.
// App content, including the badge detail, comes from simulator screenshots.
import { chromium } from "@playwright/test";
import sharp from "sharp";

const width = 428;
const height = 926;
const scale = 3;
const art = `<svg viewBox="0 0 1284 926" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="silk">
      <stop stop-color="#932318"/><stop offset=".25" stop-color="#dd4023"/>
      <stop offset=".53" stop-color="#a82818"/><stop offset=".81" stop-color="#dc462a"/>
      <stop offset="1" stop-color="#b0200e"/>
    </linearGradient>
  </defs>
  <path fill="url(#silk)" d="M330 802 C445 803 361 686 473 692 S786 753 850 586
    C924 483 829 268 998 302 C1080 319 1094 369 1174 360 Q1271 344 1215 280
    Q1259 336 1175 349 C1098 361 1083 318 998 289 C827 233 905 483 833 569
    C791 714 635 675 473 668 C352 661 415 783 330 782Z"/>
  <g fill="#1b211e" transform="translate(1218 282) scale(.91)">
    <path d="M1 0L-9 2Q-27 24 -71 16L-163 36L-94 10L-159 3L-76 3Q-41 -5 -28 -6Q-17 -16 -8 -4Z"/>
    <path d="M-75 7Q-94 -9 -136 -64Q-64 -47 -33 0L-53 9 Z M-84 12Q-91 31 -129 68Q-66 53 -39 12Z"/>
    <path fill="#fff6ea" d="M-13 1Q-23 19 -67 14L-82 10Q-44 12 -30 1Z"/>
    <circle fill="white" cx="-16" cy="-4" r="1.4"/>
    <path fill="none" stroke="#fff6ea" stroke-width="1.3" d="M-125 -57L-83 -32M-113 -48L-78 -25M-102 -36L-74 -18M-113 57L-76 35M-104 48L-75 30M-94 37L-70 24"/>
  </g>
  <g fill="#1b211e" transform="translate(23 861) scale(.88)">
    <path fill="none" stroke="#1b211e" stroke-width="1.6" d="M0 0Q16 -43 6 -71"/>
    <path d="M7 -58Q-10 -76 8 -89Q13 -76 7 -58M9 -46Q14 -69 27 -65Q27 -53 9 -46M7 -32Q-12 -47 -8 -56Q7 -54 7 -32M5 -18Q12 -38 24 -33Q20 -22 5 -18"/>
  </g>
</svg>`;

const css = `
body { margin:0; display:flex; background:#fff7ec; color:#181513 }
section { position:relative; width:428px; height:926px; overflow:hidden }
header { position:absolute; left:39px; top:30px; color:#ac301b; font: bold 36px Georgia }
h1 { font: bold 64px/.99 Baskerville,Georgia; letter-spacing:-2.8px; color:#181513; margin:14px 0 0 }
svg { position:absolute; inset:0; width:100% }
.phone { position:absolute; border:7px solid #151414; border-radius:52px; overflow:hidden;
 box-shadow:0 0 0 1px #a79e92,0 0 0 2px #37322e,0 0 0 3px #928b82,0 12px 24px #48280a15 }
.phone:after { content:""; position:absolute; top:-1px; left:34%; width:32%; height:3.6%; background:#151414; border-radius:0 0 14px 14px }
img { display:block; width:100% }
.save { width:348px; top:262px; left:52px }
.updates { width:374px; top:366px; left:20px }
.action { position:absolute; width:82px; left:331px; top:410px; border-radius:50%; box-shadow:0 0 0 5px #fffdf8,0 7px 14px #54250933 }
.card { position:absolute; width:384px; left:22px; top:389px; border-radius:21px; box-shadow:0 11px 24px #6c38172b }
.badge { position:absolute; left:17px; width:85px; top:681px; border-radius:16px; box-shadow:0 0 0 5px #fffdf8,0 7px 16px #54250938 }
`;

// Crop coordinates refer to the 428 × 926 point simulator viewport.
async function picture(file, rect) {
  const image = sharp(file);
  if (rect) {
    const [left, top, width, height] = rect.map(v => v * scale);
    image.extract({ left, top, width, height });
  }
  return "data:image/png;base64," + (await image.png().toBuffer()).toString("base64");
}

export async function renderOpening([save, resume, updates], destinations) {
  const html = `<!doctype html><style>${css}</style>${art}
    <section><header>I<h1>Save your<br>place.</h1></header>
      <div class="phone save"><img src="${await picture(save)}"></div>
    </section>
    <section><header>II<h1>Return to<br>Chapter 212.</h1></header>
      <img class="card" src="${await picture(resume, [0,290,428,313])}">
      <img class="action" src="${await picture(resume, [367,339,46,46])}">
    </section>
    <section><header>III<h1>Three new<br>chapters.</h1></header>
      <div class="phone updates"><img src="${await picture(updates)}"></div>
      <img class="badge" src="${await picture(updates, [20,359,45,23])}">
    </section>`;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: width * 3, height }, deviceScaleFactor: scale,
    });
    await page.setContent(html);
    await page.evaluate(() => document.fonts.ready);
    for (const [index, target] of destinations.entries()) {
      const frame = await page.screenshot({ clip: { x: index * width, y: 0, width, height } });
      await sharp(frame).jpeg({ quality: 97, chromaSubsampling: "4:4:4" }).toFile(target);
    }
  } finally {
    await browser.close();
  }
}
