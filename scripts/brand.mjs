import sharp from "sharp";

const svg = (w, h, content) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${content}</svg>`;
const grad = (id, a, b, x = 0, y = 1) =>
  `<linearGradient id="${id}" x2="${x}" y2="${y}"><stop stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient>`;
const star = (x, y, r, color = "#FFCF78") =>
  `<path transform="translate(${x} ${y}) scale(${r / 10})" fill="${color}" d="M0 -10 Q1 -1 9 0 Q1 1 0 10 Q-1 1 -9 0 Q-1 -1 0 -10Z"/>`;
function mark(compact = false, square = false) {
  const page = "M50 46 Q38 34 17 34 L17 72 Q38 72 50 81Z";
  const mirror = "translate(100 0) scale(-1 1)";
  const folio = (color, offset) =>
    `<g transform="translate(0 ${offset})" fill="${color}"><path d="${page}"/><path transform="${mirror}" d="${page}"/></g>`;
  return `<defs>
 ${grad("ink", "#1B5156", "#08202C", 0.34, 1)}
 ${grad("ivory", "#FFFDF0", "#E7C892", 1, 0)}
 ${grad("vellum", "#EBCB93", "#FFFAE7", 1, 0)}
 ${grad("ribbon", "#FF835E", "#CE3826", 0.2, 1)}
 </defs>
 <rect width="100" height="100" rx="${square ? 0 : 22}" fill="url(#ink)"/>
 ${
   compact
     ? ""
     : `<g fill="none" stroke="#76AAA1" stroke-width=".45" opacity=".48"><path d="M12 29Q50 -6 88 29 M19 29Q50 1 81 29"/></g>
 ${star(29, 24, 3)}${star(71, 24, 3)}
 <g fill="#E4B369"><circle cx="39" cy="18" r=".75"/><circle cx="61" cy="18" r=".75"/></g>`
 }
 ${star(50, compact ? 21 : 23, compact ? 12 : 11)}
 <g transform="${compact ? "translate(-6 -6) scale(1.12)" : "translate(0 -1)"}">
 ${
   compact
     ? ""
     : `<path fill="#071D26" d="M11 40L50 54L89 40V82Q69 81 50 90Q31 81 11 82Z"/>
 <path fill="#DA9D54" d="M11 38L50 52L89 38V80Q66 79 50 88Q34 79 11 80Z"/>
 ${folio("#845A38", 5)}${folio("#F8E3B0", 4)}${folio("#B27A46", 2)}`
 }
 <path fill="url(#ivory)" d="${page}"/><path fill="url(#vellum)" transform="${mirror}" d="${page}"/>
 <path d="M50 46V81" stroke="#936736" stroke-width="${compact ? 3 : 1}"/>
 ${
   compact
     ? ""
     : `<path d="M17 34Q38 34 50 46Q62 34 83 34" fill="none" stroke="#FFFEED" stroke-width="1.2"/>
 <g fill="none" stroke="#AF7C41" opacity=".58" stroke-width="1.15"><path d="M23 46Q35 47 43 52M23 52Q35 53 43 58M23 58Q35 59 38 62"/></g>`
 }
 <path fill="url(#ribbon)" d="${compact ? "M60 39 Q67 35 76 34V90L68 83L60 90Z" : "M62 38Q68 35.5 74 35V88L68 82L62 88Z"}"/>
 ${compact ? "" : '<path d="M63 39L63 84M73 36V84" stroke="#FFA77A" stroke-width=".48"/>'}
 </g>`;
}

export function iconSvg(size, square = false) {
  return svg(
    size,
    size,
    `<g transform="scale(${size / 100})">${mark(size <= 32, square)}</g>`,
  );
}

export function iconPng(size, square = false) {
  const image = sharp(Buffer.from(iconSvg(size, square)), {
    density: size < 100 ? 576 : 144,
  }).resize(size, size);
  if (square) image.removeAlpha();
  return image.png().toBuffer();
}

export { svg, mark };
