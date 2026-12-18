// One continuous spread per platform. All UI and callouts use captures
// from the same run. Rectangles are measured in points before scaling.
const layouts = {
  iphone: {
    width: 428, height: 926, scale: 3,
    resume: [0,290,428,313], action: [367,339,46,46], badge: [20,359,45,23],
  },
  mac: {
    width: 1440, height: 900, scale: 2,
    save: [1020,23,394,448], resume: [143,604,582,296],
    action: [656,681,46,46], updates: [143,532,1154,368], badge: [184,713,46,25],
  },
  ipad: {
    width: 1032, height: 1376, scale: 2,
    save: [612,109,394,443], resume: [12,658,503,443],
    action: [451,736,46,46], updates: [0,590,1032,518], badge: [54,769,46,25],
  },
};

import { chromium } from "@playwright/test";
import sharp from "sharp";

function artwork({ width, height }) {
  // Keep the bird and leaf in proportion as the ribbon spans wider screens.
  const ratio = (height / 926) / (width / 428);
  const ribbon = width === 428
    ? `M330 802 C445 803 361 686 473 692 S786 753 850 586
    C924 483 829 268 998 302 C1080 319 1094 369 1174 360 Q1271 344 1215 280
    Q1259 336 1175 349 C1098 361 1083 318 998 289 C827 233 905 483 833 569
    C791 714 635 675 473 668 C352 661 415 783 330 782Z`
    : `M310 692 C410 720 360 805 494 784 S805 812 851 605
       C887 440 869 356 991 370 S1265 477 1233 315
       C1275 491 1080 395 991 388 S899 462 872 619
       C826 850 619 792 494 816 S416 758 310 724Z`;
  return `<svg preserveAspectRatio="none" viewBox="0 0 1284 926" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="silk">
      <stop stop-color="#932318"/><stop offset=".25" stop-color="#dd4023"/>
      <stop offset=".53" stop-color="#a82818"/><stop offset=".81" stop-color="#dc462a"/>
      <stop offset="1" stop-color="#b0200e"/>
    </linearGradient>
  </defs>
  <path fill="url(#silk)" d="${ribbon}"/>
  <g fill="#1b211e" transform="translate(${width === 1032 ? "1243 112" : width === 1440 ? "1218 175" : "1218 282"}) scale(${ratio * 0.91} .91)">
    <path d="M1 0L-9 2Q-27 24 -71 16L-163 36L-94 10L-159 3L-76 3Q-41 -5 -28 -6Q-17 -16 -8 -4Z"/>
    <path d="M-75 7Q-94 -9 -136 -64Q-64 -47 -33 0L-53 9 Z M-84 12Q-91 31 -129 68Q-66 53 -39 12Z"/>
    <path fill="#fff6ea" d="M-13 1Q-23 19 -67 14L-82 10Q-44 12 -30 1Z"/>
    <circle fill="white" cx="-16" cy="-4" r="1.4"/>
    <path fill="none" stroke="#fff6ea" stroke-width="1.3" d="M-125 -57L-83 -32M-113 -48L-78 -25M-102 -36L-74 -18M-113 57L-76 35M-104 48L-75 30M-94 37L-70 24"/>
  </g>
  <g fill="#1b211e" transform="translate(23 861) scale(${ratio * 0.88} .88)">
    <path fill="none" stroke="#1b211e" stroke-width="1.6" d="M0 0Q16 -43 6 -71"/>
    <path d="M7 -58Q-10 -76 8 -89Q13 -76 7 -58M9 -46Q14 -69 27 -65Q27 -53 9 -46M7 -32Q-12 -47 -8 -56Q7 -54 7 -32M5 -18Q12 -38 24 -33Q20 -22 5 -18"/>
  </g>
</svg>`;
}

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


async function picture(file, rect, scale) {
  const image = sharp(file);
  if (rect) {
    const [left, top, width, height] = rect.map(v => v * scale);
    image.extract({ left, top, width, height });
  }
  return "data:image/png;base64," + (await image.png().toBuffer()).toString("base64");
}

const wideCss = `
svg { height:100% }
section { flex:1; height:100vh }
header { top:72px; left:82px; font-size:70px }
h1 { font-size:132px; letter-spacing:-5px; margin-top:25px }
.save,.updates { position:absolute; border-radius:30px; box-shadow:0 12px 40px #50261233, 0 0 0 2px #51261514 }
.save { top:475px; left:210px; width:612px }
.card { top:472px; left:105px; width:822px }
.action { width:118px; left:801px; top:579px }
.updates { top:660px; left:42px; width:948px }
.badge { width:110px; left:48px; top:807px; border-radius:19px }
.mac header { top:196px; left:90px; font-size:64px }
.mac h1 { font-size:96px; letter-spacing:-4px }
.mac .save { width:554px; top:116px; left:740px }
.mac .card { top:285px; left:689px; width:685px }
.mac .action { width:89px; top:358px; left:1275px }
.mac section:last-child header { top:55px }
.mac .updates { width:1220px; left:110px; top:437px }
.mac .badge { width:111px; left:119px; top:607px; border-radius:19px }
`;

export async function renderOpening(device, [save, resume, updates], destinations, outputWidth) {
  const layout = layouts[device];
  const { width, height, scale } = layout;
  const phone = device === "iphone";
  const frame = (name, source) => phone
    ? `<div class="phone ${name}"><img src="${source}"></div>`
    : `<img class="${name}" src="${source}">`;
  const html = `<!doctype html><style>${css}${phone ? "" : wideCss}</style>
    <body class="${device}">${artwork(layout)}
    <section><header>I<h1>Save your<br>place.</h1></header>
      ${frame("save", await picture(save, layout.save, scale))}
    </section>
    <section><header>II<h1>Return to<br>Chapter 212.</h1></header>
      <img class="card" src="${await picture(resume, layout.resume, scale)}">
      <img class="action" src="${await picture(resume, layout.action, scale)}">
    </section>
    <section><header>III<h1>Three new<br>chapters.</h1></header>
      ${frame("updates", await picture(updates, layout.updates, scale))}
      <img class="badge" src="${await picture(updates, layout.badge, scale)}">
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
      const panel = sharp(frame);
      if (outputWidth) panel.resize(outputWidth);
      await panel.jpeg({ quality: 97, chromaSubsampling: "4:4:4" }).toFile(target);
    }
  } finally {
    await browser.close();
  }
}
