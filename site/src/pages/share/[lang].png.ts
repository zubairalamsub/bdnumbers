import type { APIRoute, GetStaticPaths } from 'astro';
import type { Lang } from '@bdnumbers/shared';
import { getLatest } from '../../lib/data';
import { renderPng, shareSvg } from '../../lib/og';
import { shareCard } from '../../lib/share';

// The daily share image, rendered at build time: /share/bn.png and /share/en.png. The page at /share shows it.
export const getStaticPaths = (() => (['bn', 'en'] as const).map((lang) => ({ params: { lang } }))) satisfies GetStaticPaths;

export const GET: APIRoute = async ({ params }) => {
  const card = shareCard(params.lang as Lang, await getLatest());
  return new Response(renderPng(shareSvg(card)), { headers: { 'Content-Type': 'image/png' } });
};
