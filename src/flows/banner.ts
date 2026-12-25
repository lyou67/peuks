/**
 * La bannière du salon, en haut du formulaire : une image fabriquée ici (Meta n'offre ni fond
 * coloré ni logo). Avec un logo : le logo. Sans logo : le nom du salon. Jamais de photo.
 * Coins transparents : elle va sur le fond clair comme sur le fond sombre de WhatsApp.
 */
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';

const WIDTH = 1200;
const HEIGHT = 248;
/** Assez net sur un téléphone, et léger : l'image repart à chaque changement de barber. */
const OUTPUT_WIDTH = 900;
export const BANNER_RATIO = Number((WIDTH / HEIGHT).toFixed(2));

const font = (file: string) => fileURLToPath(new URL(`../../assets/fonts/${file}`, import.meta.url));
const FONTS = [font('Unbounded-Black.ttf'), font('Inter-Medium.ttf')];

export interface BannerInput {
  salon: string;
  /** Petite ligne sous le nom, ex. « Barbershop ». */
  subtitle?: string;
  /** Logo PNG ou JPEG du salon. */
  logo?: { data: Buffer; type: 'image/png' | 'image/jpeg' };
}

const escapeXml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const render = (svg: string, width = WIDTH) =>
  new Resvg(svg, { fitTo: { mode: 'width', value: width }, font: { fontFiles: FONTS, loadSystemFonts: false, defaultFontFamily: 'Inter Medium' } });

function textWidth(text: string, size: number): number {
  const box = render(
    `<svg xmlns="http://www.w3.org/2000/svg" width="9000" height="200"><text x="0" y="120" font-family="Unbounded Black" font-size="${size}">${text}</text></svg>`,
  ).getBBox();
  return box ? box.x + box.width : 0;
}

/** Image PNG en base64, prête pour le composant « Image » de Meta. */
export function renderBanner({ salon, subtitle, logo }: BannerInput): string {
  const name = escapeXml(salon.trim().toUpperCase());
  const room = WIDTH - 120;
  const size = Math.min(68, Math.floor((68 * room) / Math.max(1, textWidth(name, 68))));
  const content = logo
    ? `<image x="60" y="34" width="${room}" height="180" preserveAspectRatio="xMinYMid meet" href="data:${logo.type};base64,${logo.data.toString('base64')}"/>`
    : `<text x="60" y="${subtitle ? 122 : 124 + size * 0.36}" font-family="Unbounded Black" font-size="${size}" fill="#fff">${name}</text>` +
      (subtitle ? `<text x="62" y="184" font-family="Inter Medium" font-size="40" fill="#fff" fill-opacity=".92">${escapeXml(subtitle)}</text>` : '');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${WIDTH}" height="${HEIGHT}">
<defs><linearGradient id="g"><stop offset="0" stop-color="#3b6b35"/><stop offset="1" stop-color="#8fb887"/></linearGradient></defs>
<rect width="${WIDTH}" height="${HEIGHT}" rx="40" fill="url(#g)"/>${content}</svg>`;
  return render(svg, OUTPUT_WIDTH).render().asPng().toString('base64');
}
